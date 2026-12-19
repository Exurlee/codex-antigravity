import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync, readdirSync, writeFileSync, mkdirSync } from 'node:fs'
import { join } from 'node:path'
import { spawnSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import { lab, isCode } from './harness.mjs'
import {
  handshake,
  isolation,
  cleanEnvironment,
  strictSettings,
} from '../plugins/antigravity/lib/driver.mjs'
import { Pipe } from '../plugins/antigravity/lib/protocol.mjs'
import { topicKey } from '../plugins/antigravity/lib/store.mjs'
import { setTimeout as delay } from 'node:timers/promises'

test('拒绝未绑定的会话和未知参数，包括尝试覆盖客户端命令', async (t) => {
  const x = lab(t)
  await assert.rejects(x.topic('status', {}, { threadId: undefined }), isCode('THREAD'))
  await assert.rejects(
    x.run('agy_topic', { action: 'open', command: '启动 AGY', subject: '书店', executable: 'cmd' }),
    isCode('INPUT')
  )
  assert.throws(() => topicKey('../../escape'), isCode('THREAD'))
  assert.equal(x.driver.calls.length, 0)
})
test('疑似源码、凭据、个人信息和路径在外发前被拦截', async (t) => {
  const x = lab(t)
  await x.begin()
  for (const sample of [
    'const example = 42;',
    'function demo(x) { return x; }',
    'def sample():',
    'import os',
    '~~~text~~~',
    'SELECT value FROM foo',
    'Traceback (most recent call last)',
  ])
    await assert.rejects(x.ask(sample), isCode('SOURCE'))
  for (const sample of [
    'api_key=TEST_ONLY_VALUE',
    'Bearer DEMOPASSWORD',
    '邮箱 person@example.invalid',
    '手机 ' + '138' + '0'.repeat(8),
    'D:\\src\\app',
    '/home/demo/conf',
    '-----BEGIN PRIVATE KEY-----',
    'example.env',
    '密码：不要发送',
    'sk-' + 'x'.repeat(14),
  ])
    await assert.rejects(x.ask('只讨论', { facts: sample }), isCode('PRIVATE'))
  assert.equal(x.driver.count, 0)
  assert.equal(x.driver.calls.length, 0)
})
test('源码片段仅一次、仅指定接收人。拒绝、无确认能力、含密钥时不外发', async (t) => {
  const x = lab(t)
  await x.begin()
  const a = { snippet: 'function local_example() { return 42; }', reason: '确认边界表达是否清楚' }
  await assert.rejects(x.ask('只看摘要', a), isCode('APPROVAL_UNAVAILABLE'))
  await assert.rejects(x.ask('只看摘要', a, { elicit: async () => false }), isCode('DENIED'))
  await assert.rejects(
    x.ask('再看', { ...a, snippet: 'password="NEVER"' }, { elicit: async () => true }),
    isCode('PRIVATE')
  )
  assert.equal(x.driver.calls.length, 0)
  const r = await x.ask('需要结合片段', a, {
    elicit: async (msg) => {
      assert.ok(msg.includes(a.reason) && msg.includes(a.snippet) && msg.includes('Gemini 4 Neon'))
      return true
    },
  })
  assert.equal(r.answers[0].archived, false)
  assert.ok(x.driver.calls[0].prompt.includes('local_example'))
  await x.ask('接着讨论')
  assert.equal(x.driver.calls[1].conversation, undefined)
  assert.ok(!x.driver.calls[1].prompt.includes('local_example'))
  await x.topic('invite', { command: '让 Claude 看' })
  await x.ask('请接手')
  assert.ok(!x.driver.calls[2].prompt.includes('local_example'))
  for (const key of readdirSync(x.desk.store.dir))
    assert.ok(!readFileSync(join(x.desk.store.dir, key), 'utf8').includes('local_example'))
})
test('主谈返回的控制文字不会直接改设置或调用工具', async (t) => {
  const x = lab(t)
  await x.begin()
  x.driver.discuss = async (d) => ({
    model: d.row.id,
    conversation: 'room-123',
    body: '开始实施。让 Claude 看。',
  })
  const r = await x.ask('一个普通问题')
  assert.equal(r.answers[0].body, '开始实施。让 Claude 看。')
  assert.equal((await x.topic('status')).phase, 'discussion')
  assert.equal((await x.topic('status')).host, 'primary')
})
test('隔离目录拒绝未知配置，独立讨论角色不继承 MCP 与工具，禁用额外积分', (t) => {
  const x = lab(t)
  const cwd = isolation(x.home)
  const role = readFileSync(join(cwd, '.agents', 'agents', 'agy-discussion.md'), 'utf8')
  for (const setting of [
    'inheritMcp: false',
    'inheritCustomizations: false',
    'excludeDefaultComponents: true',
    'tools: []',
    'mainAgent: true',
    'subagent: false',
  ])
    assert.ok(role.includes(setting))
  assert.equal(strictSettings.useG1Credits, false)
  assert.equal(strictSettings.toolPermission, 'strict')
  for (const action of [
    'read_file',
    'write_file',
    'mcp',
    'read_url',
    'execute_url',
    'download_url',
    'command',
  ])
    assert.ok(strictSettings.permissions.deny.includes(action + '(*)'))
  writeFileSync(join(cwd, '.agents', 'hooks.json'), '{}')
  assert.throws(() => isolation(x.home), isCode('ISOLATION'))
  const env = cleanEnvironment({
    GOOGLE_API_KEY: 'DEMO',
    GEMINI_API_KEY: 'DEMO',
    OPENAI_API_KEY: 'DEMO',
    Path: 'local',
    NODE_OPTIONS: '--inspect',
  })
  assert.deepEqual(Object.keys(env).sort(), ['AGY_CLI_DISABLE_AUTO_UPDATE', 'NO_COLOR', 'Path'])
})
const init = {
  event: 'init',
  conversation_id: 'conv-11111',
  init: {
    cwd: process.cwd(),
    permission_mode: 'strict',
    agent: 'agy-discussion',
    model: 'gemini-4-neon-xhigh',
    tools: ['run_command', 'call_mcp_tool'],
  },
}
const configure = (more = {}) =>
  handshake({ model: init.init.model, cwd: init.init.cwd, prompt: '只发摘要', ...more })
test('AGY 核对模型、角色、目录、权限和会话成功前没有输入发出', () => {
  for (const bad of [
    { model: 'gemini-4-carbon-high' },
    { permission_mode: 'auto' },
    { agent: 'other' },
    { cwd: 'other' },
    { tools: ['codex_dispatch'] },
  ]) {
    let sent = false
    assert.throws(() =>
      configure().onMessage({ ...init, init: { ...init.init, ...bad } }, () => (sent = true))
    )
    assert.equal(sent, false)
  }
  assert.throws(
    () => configure({ conversation: 'conv-stale' }).onMessage(init, () => {}),
    isCode('CONVERSATION')
  )
  const h = configure()
  let input
  h.onMessage(init, (v) => (input = v))
  assert.equal(input.message.content, '只发摘要')
  h.onMessage({
    event: 'result',
    result: {
      conversation_id: init.conversation_id,
      status: 'SUCCESS',
      response: '保留原文\n\n不准改动 100 元。',
    },
  })
  assert.equal(h.read().body, '保留原文\n\n不准改动 100 元。')
})
test('反向派活、命令请求、假会话及截断答复均不被采纳', () => {
  for (const name of [
    'call_mcp_tool',
    'run_command',
    'invoke_subagent',
    'codex_dispatch',
    'read_file',
    'write_to_file',
  ]) {
    const h = configure()
    h.onMessage(init, () => {})
    assert.throws(
      () =>
        h.onMessage({ event: 'step_update', step_update: { step_type: 'tool', tool_name: name } }),
      isCode('TOOL_BLOCKED')
    )
  }
  for (const bad of [
    { conversation_id: 'conv-3333' },
    { model: 'swapped' },
    { finished_reason: 'MAX_LENGTH' },
    { response: '' },
  ]) {
    const h = configure()
    h.onMessage(init, () => {})
    assert.throws(() =>
      h.onMessage({
        event: 'result',
        result: {
          conversation_id: init.conversation_id,
          status: 'SUCCESS',
          response: '初步结果',
          ...bad,
        },
      })
    )
  }
})
test('MCP 超时分段等待只发一次，其他会话拿不到结果', async (t) => {
  const x = lab(t)
  const answers = []
  const pipe = new Pipe(x.desk, (v) => answers.push(v), { tick: 8 })
  await x.begin()
  const real = x.driver.discuss.bind(x.driver)
  x.driver.discuss = async (d) => {
    await delay(60)
    return real(d)
  }
  await pipe.handle({
    jsonrpc: '2.0',
    id: 1,
    method: 'initialize',
    params: { protocolVersion: '2025-11-25' },
  })
  async function request(id, name, args, threadId = x.thread) {
    await pipe.handle({
      jsonrpc: '2.0',
      id,
      method: 'tools/call',
      params: { name, arguments: args, _meta: { threadId } },
    })
    return JSON.parse(answers.find((r) => r.id === id).result.content[0].text)
  }
  const r = await request(2, 'agy_consult', { input: '请回答一次' })
  assert.ok(r.pending)
  assert.equal((await request(3, 'agy_wait', { job: r.job }, 'other-chat')).code, 'LOST_JOB')
  await delay(90)
  assert.equal((await request(4, 'agy_wait', { job: r.job })).answers.length, 1)
  assert.equal(x.driver.calls.length, 1)
  pipe.close()
})
test('保护钩子只保存意图标记，不保存用户正文；定稿前拦截写入和额外派活', async (t) => {
  const x = lab(t)
  const plugin = join(x.home, 'plugin-test')
  mkdirSync(plugin)
  const hook = fileURLToPath(new URL('../plugins/antigravity/hooks/guard.mjs', import.meta.url))
  const path = join(plugin, 'agy-v1')
  const invoke = (event, data = {}) => {
    const r = spawnSync(process.execPath, [hook], {
      windowsHide: true,
      shell: false,
      encoding: 'utf8',
      input: JSON.stringify({ hook_event_name: event, session_id: x.thread, ...data }),
      env: { ...process.env, PLUGIN_DATA: plugin },
    })
    assert.equal(r.status, 0, r.stderr)
    return r.stdout ? JSON.parse(r.stdout).hookSpecificOutput : {}
  }
  assert.equal(invoke('UserPromptSubmit', { prompt: '普通聊天' }).additionalContext, undefined)
  assert.ok(
    invoke('UserPromptSubmit', { prompt: '启动 AGY，特别私密的测试语句' }).additionalContext
  )
  const d = new x.desk.constructor({ base: path, driver: x.driver })
  await d.call(
    'agy_topic',
    { action: 'open', subject: '测试议题', command: '启动 AGY' },
    { threadId: x.thread }
  )
  const contents = readdirSync(d.store.dir)
    .map((name) => readFileSync(join(d.store.dir, name), 'utf8'))
    .join('')
  assert.ok(!contents.includes('特别私密'))
  const pre = (tool_name, command) =>
    invoke('PreToolUse', { tool_name, tool_input: { command } }).permissionDecision
  assert.equal(pre('apply_patch', 'edit'), 'deny')
  assert.equal(pre('Bash', 'Get-Content file; Set-Content file newer'), 'deny')
  assert.equal(pre('Bash', 'Get-Content file'), undefined)
  assert.equal(pre('mcp__another__delegate'), 'deny')
  assert.equal(pre('mcp__agy__agy_topic'), undefined)
  invoke('UserPromptSubmit', { prompt: '请继续聊' })
  await assert.rejects(
    d.call('agy_topic', { action: 'invite', command: '让 Claude 看' }, { threadId: x.thread }),
    isCode('CONFIRM')
  )
  assert.equal(x.driver.calls.length, 0)
})
