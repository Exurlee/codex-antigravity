// Read-only integration check. No turn/start, chat prompts, editing or trust changes.
import { spawn } from 'node:child_process'
import { createInterface } from 'node:readline'
import { once } from 'node:events'
import { isAbsolute, basename } from 'node:path'
import assert from 'node:assert/strict'
import { release } from '../plugins/antigravity/lib/common.mjs'

const [executable, mode] = process.argv.slice(2)
assert.ok(
  executable && isAbsolute(executable) && basename(executable).toLowerCase() === 'codex.exe'
)
const cwd = process.cwd()
const app = spawn(executable, ['app-server'], {
  cwd,
  windowsHide: true,
  shell: false,
  stdio: ['pipe', 'pipe', 'ignore'],
})
const lines = createInterface({ input: app.stdout, crlfDelay: Infinity })
let seq = 0
const pending = new Map()
function transmit(packet) {
  app.stdin.write(JSON.stringify(packet) + '\n')
}
function call(method, params = {}) {
  return new Promise((resolve, reject) => {
    const id = ++seq
    const timer = setTimeout(() => {
      pending.delete(id)
      reject(new Error('No response to ' + method + '. Check local Codex and AGY.'))
    }, 65000)
    pending.set(id, { resolve, reject, timer, method })
    transmit({ id, method, params })
  })
}
function disconnect() {
  for (const p of pending.values()) {
    clearTimeout(p.timer)
    p.reject(new Error('Codex disconnected during ' + p.method))
  }
  pending.clear()
}
app.on('error', disconnect)
app.on('exit', disconnect)
app.stdin.on('error', disconnect)
lines.on('line', (line) => {
  let response
  try {
    response = JSON.parse(line)
  } catch {
    return
  }
  if (response.method) {
    if ('id' in response)
      transmit({
        id: response.id,
        error: { code: -32601, message: 'No interactive operations in this verification' },
      })
    return
  }
  const q = pending.get(response.id)
  if (!q) return
  clearTimeout(q.timer)
  pending.delete(response.id)
  if (response.error)
    q.reject(new Error('Codex rejected ' + q.method + ' (' + response.error.code + ')'))
  else q.resolve(response.result)
})

try {
  await call('initialize', {
    clientInfo: { name: 'agy_readonly_check', version: release },
    capabilities: { experimentalApi: true },
  })
  transmit({ method: 'initialized' })
  const { thread } = await call('thread/start', {
    cwd,
    ephemeral: true,
    sandbox: 'read-only',
    approvalPolicy: 'never',
  })
  const threadId = thread.id
  const { data } = await call('mcpServerStatus/list', { threadId, serverName: 'agy' })
  const server = data.find((d) => d.name === 'agy')
  assert.ok(server, 'The AGY MCP server is missing. Please open a new local chat or reinstall.')
  const required = ['agy_topic', 'agy_models', 'agy_consult', 'agy_plan', 'agy_wait']
  assert.ok(
    required.every((n) => Object.hasOwn(server.tools, n)),
    'Not all five AGY tools are active.'
  )
  const skills = await call('skills/list', { cwds: [cwd], forceReload: true })
  assert.ok(
    skills.data.some((d) => d.skills.some((s) => s.name === 'antigravity:agy' && s.enabled)),
    'The AGY skill is not active.'
  )
  const hooks = await call('hooks/list', { threadId })
  const relevant = hooks.data
    .flatMap((d) => d.hooks)
    .filter((h) => JSON.stringify(h).includes('antigravity'))
  console.log('AGY skill and all five tools are available.')
  console.log(
    'Local hook review:',
    relevant.map((h) => (h.eventName || h.event) + ' / ' + h.trustStatus).join(', ') ||
      'No matching hook metadata'
  )
  async function invoke(name, args) {
    assert.ok(['agy_topic', 'agy_models', 'agy_wait'].includes(name))
    const response = await call('mcpServer/tool/call', {
      threadId,
      server: 'agy',
      tool: name,
      arguments: args,
    })
    const obj = JSON.parse(response.content[0].text)
    if (obj.pending) return invoke('agy_wait', { job: obj.job })
    if (obj.ok === false && obj.code !== 'QUOTA') throw new Error(obj.code + ' ' + obj.message)
    return obj
  }
  const status = await invoke('agy_topic', { action: 'status' })
  assert.equal(status.phase, 'idle')
  assert.equal(status.pluginVersion, release, 'The loaded MCP server is not the installed release.')
  console.log('Loaded AGY release', status.pluginVersion)
  assert.ok((await invoke('agy_topic', { action: 'guide' })).guide.includes('agy_consult'))
  console.log('New session is idle. The local guide can be read without starting a shell.')
  if (mode === 'models') {
    const catalog = await invoke('agy_models', { action: 'list' })
    assert.ok(catalog.models?.length)
    console.log(
      'Account catalog:',
      catalog.models.map((row) => row.title + ' / ' + row.efforts.join(', ')).join(' | ')
    )
    for (const role of ['primary', 'claude']) {
      const r = await invoke('agy_models', { action: 'usage', role })
      assert.ok(r.limits?.length)
      console.log(
        role,
        r.code === 'QUOTA' ? 'quota depleted' : 'quota available',
        r.limits
          .map(
            (w) => w.window + ' ' + w.remaining + '%' + (w.reset ? ' (reset ' + w.reset + ')' : '')
          )
          .join(' | ')
      )
    }
  }
  console.log('No chat turn or AGY consultation was started.')
} catch (e) {
  console.error(e.message.slice(0, 280))
  process.exitCode = 1
} finally {
  app.stdin.end()
  if (app.exitCode === null) {
    const timer = setTimeout(() => app.kill(), 3000)
    await once(app, 'exit').catch(() => {})
    clearTimeout(timer)
  }
}
