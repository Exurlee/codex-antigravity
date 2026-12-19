import { test } from 'node:test'
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import { join } from 'node:path'
import { readFileSync } from 'node:fs'
import { lab, isCode, review } from './harness.mjs'
import { handshake } from '../plugins/antigravity/lib/driver.mjs'
import { Desk } from '../plugins/antigravity/lib/desk.mjs'
import { topicKey } from '../plugins/antigravity/lib/store.mjs'

const plugin = fileURLToPath(new URL('../plugins/antigravity/', import.meta.url))
test('通过真实 stdio 发现五个工具，读取指引，开题补语境，跨进程恢复并结束', (t) => {
  const x = lab(t)
  const request = (id, action, more = {}, threadId = x.thread) => ({
    jsonrpc: '2.0',
    id,
    method: 'tools/call',
    params: { name: 'agy_topic', _meta: { threadId }, arguments: { action, ...more } },
  })
  const rpc = (...requests) => {
    const init = {
      jsonrpc: '2.0',
      method: 'initialize',
      id: 0,
      params: { protocolVersion: '2025-11-25', capabilities: {} },
    }
    const a = spawnSync(process.execPath, [join(plugin, 'server.mjs')], {
      windowsHide: true,
      shell: false,
      input: [init, ...requests].map((j) => JSON.stringify(j)).join('\n') + '\n',
      encoding: 'utf8',
      cwd: x.home,
      env: { ...process.env, PLUGIN_DATA: x.home },
    })
    assert.equal(a.status, 0, a.stderr)
    assert.equal(a.stderr, '')
    return Object.fromEntries(
      a.stdout
        .trim()
        .split('\n')
        .map((line) => {
          const { id, result } = JSON.parse(line)
          return [id, result.content ? JSON.parse(result.content[0].text) : result]
        })
    )
  }
  const start = rpc(
    { jsonrpc: '2.0', method: 'tools/list', id: 1 },
    request(2, 'guide'),
    request(3, 'open', { command: '启动 AGY' })
  )
  assert.equal(start[0].serverInfo.name, 'agy')
  assert.equal(start[1].tools.length, 5)
  assert.match(start[2].guide, /定稿/)
  assert.equal(start[3].phase, 'awaiting_topic')
  const fill = rpc(request(1, 'open', { subject: '书店积分规则' }))
  assert.equal(fill[1].phase, 'discussion')
  const result = rpc(request(1, 'status'), request(2, 'status', {}, 'another-session'))
  assert.equal(result[1].subject, '书店积分规则')
  assert.equal(result[2].phase, 'idle')
  assert.equal(rpc(request(1, 'end', { command: '结束议题' }))[1].phase, 'ended')
})

test('只说启动时先问主题，暂停、结束、重复启动都不会产生新咨询', async (t) => {
  const x = lab(t)
  assert.equal((await x.topic('open', { command: '开个议题' })).phase, 'awaiting_topic')
  await assert.rejects(x.ask('还没说主题'), isCode('PHASE'))
  await x.topic('pause', { command: '先暂停' })
  await assert.rejects(x.topic('open', { subject: '虚构书店' }), isCode('PAUSED'))
  await x.topic('resume', { command: '继续讨论' })
  await x.topic('open', { subject: '虚构书店' })
  await x.topic('invite', { command: '交给 Claude 看' })
  const again = await x.topic('open', { command: '启动 AGY' })
  assert.equal(again.host, 'claude')
  await x.topic('end', { command: '结束议题' })
  await assert.rejects(x.topic('open', { subject: '新的题目' }), isCode('INPUT'))
  assert.equal(x.driver.calls.length, 0)
})

test('错误、未知工具请求和截断标记均不当作完整响应', () => {
  const model = 'gemini-4-neon-xhigh',
    cwd = process.cwd(),
    id = 'conversation-123'
  const init = {
    event: 'init',
    conversation_id: id,
    init: { model, cwd, permission_mode: 'strict', agent: 'agy-discussion' },
  }
  for (const next of [
    { event: 'permission_request' },
    { event: 'tool_call' },
    { event: 'step_update', step_update: { step_type: 'function_call' } },
    {
      event: 'step_update',
      step_update: { step_type: 'assistant', conversation_id: 'other-chat' },
    },
    ...[
      { truncated: true },
      { finish_reason: 'MAX_TOKENS' },
      { stop_reason: 'safety' },
      { status: 'ERROR', error: 'unauthorized' },
    ].map((extra) => ({
      event: 'result',
      result: { status: 'SUCCESS', response: '不可展示', conversation_id: id, ...extra },
    })),
  ]) {
    const h = handshake({ model, cwd, prompt: '普通需求' })
    h.onMessage(init, () => {})
    assert.throws(() => h.onMessage(next))
    assert.throws(() => h.read(''))
  }
  const h = handshake({ model, cwd, prompt: '普通需求' })
  let sent = false
  assert.throws(
    () =>
      h.onMessage({ ...init, conversation_id: '' }, () => {
        sent = true
      }),
    isCode('CONVERSATION')
  )
  assert.equal(sent, false)
})

test('可信钩子从开题到评审拒绝写入，只允许原项目的完整交接申请一次', async (t) => {
  const x = lab(t)
  const context = { threadId: x.thread }
  const desk = new Desk({ base: join(x.home, 'agy-v1'), driver: x.driver })
  let n = 0
  function hook(event, data) {
    const input = JSON.stringify({
      session_id: x.thread,
      hook_event_name: event,
      cwd: x.home,
      ...data,
    })
    const r = spawnSync(process.execPath, [join(plugin, 'hooks', 'guard.mjs')], {
      windowsHide: true,
      shell: false,
      input,
      encoding: 'utf8',
      env: { ...process.env, PLUGIN_DATA: x.home },
    })
    assert.equal(r.status, 0, r.stderr)
    return r.stdout ? JSON.parse(r.stdout).hookSpecificOutput : {}
  }
  const submit = (prompt) => hook('UserPromptSubmit', { prompt, turn_id: 'turn-' + ++n })
  const pre = (tool_name, tool_input = {}) =>
    hook('PreToolUse', { tool_name, tool_input }).permissionDecision
  const command = (action, more = {}) => desk.call('agy_plan', { action, ...more }, context)
  const create = (prompt) =>
    pre('mcp__codex_app__create_thread', {
      prompt,
      target: { type: 'project', environment: { type: 'local' }, projectId: 'virtual' },
    })
  submit('启动 AGY')
  assert.equal(pre('apply_patch'), 'deny')
  await desk.call(
    'agy_topic',
    { action: 'open', subject: '讨论抵扣', command: '启动 AGY' },
    context
  )
  const { draftId } = await desk.call(
    'agy_consult',
    { input: '请整理', kind: 'draft', decisions: '不叠加。' },
    context
  )
  submit('定了。先别实施。')
  await command('freeze', { draftId, command: '定了' })
  const ready = await command('review', review)
  assert.equal(pre('apply_patch'), 'deny')
  await assert.rejects(
    command('here', { planId: ready.planId, command: '开始实施' }),
    isCode('CONFIRM')
  )
  submit('新会话实施')
  const fresh = await command('fresh', { planId: ready.planId, command: '新会话实施' })
  assert.equal(create(fresh.prompt + '附加内容'), 'deny')
  assert.equal(
    pre('mcp__codex_app__create_thread', { prompt: fresh.prompt, target: { type: 'projectless' } }),
    'deny'
  )
  assert.equal(create(fresh.prompt), undefined)
  assert.equal(create(fresh.prompt), 'deny')
  assert.equal(pre('mcp__agy__agy_plan'), undefined)
  assert.equal(pre('apply_patch'), 'deny')
  const data = readFileSync(desk.store.file('g-' + topicKey(x.thread).slice(2)), 'utf8')
  assert.ok(!data.includes('新会话实施') && !data.includes(x.home))
})

test('确认当前会话实施后进入实施状态，模型调用依旧关闭', async (t) => {
  const x = lab(t)
  const ready = await x.prepare()
  await x.plan('here', { planId: ready.planId, command: '开始实施' })
  assert.equal((await x.topic('status')).phase, 'implementing')
  await assert.rejects(x.ask('不应该再外发'), isCode('PHASE'))
  assert.equal(x.driver.calls.length, 1)
})

test('真实服务入口不捆绑订阅、凭据、反向委派配置或外部运行依赖', () => {
  const mcp = JSON.parse(readFileSync(join(plugin, 'mcp.json')))
  const m = mcp.mcpServers.agy
  assert.deepEqual(Object.keys(mcp.mcpServers), ['agy'])
  assert.equal(m.command, 'node')
  assert.equal(m.type, 'stdio')
  assert.equal(m.env, undefined)
  assert.equal(m.args.length, 1)
  assert.ok(m.args[0].endsWith('/server.mjs'))
  const root = JSON.parse(readFileSync(join(plugin, '../../package.json')))
  assert.equal(root.dependencies, undefined)
  const manifest = JSON.parse(readFileSync(join(plugin, 'plugin.json')))
  assert.equal(manifest.version, root.version)
  assert.equal(manifest.extensions['com.openai'].interface.displayName, 'AntiGravity')
})
