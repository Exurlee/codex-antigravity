import path from 'node:path'
import fs from 'node:fs'
import os from 'node:os'
import { spawn } from 'node:child_process'
import { createInterface } from 'node:readline'
import { fileURLToPath } from 'node:url'
import { Issue, need, digest } from './common.mjs'
import { parseCatalog, quotaFor, excluded } from './catalog.mjs'

const profile = fs.readFileSync(
  fileURLToPath(new URL('../resources/agy-discussion.md', import.meta.url))
)
const CLI_AGENT = 'agy-discussion'
export const strictSettings = Object.freeze({
  useG1Credits: false,
  allowNonWorkspaceAccess: false,
  toolPermission: 'strict',
  permissions: {
    deny: [
      'read_file(*)',
      'write_file(*)',
      'command(*)',
      'unsandboxed(*)',
      'mcp(*)',
      'read_url(*)',
      'execute_url(*)',
      'download_url(*)',
    ],
  },
})
export function localData() {
  if (process.env.PLUGIN_DATA && path.isAbsolute(process.env.PLUGIN_DATA))
    return path.join(process.env.PLUGIN_DATA, 'agy-v1')
  const home =
    process.env.LOCALAPPDATA ||
    process.env.XDG_STATE_HOME ||
    path.join(os.homedir(), '.local', 'state')
  return path.join(home, 'AntiGravity-Codex', 'v1')
}
export function findAgy() {
  const name = process.platform === 'win32' ? 'agy.exe' : 'agy'
  const dirs = [
    process.env.LOCALAPPDATA && path.join(process.env.LOCALAPPDATA, 'agy', 'bin'),
    path.join(os.homedir(), '.local', 'bin'),
    path.join(os.homedir(), '.agy', 'bin'),
    ...(process.env.PATH || '').split(path.delimiter),
  ]
  for (const dir of dirs) {
    if (!dir || !path.isAbsolute(dir) || path.resolve(dir) === path.resolve(process.cwd())) continue
    const file = path.join(dir, name)
    try {
      if (fs.statSync(file).isFile()) return fs.realpathSync(file)
    } catch {}
  }
  throw new Issue('NO_AGY', '未找到官方 agy CLI。请安装并登录，重启 Codex 后重试。')
}
export function cleanEnvironment(env = process.env) {
  // Only the official binary reads its normal account store. Do not inherit API keys or project variables.
  const allow =
    /^(systemroot|windir|userprofile|appdata|localappdata|home|homedrive|homepath|path|pathext|comspec|temp|tmp|tmpdir|programfiles|programfiles\(x86\)|programdata|programw6432|username|userdomain|computername|os|lang|lc_all|ssl_cert_file|ssl_cert_dir|all_proxy|http_proxy|https_proxy|no_proxy|xdg_config_home|xdg_data_home|xdg_cache_home|xdg_runtime_dir|dbus_session_bus_address)$/i
  return {
    ...Object.fromEntries(Object.entries(env).filter(([k]) => allow.test(k))),
    // The CLI can launch a separate updater on the first call after its 15-minute
    // interval. Opt out only for this child process. Interactive AGY is unaffected.
    AGY_CLI_DISABLE_AUTO_UPDATE: 'true',
    NO_COLOR: '1',
  }
}
function ordinaryDir(folder) {
  fs.mkdirSync(folder, { recursive: true, mode: 0o700 })
  const stat = fs.lstatSync(folder)
  need(
    stat.isDirectory() && !stat.isSymbolicLink(),
    'ISOLATION',
    '讨论目录不是独立的普通目录，已停止。'
  )
}
function only(folder, list) {
  const entries = fs.readdirSync(folder)
  need(
    entries.every((x) => list.includes(x)),
    'ISOLATION',
    '讨论目录出现额外文件，已停止。请检查本机 AntiGravity-Codex 数据目录。'
  )
}
export function isolation(base) {
  const cwd = path.join(base, 'discussion-' + digest(profile).slice(0, 12))
  ordinaryDir(cwd)
  only(cwd, ['.agents'])
  const a = path.join(cwd, '.agents')
  ordinaryDir(a)
  only(a, ['agents'])
  const d = path.join(a, 'agents')
  ordinaryDir(d)
  only(d, [CLI_AGENT + '.md'])
  const f = path.join(d, CLI_AGENT + '.md')
  try {
    fs.writeFileSync(f, profile, { flag: 'wx', mode: 0o600 })
  } catch (e) {
    if (e.code !== 'EEXIST') throw e
  }
  const st = fs.lstatSync(f)
  need(
    st.isFile() && !st.isSymbolicLink() && st.nlink === 1 && fs.readFileSync(f).equals(profile),
    'ISOLATION',
    'AGY 讨论角色校验失败，未发送资料。'
  )
  return cwd
}
function explain(raw, fallback = 'AGY 返回错误，请检查 CLI 或稍后重试。') {
  const s = String(raw).slice(-9000)
  if (/quota|usage limit|rate.limit|resource.exhausted|too many requests|\b429\b/i.test(s))
    return new Issue(
      'QUOTA',
      '当前模型额度或速率受限。请等待恢复或明确选择其他可用模型。不会自动换模。'
    )
  if (
    /login|logged (out|in)|authenticat|please sign in|not signed in|credentials|unauthorized/i.test(
      s
    )
  )
    return new Issue('LOGIN', 'AGY 未能读取当前账号登录状态。请检查官方 CLI 登录和运行权限。')
  if (
    /invalid model|unknown model|model (?:.* )?(?:is )?(?:unavailable|not found|not recognized|not available)|model selection|invalid.*effort|unsupported (?:model|effort)/i.test(
      s
    )
  )
    return new Issue('MODEL_INVALID', '原型号或思考档位失效。')
  if (/unknown agent|agent (?:.* )?not found|failed to load agent|could not find agent/i.test(s))
    return new Issue('PROFILE', '官方 CLI 未能加载专用讨论角色。已停止，未改用普通代理。')
  if (/conversation.+(?:not found|not exist)|invalid conversation|session not found/i.test(s))
    return new Issue(
      'CONVERSATION',
      '无法恢复原 AGY 会话。可确认后重建议题，使用已定摘要重新开始。'
    )
  if (
    /deadline exceeded|timed? ?out|network error|connection|fetch failed|dial tcp|tls handshake|unavailable|proxyconnect|name resolution/i.test(
      s
    )
  )
    return new Issue('NETWORK', 'AGY 网络暂时不可用。保留原设置，不重复发送。')
  if (/permission denied|access is denied|eacces|eperm|access denied/i.test(s))
    return new Issue('PERMISSION', '客户端无法在当前权限下读取登录或运行目录。未提高权限。')
  return new Issue('AGY_ERROR', fallback)
}
const abortError = () =>
  new Issue('CANCELLED', '已停止等待，不再采纳这次回复。已送达的请求可能仍会消耗订阅额度。')
const backgroundError = () =>
  new Issue('BACKGROUND', '无法使用 Windows 后台启动器。请核对插件安装文件。不会改用可见终端。')

// windowsHide covers a direct child. An AGY helper can still allocate its own terminal
// when the CLI has no console to inherit. Supply one hidden console for the whole CLI tree.
export function backgroundCommand(binary, args, platform = process.platform) {
  const options = { windowsHide: true, shell: false, stdio: 'pipe' }
  if (platform !== 'win32') return { file: binary, args, options }
  const file = fileURLToPath(new URL('../windows/AgyBackground.exe', import.meta.url))
  try {
    const stat = fs.lstatSync(file)
    if (!stat.isFile() || stat.isSymbolicLink() || !stat.size) throw backgroundError()
  } catch {
    throw backgroundError()
  }
  return { file, args: [binary, ...args], options }
}
function execute(binary, args, cwd, signal, deadline, stream) {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) return reject(abortError())
    const launch = backgroundCommand(binary, args)
    const sub = spawn(launch.file, launch.args, {
      ...launch.options,
      cwd,
      env: cleanEnvironment(),
    })
    let out = '',
      err = '',
      done = false,
      bytes = 0
    const stop = () => finish(abortError())
    const timer = setTimeout(
      () => finish(new Issue('TIMEOUT', '等待官方 CLI 超时。已保留进度，不自动重复发送。')),
      deadline
    )
    function finish(error, result) {
      if (done) return
      done = true
      clearTimeout(timer)
      signal?.removeEventListener('abort', stop)
      if (error) {
        sub.stdin.destroy()
        if (sub.exitCode === null) sub.kill()
        reject(error)
      } else resolve(result)
    }
    signal?.addEventListener('abort', stop, { once: true })
    sub.on('error', (e) =>
      finish(
        process.platform === 'win32' ? backgroundError() : explain(e.code, '无法启动本机 AGY CLI。')
      )
    )
    sub.stdin.on('error', (e) => {
      if (e.code !== 'EPIPE') finish(explain(e.code))
    })
    sub.stderr.setEncoding('utf8')
    sub.stderr.on('data', (s) => {
      err = (err + s).slice(-8192)
    })
    sub.stdout.setEncoding('utf8')
    sub.stdout.on('data', (s) => {
      bytes += Buffer.byteLength(s)
      if (bytes > 4_000_000)
        return finish(new Issue('SIZE', 'AGY 输出超出限制，不会展示不完整原文。'))
      if (!stream) out += s
    })
    if (stream) {
      const lines = createInterface({ input: sub.stdout, crlfDelay: Infinity })
      lines.on('line', (s) => {
        if (done || !s.trim()) return
        try {
          stream.onMessage(JSON.parse(s), (msg) => sub.stdin.end(JSON.stringify(msg) + '\n'))
        } catch (e) {
          finish(
            e instanceof Issue ? e : new Issue('PROTOCOL', 'AGY 返回了无法验证的事件，已停止。')
          )
        }
      })
    } else sub.stdin.end()
    sub.on('close', (code) => {
      if (done) return
      if (
        process.platform === 'win32' &&
        (code === 125 || code === 126 || /AGY_BACKGROUND_FAILED/.test(err))
      )
        return finish(backgroundError())
      if (code !== 0) return finish(explain(err + '\n' + out))
      try {
        if (stream) finish(null, stream.read(err))
        else finish(null, out)
      } catch (e) {
        finish(e)
      }
    })
  })
}
export function handshake({ model, cwd, prompt, conversation }) {
  let init, reply
  return {
    onMessage(j, submit) {
      if (/tool|permission|delegate|subagent|function_call|mcp/i.test(String(j.event)))
        throw new Issue('TOOL_BLOCKED', '检测到额外工具或授权请求，已停止咨询。')
      if (j.event === 'init') {
        need(!init && !reply, 'PROTOCOL', '重复的 AGY 初始化消息。')
        const o = j.init || {}
        need(
          o.model === model && !excluded(o.model),
          'MODEL_INVALID',
          'CLI 选中的型号与要求不一致，未发送议题。'
        )
        need(
          o.permission_mode === 'strict' &&
            o.agent === CLI_AGENT &&
            typeof o.cwd === 'string' &&
            path.resolve(o.cwd) === path.resolve(cwd),
          'ISOLATION',
          'CLI 未确认指定讨论角色、严格权限和独立目录，未发送议题。'
        )
        need(
          /^[\w-]{8,100}$/.test(j.conversation_id || '') &&
            (!conversation || j.conversation_id === conversation),
          'CONVERSATION',
          '会话编号无效或不匹配，未转交内容。'
        )
        // init.tools is the CLI's generic registry, not a set of approvals. Deny rules stay active.
        need(
          !o.tools?.some((x) =>
            /codex[-_]delegate|codex_(?:dispatch|resume|wait)/i.test(String(x))
          ),
          'ISOLATION',
          '检测到可直接反向派发的外部工具，未发送议题。'
        )
        init = j
        submit({ event: 'user', message: { content: prompt } })
        return
      }
      if (j.event === 'step_update') {
        const s = j.step_update || {}
        need(init && !reply, 'PROTOCOL', 'AGY 事件顺序异常。')
        need(
          !s.conversation_id || s.conversation_id === init.conversation_id,
          'CONVERSATION',
          '会话编号发生变化，已停止。'
        )
        const tool = s.tool_name || s.tool_info?.name || s.tool_call?.name
        if (
          (/tool|permission|delegate|subagent|function_call|mcp/i.test(String(s.step_type)) ||
            tool ||
            s.subagent_info ||
            s.tool_call) &&
          tool !== 'finish'
        )
          throw new Issue(
            'TOOL_BLOCKED',
            '讨论角色请求了额外工具，本次咨询已停止。不会派发代码工作。'
          )
        return
      }
      if (j.event === 'result') {
        const r = j.result || {}
        if (r.status !== 'SUCCESS') throw explain(r.error || r.status)
        need(
          init &&
            !reply &&
            /^[\w-]{8,100}$/.test(r.conversation_id || '') &&
            r.conversation_id === init.conversation_id,
          'CONVERSATION',
          '最终会话编号不匹配，未采纳该回复。'
        )
        need(!r.model || r.model === model, 'MODEL_INVALID', '实际返回的模型与请求不一致。')
        need(
          !/cancel|error|length|limit|truncat|block|max_tokens|safety/i.test(
            [r.finished_reason, r.finish_reason, r.stop_reason].join(' ')
          ) &&
            !r.truncated &&
            typeof r.response === 'string' &&
            r.response.trim().length > 0 &&
            r.response.length <= 24000,
          'INCOMPLETE',
          '模型没有返回可确认的完整正文。请勿将部分响应当成原文。'
        )
        reply = {
          conversation: r.conversation_id,
          body: r.response,
          model,
          modelReceipt: r.model ? 'result' : 'init',
          usage: r.usage?.total_tokens ?? null,
        }
      }
    },
    read(err) {
      if (!reply) throw explain(err, 'AGY 没有提供完整结果，未保留不完整原文。')
      return reply
    },
  }
}
export class AgyDriver {
  constructor(base) {
    this.base = base
  }
  run(args, signal, deadline = 45000, stream) {
    return execute(findAgy(), args, isolation(this.base), signal, deadline, stream)
  }
  async catalog(signal, { reuse = false } = {}) {
    if (reuse && this.directory && Date.now() - this.directory.at < 5 * 60000)
      return this.directory.rows
    const rows = parseCatalog(await this.run(['models'], signal))
    this.directory = { at: Date.now(), rows }
    return rows
  }
  async quota(role, signal) {
    const raw = await this.run(['usage', '--json'], signal)
    let j
    try {
      j = JSON.parse(raw)
    } catch {
      throw new Issue('USAGE', '无法确认订阅额度，请先查看 agy usage。')
    }
    if (j.status !== 'SUCCESS') throw explain(j.error)
    const windows = quotaFor(j, role)
    need(windows.length, 'USAGE', 'AGY 没有返回可识别的该类订阅额度。为避免意外计费未提交咨询。')
    const zero = windows.filter((w) => w.remaining === 0)
    if (zero.length)
      throw new Issue(
        'QUOTA',
        '当前订阅额度已用完，本次没有提交推理请求。等待恢复或明确选择其他可用模型。',
        { limits: zero }
      )
    return windows
  }
  async discuss({ row, conversation, prompt, signal }) {
    const cwd = isolation(this.base)
    need(
      !excluded(row.id) && /^[a-z0-9][a-z0-9._-]{1,100}$/.test(row.id),
      'MODEL_INVALID',
      '选中的型号不可用。'
    )
    if (conversation)
      need(/^[\w-]{8,100}$/.test(conversation), 'CONVERSATION', '已存会话编号异常。')
    const args = [
      '--agent',
      CLI_AGENT,
      '--model',
      row.id,
      '--settings',
      JSON.stringify(strictSettings),
      '--input-format',
      'stream-json',
      '--output-format',
      'stream-json',
      '--disable-slash-commands',
      '--print-timeout',
      '4m',
    ]
    if (conversation) args.push('--conversation', conversation)
    return this.run(args, signal, 265000, handshake({ model: row.id, cwd, prompt, conversation }))
  }
}
