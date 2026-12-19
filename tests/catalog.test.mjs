import { test } from 'node:test'
import assert from 'node:assert/strict'
import { lab, models, isCode } from './harness.mjs'
import {
  group,
  parseCatalog,
  quotaFor,
  initial,
  select,
} from '../plugins/antigravity/lib/catalog.mjs'
import { Issue } from '../plugins/antigravity/lib/common.mjs'
const neon = 'gemini-4-neon'
const newer = 'gemini-4-neon-max\tGemini 4 Neon (Max)'
test('目录识别直接可用型号，排除组合、Sonnet 和 Hydrogen', () => {
  const rows = parseCatalog('Fetching available models...\r\n' + models)
  const list = group(rows)
  assert.deepEqual(
    list.map((x) => x.title),
    ['Gemini 4 Neon', 'Gemini 4 Carbon', 'Claude Opus 5.5']
  )
  assert.deepEqual(list[0].efforts, ['xhigh', 'high', 'medium'])
  assert.equal(select(rows, 'primary', initial().primary).id, neon + '-xhigh')
  assert.equal(select(rows, 'claude', initial().claude).id, 'claude-opus-5-5-high')
  assert.throws(() => parseCatalog('not a directory'), isCode('CATALOG'))
})
test('新型号同名时不猜测版本，不允许未授权替代选项', async (t) => {
  const x = lab(t)
  await x.begin()
  x.driver.rows = parseCatalog(models + '\n' + 'gemini-5-neon-max\tGemini 5 Neon (Max)')
  await assert.rejects(x.select('neon', 'high'), isCode('MODEL_CHOICE'))
  await assert.rejects(x.select('gemini-4-hydrogen', 'high'), isCode('MODEL_CHOICE'))
  await assert.rejects(
    x.select('claude-sonnet-5-5', 'high', { role: 'claude' }),
    isCode('MODEL_CHOICE')
  )
  await assert.rejects(x.select('gemini-pro-orchestrator', 'high'), isCode('MODEL_CHOICE'))
  await x.select('gemini-5-neon', 'highest')
  assert.equal((await x.ask('第一轮')).answers[0].model, 'Gemini 5 Neon')
})
test('仅本轮、仅本题和跨议题的偏好独立', async (t) => {
  const x = lab(t)
  await x.begin()
  await x.select(neon, 'medium')
  await x.select(neon, 'high', { scope: 'turn' })
  assert.equal((await x.ask('第一项')).answers[0].effort, 'high')
  assert.equal((await x.ask('第二项')).answers[0].effort, 'medium')
  await assert.rejects(
    x.select(neon, 'high', { scope: 'default', command: '本题改用 high' }),
    isCode('CONFIRM')
  )
  await x.select(neon, 'high', { scope: 'default', command: '以后默认 high' })
  assert.equal((await x.ask('第三项')).answers[0].effort, 'medium')
  const second = { threadId: 'another-chat' }
  await x.begin(second)
  assert.equal((await x.ask('另一个议题', {}, second)).answers[0].effort, 'high')
})
test('新一代和新增更高档位不会打断在谈议题，下一题 Neon 升至最高，Opus 固定 High', async (t) => {
  const x = lab(t)
  await x.begin()
  await x.ask('原档位')
  x.driver.rows = parseCatalog(
    models + '\n' + newer + '\nclaude-opus-5-5-max\tClaude Opus 5.5 (Max)'
  )
  assert.equal((await x.ask('当前议题')).answers[0].effort, 'xhigh')
  await x.topic('end', { command: '结束议题' })
  await x.begin()
  assert.equal((await x.ask('新议题')).answers[0].effort, 'max')
  await x.topic('invite', { command: '让 Claude 看' })
  assert.equal((await x.ask('邀请后')).answers[0].effort, 'high')
})
test('旧档位消失时不降档，未知档位不猜顺序，选择明确时恢复', async (t) => {
  const x = lab(t)
  await x.begin()
  x.driver.rows = x.driver.rows.filter((r) => r.effort !== 'xhigh')
  await assert.rejects(x.ask('第一次'), isCode('MODEL_CHOICE'))
  await x.select(neon, 'high')
  assert.equal((await x.ask('第二次')).answers[0].effort, 'high')
  x.driver.rows = parseCatalog(models + '\ngemini-4-neon-special\tGemini 4 Neon (Special)')
  await assert.rejects(x.select(neon, 'highest'), isCode('MODEL_CHOICE'))
  assert.equal(x.driver.calls.length, 1)
})
test('目录顺序变化时拒绝按旧序号改选，查询不启动讨论', async (t) => {
  const x = lab(t)
  const { revision } = await x.run('agy_models', { action: 'list' })
  x.driver.rows.reverse()
  await assert.rejects(
    x.select(neon, 'high', { scope: 'default', command: '以后默认', revision }),
    isCode('STALE_CATALOG')
  )
  assert.equal((await x.topic('status')).phase, 'idle')
  assert.equal(x.driver.calls.length, 0)
})
test('统计官方额度时分别处理两类配额', () => {
  const text =
    'Gemini Models\tWeekly Limit Remaining\t75%\t2030-01-01T00:00:00Z\nClaude and GPT models\tWeekly Limit Remaining\t0%\t2030-01-02T00:00:00Z'
  assert.equal(quotaFor(text, 'primary')[0].remaining, 75)
  assert.equal(quotaFor(text, 'claude')[0].remaining, 0)
})
test('额度为零不会提交推理，也不改变角色', async (t) => {
  const x = lab(t)
  await x.begin()
  x.driver.quota = async () => {
    throw new Issue('QUOTA', 'empty')
  }
  await assert.rejects(x.ask('当前测试'), isCode('QUOTA'))
  assert.equal(x.driver.calls.length, 0)
  assert.equal((await x.topic('status')).host, 'primary')
})
test('模型报错最多重新查一次目录，不自动补发', async (t) => {
  const x = lab(t)
  await x.begin()
  let calls = 0
  x.driver.discuss = async () => {
    calls++
    throw new Issue('MODEL_INVALID', 'gone')
  }
  await assert.rejects(x.ask('换代情况'), isCode('MODEL_CHOICE'))
  assert.equal(x.driver.count, 2)
  assert.equal(calls, 1)
})
