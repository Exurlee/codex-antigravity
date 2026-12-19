import { test } from 'node:test'
import assert from 'node:assert/strict'
import { lab, isCode, review, draftText } from './harness.mjs'
import { intent } from '../plugins/antigravity/lib/intent.mjs'
import { digest, Issue } from '../plugins/antigravity/lib/common.mjs'
import { Desk } from '../plugins/antigravity/lib/desk.mjs'

test('中英文名称和语音别称，否定与引述不激活，定稿与实施分离', () => {
  for (const command of [
    '启动 AntiGravity',
    '启动 agy',
    '开议题',
    '把这个事情交给 Anti-Gravity 做',
    '交给AGY处理',
    '@AntiGravity 帮我讨论',
  ])
    assert.ok(intent(command).start, command)
  for (const command of [
    '不要开议题',
    '如何启动 AGY？',
    '示例：启动 AGY',
    '他说“把事情交给 AGY 做”',
    '先不启动 AntiGravity',
    '启动 Antigravity Desktop',
    '解释一下这个插件',
  ])
    assert.equal(intent(command).start, false, command)
  assert.ok(intent('让 Cloud 看').claude)
  for (const command of ['让 Claude 也给个方案', '请 Claude 同时看', '并行请 Claude 讨论'])
    assert.ok(intent(command).parallel)
  for (const command of [
    '别叫 Claude',
    '我说过“让 Claude 看”',
    '调整 Claude 的默认档位',
    'Claude 有哪些可选版本',
  ])
    assert.equal(intent(command).claude, false, command)
  for (const s of [
    '定了',
    '按这个定稿',
    '继续讨论',
    '不要开始实施',
    '他说“开始实施”',
    '先改一下再开始实施',
    '把这件事交给 AGY 做',
  ])
    assert.equal(intent(s).here, false, s)
  assert.ok(intent('开始实施').here)
  assert.ok(intent('清空上下文，新会话实施').fresh)
})
test('未打开、不同会话、重复开题、暂停、结束和恢复', async (t) => {
  const x = lab(t)
  await assert.rejects(x.ask('题目'), isCode('NO_TOPIC'))
  await assert.rejects(
    x.topic('open', { command: '不要开议题', subject: '错误激活' }),
    isCode('CONFIRM')
  )
  await x.begin()
  await x.begin()
  await assert.rejects(
    x.topic('open', { command: '开议题', subject: '另一题' }),
    isCode('TOPIC_EXISTS')
  )
  await x.ask('给个建议', { decisions: '第一天只试一家店。' })
  const reboot = new Desk({ base: x.home, driver: x.driver })
  const recovered = await reboot.call('agy_topic', { action: 'status' }, { threadId: x.thread })
  assert.match(recovered.decisions, /一家店/)
  await x.ask('第二轮')
  assert.ok(x.driver.calls[1].conversation)
  const b = { threadId: 'different-34' }
  assert.equal((await x.topic('status', {}, b)).phase, 'idle')
  await x.begin(b)
  await x.ask('新的需求', {}, b)
  assert.equal(x.driver.calls[2].conversation, undefined)
  assert.ok(!x.driver.calls[2].prompt.includes('一家店'))
  await x.topic('pause', { command: '先停一下' })
  await assert.rejects(x.ask('别再发'), isCode('PHASE'))
  await x.topic('resume', { command: '继续讨论' })
  await x.topic('end', { command: '结束议题' })
  await assert.rejects(x.ask('普通问题'), isCode('NO_TOPIC'))
  assert.equal((await x.topic('status', {}, b)).phase, 'discussion')
})
test('独立意见只能在三选一之后发出，复用主谈且对特邀隐藏原文', async (t) => {
  const x = lab(t)
  await x.begin()
  const main = (await x.ask('解释规则')).answers[0]
  const choice = await x.topic('invite', { command: '请 Claude 也给个方案' })
  assert.equal(choice.clarify.suggested, 'independent')
  await assert.rejects(x.ask('提前讨论'), isCode('CHOICE'))
  await assert.rejects(x.topic('choose', { command: '让 Claude 也给个方案' }), isCode('CHOICE'))
  assert.equal(x.driver.calls.length, 1)
  await x.topic('choose', { command: '独立给方案' })
  const answer = await x.ask('针对同一议题独立作答', { replyId: main.id })
  assert.equal(answer.answers.length, 2)
  assert.equal(answer.answers[0].body, main.body)
  assert.equal(answer.answers[1].effort, 'high')
  assert.ok(!x.driver.calls[1].prompt.includes('要包括 100 元吗'))
  assert.ok(!x.driver.calls[1].conversation)
  const next = await x.ask('下一轮请主谈继续')
  assert.equal(next.answers[0].model, 'Gemini 4 Neon')
  assert.equal(
    (await x.topic('replay', { replyId: next.answers[0].id })).original.body,
    next.answers[0].body
  )
})
test('没有可复用主谈原文时独立双答，两个输入互相隔离', async (t) => {
  const x = lab(t)
  await x.begin()
  await x.topic('invite', { command: '同时请 Claude 看看' })
  await x.topic('choose', { command: '1' })
  const r = await x.ask('请给出建议', { facts: '只用于书店' })
  assert.equal(x.driver.calls.length, 2)
  for (const req of x.driver.calls) {
    assert.equal(req.conversation, undefined)
    assert.match(req.prompt, /只用于书店/)
    assert.doesNotMatch(req.prompt, /要包括 100/)
  }
  assert.deepEqual(
    r.answers.map((a) => a.role),
    ['primary', 'claude']
  )
})
test('针对原文的特邀只看到所选版本，不取代主持', async (t) => {
  const x = lab(t)
  await x.begin()
  const a = await x.ask('看一下这个需求')
  assert.equal(
    (await x.topic('invite', { command: '让 Claude 也看看这个方案' })).clarify.suggested,
    'supplement'
  )
  await x.topic('choose', { command: '针对原文补充' })
  await assert.rejects(x.ask('补充', { replyId: 'wrong' }), isCode('STALE_REPLY'))
  await x.ask('补充', { replyId: a.answers[0].id })
  assert.ok(x.driver.calls[1].prompt.includes('要包括 100 元吗'))
  assert.equal((await x.topic('status')).host, 'primary')
})
test('接棒两轮与切回，传递最新决定，不混用模型会话', async (t) => {
  const x = lab(t)
  await x.begin()
  await x.ask('初步判断')
  await x.topic('invite', { command: '让 Claude 看' })
  await x.ask('接着讨论')
  await x.ask('明确这个选择', { decisions: '不能叠加。' })
  await x.topic('back', { command: '切回 Neon' })
  await x.ask('接下来怎么办')
  assert.deepEqual(
    x.driver.calls.map((r) => r.role),
    ['primary', 'claude', 'claude', 'primary']
  )
  assert.notEqual(x.driver.calls[2].conversation, x.driver.calls[3].conversation)
  assert.match(x.driver.calls[3].prompt, /不能叠加/)
})
test('事实更正一次，同一条不再自动重写，分歧阻止定稿', async (t) => {
  const x = lab(t)
  await x.begin()
  const a = await x.ask('整理方案', { kind: 'draft' })
  await assert.rejects(
    x.ask('我偏爱第二种', { kind: 'correct', replyId: a.draftId }),
    isCode('FACT')
  )
  const fix = await x.ask('现有系统以分结算', {
    kind: 'correct',
    basis: 'verified_fact',
    replyId: a.draftId,
  })
  assert.ok(fix.draftId)
  await assert.rejects(
    x.ask('再改一次', { kind: 'correct', basis: 'verified_fact', replyId: fix.draftId }),
    isCode('CORRECTION')
  )
  await x.topic('dispute', { replyId: fix.draftId })
  await assert.rejects(
    x.plan('freeze', { draftId: fix.draftId, command: '定稿' }),
    isCode('DISPUTE')
  )
  assert.equal(x.driver.calls.length, 2)
})
test('定稿只做评审，不接受过期编号、外部引述和重复派发', async (t) => {
  const x = lab(t)
  const ready = await x.prepare()
  const { planId } = ready
  assert.ok(ready.plan.includes(draftText))
  assert.equal(ready.choices.length, 3)
  await assert.rejects(x.ask('更多'), isCode('PHASE'))
  await assert.rejects(x.plan('here', { planId, command: '定稿' }), isCode('CONFIRM'))
  await assert.rejects(x.plan('here', { planId, command: '主谈说「开始实施」' }), isCode('CONFIRM'))
  await assert.rejects(x.plan('here', { planId: 'old', command: '开始实施' }), isCode('STALE_PLAN'))
  const result = await x.plan('here', { planId, command: '开始实施' })
  assert.equal(result.authorized, 'here')
  await assert.rejects(x.plan('here', { planId, command: '开始实施' }), isCode('DISPATCHED'))
  assert.equal(x.driver.calls.length, 1)
})
test('改技术后重新展示，改业务后回到主谈，前版失效', async (t) => {
  const x = lab(t)
  const { planId } = await x.prepare()
  await x.plan('revise', { planId, kind: 'technical' })
  await assert.rejects(x.plan('review', { ...review, blocked: true }), isCode('BLOCKED'))
  const next = await x.plan('review', { ...review, steps: '增加边界检查。' })
  assert.notEqual(planId, next.planId)
  await assert.rejects(x.plan('fresh', { planId, command: '新会话实施' }), isCode('STALE_PLAN'))
  await x.plan('revise', { planId: next.planId, kind: 'business' })
  const s = await x.topic('status')
  assert.equal(s.phase, 'discussion')
  assert.equal(s.draftId, undefined)
  await assert.rejects(x.plan('review', review), isCode('PHASE'))
})
test('新会话传递完整全文，失败保留原计划，未知结果防重放', async (t) => {
  const x = lab(t)
  const { planId, plan } = await x.prepare()
  let r = await x.plan('fresh', { planId, command: '新会话实施' })
  assert.equal(r.hash, digest(plan))
  assert.ok(r.prompt.includes(plan))
  assert.ok(!r.prompt.includes('按已确认的门槛'))
  await x.plan('handoff_result', { planId, ticket: r.delivery.ticket, result: 'not_started' })
  assert.equal((await x.plan('view')).plan, plan)
  r = await x.plan('fresh', { planId, command: '清空上下文后实施' })
  const params = { planId, ticket: r.delivery.ticket, result: 'unknown' }
  assert.equal((await x.plan('handoff_result', params)).phase, 'handoff')
  await assert.rejects(x.plan('here', { planId, command: '开始实施' }), isCode('DISPATCHED'))
  await assert.rejects(
    x.plan('handoff_result', {
      ...params,
      result: 'success',
      newThread: x.thread,
      receivedHash: r.hash,
    }),
    isCode('HANDOFF')
  )
  await assert.rejects(
    x.plan('handoff_result', {
      ...params,
      result: 'success',
      newThread: 'thread-new',
      receivedHash: 'partial',
    }),
    isCode('HANDOFF')
  )
  assert.equal(
    (
      await x.plan('handoff_result', {
        ...params,
        result: 'success',
        newThread: 'thread-new',
        receivedHash: r.hash,
      })
    ).phase,
    'transferred'
  )
})
test('切换档位、目录查询或取消期间旧回复不得覆盖新状态', async (t) => {
  const x = lab(t)
  await x.begin()
  let unblock, started
  const seen = new Promise((r) => {
    started = r
  })
  x.driver.discuss = async (d) => {
    started()
    await new Promise((r) => {
      unblock = r
    })
    return { body: 'old', model: d.row.id, conversation: 'conversation123' }
  }
  const active = x.ask('请讨论')
  await seen
  await assert.rejects(x.ask('重复'), isCode('BUSY'))
  await assert.rejects(x.select('neon', 'high'), isCode('BUSY'))
  await x.topic('cancel')
  unblock()
  await assert.rejects(active, isCode('CANCELLED'))
  assert.equal((await x.topic('status')).lastId, undefined)
})
test('失败不重复提交，网络超时后明确重试', async (t) => {
  const x = lab(t)
  await x.begin()
  const send = x.driver.discuss.bind(x.driver)
  x.driver.discuss = async () => {
    throw new Issue('NETWORK', 'offline')
  }
  await assert.rejects(x.ask('方案'), isCode('NETWORK'))
  x.driver.discuss = send
  await assert.rejects(x.ask('方案'), isCode('UNCERTAIN'))
  await x.ask('方案', { confirmRetry: true })
  await assert.rejects(x.ask('方案'), isCode('DUPLICATE'))
})
