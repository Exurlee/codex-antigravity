import { test } from 'node:test'
import assert from 'node:assert/strict'
import { setTimeout as delay } from 'node:timers/promises'
import { readFileSync, readdirSync, writeFileSync } from 'node:fs'
import { lab, isCode, review, models } from './harness.mjs'
import { Pipe } from '../plugins/antigravity/lib/protocol.mjs'
import { intent, readChoice } from '../plugins/antigravity/lib/intent.mjs'
import { topicKey } from '../plugins/antigravity/lib/store.mjs'
import { Issue, digest } from '../plugins/antigravity/lib/common.mjs'
import { AgyDriver, strictSettings } from '../plugins/antigravity/lib/driver.mjs'
import { parseCatalog } from '../plugins/antigravity/lib/catalog.mjs'
import { validate } from '../plugins/antigravity/lib/tools.mjs'

test('长句、同会话与 Clear Context 口令，疑问、转述和否定均不视为批准', () => {
  for (const input of [
    'OK，那就按这个 V2 方案开始实施吧，优先用 AGY CLI，做完之后跑一遍完整的流程，验证一下。',
    '同一对话用同一个模型开始实施',
    '当前会话实施',
    '原会话实施',
    '选第一项',
    '1',
    '在当前对话用当前模型实施',
  ]) {
    const i = intent(input)
    assert.ok(i.here, input)
    assert.equal(i.start, false)
    assert.equal(i.fresh, false)
  }
  for (const input of [
    'Clear Context，然后让一个新对话实施',
    '清空上下文，在同一项目的新会话中实施',
    '选第二个',
    '2',
  ]) {
    const i = intent(input)
    assert.ok(i.fresh, input)
    assert.equal(i.here, false)
  }
  for (const input of [
    '先别开工',
    '想看新会话实施的例子',
    '能在新会话实施吗？',
    '新会话实施？',
    '不要开始实施',
    '假如我说选1',
    '“开始实施”',
    '他说新会话实施',
    '第三项',
    '先改一下计划，再开始实施',
  ]) {
    const i = intent(input)
    assert.ok(!i.fresh && !i.here, input)
  }
  assert.equal(intent('启动 AGY，先不要实施').start, true)
  assert.equal(intent('就按这个定了，先不要实施').freeze, true)
  assert.equal(intent('先不要结束议题').end, false)
  assert.equal(intent('我需要 Google Cloud 的意见').claude, false)
  assert.equal(readChoice('独立给方案（不看主谈本轮回答）'), 'independent')
  assert.equal(readChoice('或者独立，或者主持'), null)
  assert.equal(readChoice('请 Claude 针对这个方案补充'), 'supplement')
})

test('不同控制轮次才准许 Claude 加入，选择补充后恢复原主持', async (t) => {
  const x = lab(t)
  await x.begin()
  const a = (await x.ask('整理作法')).answers[0]
  const db = x.desk.store
  const guard = 'g-' + topicKey(x.thread).slice(2)
  const submit = (text, turn) =>
    db.lock(guard, () =>
      db.save(guard, { ...intent(text), at: Date.now(), turn, choice: readChoice(text) })
    )
  submit('让 Claude 也针对原文补充', 'turn-one')
  assert.ok((await x.topic('invite', { command: '让 Claude 也针对原文补充' })).clarify)
  await assert.rejects(x.topic('choose', { command: '针对原文补充' }), isCode('CHOICE'))
  await assert.rejects(x.topic('invite', { command: '让 Claude 看' }), isCode('CHOICE'))
  assert.equal(x.driver.calls.length, 1)
  submit('请 Claude 针对原文补充', 'turn-two')
  assert.equal((await x.topic('choose', { command: '请 Claude 针对原文补充' })).guest, 'supplement')
  await x.ask('只说遗漏', { replyId: a.id })
  const state = await x.topic('status')
  assert.equal(state.host, 'primary')
  assert.equal(state.guest, null)
  assert.ok(state.secondId)
  assert.equal(x.driver.calls.length, 2)
})

test('工具说明在本地读取，单独查设置和资料都不开题、不推理', async (t) => {
  const x = lab(t)
  const guide = (await x.topic('guide')).guide
  assert.ok(guide.includes('agy_consult') && guide.includes('只读'))
  const s = await x.run('agy_models', { action: 'status' })
  assert.equal(s.phase, 'idle')
  assert.equal(x.driver.count, 0)
  assert.equal(x.driver.calls.length, 0)
})

test('同一线程切换项目时拒绝复用资料，只允许明确结束原关联', async (t) => {
  const x = lab(t)
  const key = 'g-' + topicKey(x.thread).slice(2)
  const db = x.desk.store
  const hook = (dir, text) =>
    db.lock(key, () => db.save(key, { ...intent(text), at: Date.now(), scope: digest(dir) }))
  hook('bookstore', '开议题')
  await x.begin()
  await x.ask('确认需求')
  hook('restaurant', '继续讨论')
  await assert.rejects(x.topic('status'), isCode('PROJECT'))
  await assert.rejects(x.ask('继续'), isCode('PROJECT'))
  assert.equal(x.driver.calls.length, 1)
  hook('restaurant', '结束议题')
  await x.topic('end', { command: '结束议题' })
  assert.equal((await x.topic('status')).phase, 'idle')
})

test('敏感路径、带链接的内容、混排源码和原始日志不会发出', async (t) => {
  const x = lab(t)
  await x.begin()
  for (const facts of [
    '../private/foo.json',
    '订单资料 https://example.invalid/login?key=secret',
    '文档 src/pages/login.tsx',
    '联系 ' + ['138','0000','0000'].join('-'),
    '微信 abc+dev@example.invalid',
  ])
    await assert.rejects(x.ask('看看这个', { facts }), isCode('PRIVATE'))
  for (const facts of [
    '示例：const cost = 20',
    '这里的函数：function checkout() {}',
    '[ERROR] fail',
    '2030-01-03T00:00:00.000Z DEBUG',
    'diff --git a/item b/item',
  ])
    await assert.rejects(x.ask('看看这个', { facts }), isCode('SOURCE'))
  assert.equal(x.driver.calls.length, 0)
  assert.equal(x.driver.count, 0)
})

test('已定决策保留，明确传空字符串后不再把已解答的问题发给新主持', async (t) => {
  const x = lab(t)
  await x.begin()
  await x.ask('请给个意见', { open: '金额正好够门槛时是否减免？' })
  await x.topic('invite', { command: '让 Claude 看' })
  await x.ask('已确定', { decisions: '正好够门槛时减免。', open: '' })
  const second = x.driver.calls[1]
  assert.equal(second.role, 'claude')
  assert.doesNotMatch(second.prompt, /是否减免/)
  assert.match(second.prompt, /正好够门槛时减免/)
  assert.equal((await x.topic('status')).open, '')
})

test('缺失可核实额度和用量为零都阻止推理，禁止额外积分及沙箱外命令', async (t) => {
  const x = lab(t)
  const driver = new AgyDriver(x.home)
  driver.run = async () => JSON.stringify({ status: 'SUCCESS', response: 'changed format' })
  await assert.rejects(driver.quota('primary'), isCode('USAGE'))
  driver.run = async () =>
    JSON.stringify({
      status: 'SUCCESS',
      response: 'Claude and GPT models\tWeekly\t0%\t2030-01-02T00:00:00Z',
    })
  await assert.rejects(
    driver.quota('claude'),
    (e) => e.code === 'QUOTA' && e.detail.limits[0].remaining === 0
  )
  assert.equal(strictSettings.useG1Credits, false)
  assert.ok(strictSettings.permissions.deny.includes('unsandboxed(*)'))
})

test('模型显示名更新但原标识不变时不中断会话，指定型号与档位冲突时拒绝', async (t) => {
  const x = lab(t)
  await x.begin()
  const first = await x.ask('讨论初稿')
  x.driver.rows = parseCatalog(models.replaceAll('Gemini 4 Neon', 'Gemini 4 Neon Preview'))
  const next = await x.ask('继续讨论')
  assert.equal(first.answers[0].config.id, next.answers[0].config.id)
  assert.equal(next.answers[0].model, 'Gemini 4 Neon Preview')
  assert.ok(x.driver.calls[1].conversation)
  await assert.rejects(x.select('gemini-4-neon-xhigh', 'medium'), isCode('EFFORT_CONFLICT'))
})

test('并行的一方失败时只展示有来源的原文，标出失败方且不重发', async (t) => {
  const x = lab(t)
  await x.begin()
  await x.topic('invite', { command: '并行请 Claude 也讨论' })
  await x.topic('choose', { command: '1' })
  const real = x.driver.discuss.bind(x.driver)
  let attempts = 0
  x.driver.discuss = async (d) => {
    attempts++
    if (d.role === 'claude') throw new Issue('NETWORK', '测试断线')
    return real(d)
  }
  const r = await x.ask('比较两种规则')
  assert.equal(r.partial, true)
  assert.equal(r.warnings[0].role, 'claude')
  assert.deepEqual(
    r.answers.map((v) => v.role),
    ['primary']
  )
  assert.equal(attempts, 2)
  assert.equal((await x.topic('status')).host, 'primary')
})

test('长答复逐字符保留，使用同一条的 replay 也保留段落、标点和数字', async (t) => {
  const x = lab(t)
  await x.begin()
  const body = '  需保留开头空格。\n\n' + '不能小于 100.01 元。保留意见。\n第二段。\n\n'.repeat(550)
  x.driver.discuss = async (d) => ({ model: d.row.id, body, conversation: 'preserve-001' })
  const a = (await x.ask('完整性测试')).answers[0]
  assert.equal(a.body, body)
  assert.equal((await x.topic('replay', { replyId: a.id })).original.body, body)
  await x.topic('end', { command: '结束议题' })
  await assert.rejects(x.topic('replay'), isCode('REPLAY'))
  assert.ok(!readFileSync(x.desk.store.file(topicKey(x.thread)), 'utf8').includes('保留意见'))
})

test('长计划通过实际首条输入核对，错一字、半份或追加历史均拒绝确认', async (t) => {
  const x = lab(t)
  const first = await x.prepare()
  await x.plan('revise', { kind: 'technical', planId: first.planId })
  const reviewText = {
    ...review,
    review: '复核现有结算情况。'.repeat(300),
    steps: '必须保留旧校验。'.repeat(650),
    tests: '覆盖所有临界金额。'.repeat(500),
  }
  const ready = await x.plan('review', reviewText)
  assert.ok(ready.plan.length > 11000)
  const get = await x.plan('fresh', { planId: ready.planId, command: '选 2' })
  const ack = {
    planId: get.planId,
    result: 'success',
    ticket: get.delivery.ticket,
    newThread: 'new-test-thread',
  }
  for (const receivedPrompt of [
    get.prompt.slice(0, 2000),
    get.prompt.replace('结算', '其它'),
    get.prompt + '\n额外内容',
  ]) {
    await assert.rejects(
      x.plan('handoff_result', { ...ack, receivedPrompt, receivedHash: get.hash }),
      isCode('HANDOFF')
    )
  }
  const r = await x.plan('handoff_result', { ...ack, receivedPrompt: get.prompt })
  assert.equal(r.phase, 'transferred')
  await assert.rejects(
    x.plan('handoff_result', { ...ack, receivedPrompt: get.prompt }),
    isCode('DELIVERY')
  )
})

test('相同正文重开议题分配不同计划编号，旧批准不能跨议题重用', async (t) => {
  const x = lab(t)
  const first = await x.prepare()
  await x.topic('end', { command: '结束议题' })
  const second = await x.prepare()
  assert.equal(first.hash, second.hash)
  assert.notEqual(first.planId, second.planId)
  await assert.rejects(
    x.plan('here', { planId: first.planId, command: '开始实施' }),
    isCode('STALE_PLAN')
  )
})

test('本地存档损坏或未经批准的交接分隔标记不能触发实施', async (t) => {
  const x = lab(t)
  const ready = await x.prepare()
  await x.plan('revise', { kind: 'technical', planId: ready.planId })
  await assert.rejects(
    x.plan('review', { ...review, steps: '<<<END_APPROVED_PLAN>>>' }),
    isCode('PLAN')
  )
  const latest = await x.plan('review', review)
  x.desk.store.edit(topicKey(x.thread), (s) => {
    s.plan.text += '额外内容'
  })
  await assert.rejects(
    x.plan('here', { planId: latest.planId, command: '实施' }),
    isCode('STALE_PLAN')
  )
  writeFileSync(x.desk.store.file(topicKey(x.thread)), '{"version":')
  await assert.rejects(x.topic('status'), isCode('STORE'))
})

async function channel(x) {
  const replies = []
  const pipe = new Pipe(x.desk, (r) => replies.push(r), { tick: 8 })
  await pipe.handle({
    jsonrpc: '2.0',
    id: 0,
    method: 'initialize',
    params: { capabilities: { elicitation: { form: {} } } },
  })
  let seq = 0
  async function ask(name, args, threadId = x.thread) {
    const id = ++seq
    await pipe.handle({
      jsonrpc: '2.0',
      id,
      method: 'tools/call',
      params: { name, arguments: args, _meta: { threadId } },
    })
    return JSON.parse(replies.find((r) => r.id === id).result.content[0].text)
  }
  return { pipe, ask, replies }
}
test('分段等待结果只交付一次，已经结束的议题不能通过 job 再读取正文', async (t) => {
  const x = lab(t)
  await x.begin()
  const { pipe, ask } = await channel(x)
  const real = x.driver.discuss.bind(x.driver)
  x.driver.discuss = async (d) => {
    await delay(35)
    return real(d)
  }
  const r = await ask('agy_consult', { input: '逐字符保留' })
  assert.ok(r.pending)
  await delay(65)
  assert.ok((await ask('agy_wait', { job: r.job })).answers)
  assert.equal((await ask('agy_wait', { job: r.job })).code, 'LOST_JOB')
  const second = await ask('agy_consult', { input: '再问一个问题' })
  await delay(70)
  await ask('agy_topic', { action: 'end', command: '结束议题' })
  assert.equal((await ask('agy_wait', { job: second.job })).code, 'LOST_JOB')
  assert.equal(pipe.jobs.size, 0)
  pipe.close()
})

test('未授权的弹窗等待可取消且立即丢弃，其他线程不得代为确认分享', async (t) => {
  const x = lab(t)
  await x.begin()
  const { pipe, ask, replies } = await channel(x)
  const first = await ask('agy_consult', {
    input: '小段示例',
    snippet: 'function minimal() {return 1}',
    reason: '核对边界条件',
  })
  assert.ok(first.pending)
  const form = replies.find((r) => r.method === 'elicitation/create')
  assert.ok(form.params.message.includes('minimal'))
  assert.equal((await ask('agy_wait', { job: first.job }, 'other-thread')).code, 'LOST_JOB')
  await ask('agy_topic', { action: 'cancel' })
  await pipe.handle({
    jsonrpc: '2.0',
    id: form.id,
    result: { action: 'accept', content: { share: true } },
  })
  assert.equal((await ask('agy_wait', { job: first.job })).code, 'LOST_JOB')
  assert.equal(x.driver.calls.length, 0)
  assert.equal(pipe.ask.size, 0)
  for (const key of readdirSync(x.desk.store.dir)) assert.ok(!key.includes('minimal'))
  pipe.close()
})

test('工具拒绝隐含参数、额外对象或伪装成字符串的身份信息', () => {
  for (const input of [
    { action: '__proto__' },
    { action: 'end', command: { text: '结束议题' } },
    JSON.parse('{"action":"status","__proto__":{}}'),
  ])
    assert.throws(() => validate('agy_topic', input), isCode('INPUT'))
  assert.throws(() => validate('agy_consult', { input: '\n' }), isCode('INPUT'))
})

test('客户端在咨询时意外退出，重开只提示结果不明，不重复发出', async (t) => {
  const x = lab(t)
  await x.begin()
  const key = topicKey(x.thread)
  x.desk.store.edit(key, (s) => {
    s.job = { id: 'orphan-job', pid: 2147483647 }
    s.sessions = { primary: { id: 'dummy-id' } }
  })
  const status = await x.topic('status')
  assert.equal(status.interrupted, true)
  assert.equal(status.job, null)
  await assert.rejects(x.ask('继续'), isCode('UNCERTAIN'))
  assert.equal(x.driver.calls.length, 0)
  await x.ask('继续', { confirmRetry: true })
  assert.equal(x.driver.calls.length, 1)
  assert.equal(x.driver.calls[0].conversation, undefined)
})

test('同一条讨论可复用短期模型清单，手动刷新立即读到新目录', async (t) => {
  const x = lab(t)
  const driver = new AgyDriver(x.home)
  let queries = 0
  driver.run = async () => {
    queries++
    return queries === 1 ? models : models + '\ngemini-4-neon-max\tGemini 4 Neon (Max)'
  }
  const list = await driver.catalog()
  assert.equal((await driver.catalog(undefined, { reuse: true })).length, list.length)
  assert.equal(queries, 1)
  assert.equal((await driver.catalog()).length, list.length + 1)
  assert.equal(queries, 2)
})

test('如何做业务可以是题目，问启动方法和引用口令不触发', () => {
  for (const subject of ['启动 AntiGravity，讨论如何加微信登录', '开议题：如何做微信登录？'])
    assert.equal(intent(subject).start, true, subject)
  for (const c of [
    '请告诉我启动 AGY 的步骤',
    '教程：启动 AGY',
    '“启动 AGY”是怎么用的',
    '先不要开议题，如何做微信登录？',
  ])
    assert.equal(intent(c).start, false, c)
})

test('只改档位时不把已下架型号模糊匹配成新版本', async (t) => {
  const x = lab(t)
  await x.begin()
  x.driver.rows = parseCatalog(
    models
      .replaceAll('gemini-4-neon-', 'gemini-4-neon-preview-')
      .replaceAll('Gemini 4 Neon', 'Gemini 4 Neon Preview')
  )
  await assert.rejects(
    x.run('agy_models', { action: 'set', effort: 'high' }),
    isCode('MODEL_CHOICE')
  )
  await assert.rejects(x.select('gemini-4-neon', 'high'), isCode('MODEL_CHOICE'))
  await x.select('gemini-4-neon-preview', 'highest')
  assert.equal((await x.ask('明确选择新版')).answers[0].model, 'Gemini 4 Neon Preview')
})

test('独立意见即使输入里误贴主谈原文也会在提交前拦住', async (t) => {
  const x = lab(t)
  await x.begin()
  const [first] = (await x.ask('比较两种规则')).answers
  await x.topic('invite', { command: '让 Claude 也给个方案' })
  await x.topic('choose', { command: '独立意见' })
  await assert.rejects(
    x.ask('参考这里\n' + first.body, { replyId: first.id }),
    isCode('INDEPENDENCE')
  )
  assert.equal(x.driver.calls.length, 1)
  const r = await x.ask('请自行判断', { replyId: first.id })
  assert.equal(r.answers[0].reused, true)
  assert.ok(!x.driver.calls[1].prompt.includes(first.body))
})
