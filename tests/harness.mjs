import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { Desk } from '../plugins/antigravity/lib/desk.mjs'
import { parseCatalog } from '../plugins/antigravity/lib/catalog.mjs'
import { validate } from '../plugins/antigravity/lib/tools.mjs'
import { token } from '../plugins/antigravity/lib/common.mjs'
export const models = [
  'gemini-4-neon-high\tGemini 4 Neon (High)',
  'gemini-4-neon-xhigh\tGemini 4 Neon (XHigh)',
  'gemini-4-neon-medium\tGemini 4 Neon (Medium)',
  'gemini-4-carbon-high\tGemini 4 Carbon (High)',
  'gemini-4-hydrogen-high\tGemini 4 Hydrogen (High)',
  'gemini-pro-orchestrator-neon\tOrchestrator (Neon)',
  'claude-opus-5-5-high\tClaude Opus 5.5 (High)',
  'claude-opus-5-5-medium\tClaude Opus 5.5 (Medium)',
  'claude-sonnet-5-5-high\tClaude Sonnet 5.5 (High)',
].join('\n')
export const draftText = '满 100 元（含）减 10 元。不能叠加。没有达到门槛的订单原价结算。'
export class Fake {
  constructor() {
    this.rows = parseCatalog(models)
    this.calls = []
    this.sequence = 0
    this.count = 0
  }
  async catalog() {
    this.count++
    return this.rows
  }
  async quota() {
    return [{ remaining: 50 }]
  }
  async discuss(d) {
    this.calls.push(d)
    const i = ++this.sequence
    return {
      body:
        d.kind === 'draft'
          ? draftText
          : d.kind === 'independent'
            ? '独立意见'
            : d.kind === 'supplement'
              ? '补充意见'
              : '第 ' + i + ' 轮\n\n不自动减免。要包括 100 元吗？',
      model: d.row.id,
      conversation: d.conversation || token(12),
    }
  }
}
export function lab(t, driver = new Fake()) {
  const home = mkdtempSync(join(tmpdir(), 'agy-offline-'))
  t.after(() => {
    if (
      !resolve(home).startsWith(resolve(tmpdir()) + '\\agy-offline-') &&
      !resolve(home).startsWith(resolve(tmpdir()) + '/agy-offline-')
    )
      throw new Error('not a test folder')
    rmSync(home, { recursive: true, force: true })
  })
  const desk = new Desk({ driver, base: home })
  const thread = 'sample-chat-01'
  const run = async (name, args = {}, ctx = {}) => {
    validate(name, args)
    return desk.call(name, args, { threadId: thread, ...ctx })
  }
  const topic = (action, extra = {}, ctx) => run('agy_topic', { action, ...extra }, ctx)
  const begin = (ctx) =>
    topic('open', { command: '启动 AntiGravity', subject: '给虚构的书店设计优惠券。' }, ctx)
  const ask = (input, more = {}, ctx) => run('agy_consult', { input, ...more }, ctx)
  const select = (model, effort, more = {}) =>
    run('agy_models', { action: 'set', model, effort, ...more })
  const plan = (action, more = {}) => run('agy_plan', { action, ...more })
  const prepare = async () => {
    await begin()
    const { draftId } = await ask('按已确认的门槛整理一份方案。', {
      kind: 'draft',
      decisions: '100 元整也减免，避免误解。',
    })
    await plan('freeze', { command: '就按这个定了', draftId })
    return plan('review', review)
  }
  return { home, thread, desk, driver, run, topic, begin, ask, select, plan, prepare }
}
export const review = {
  review: '订单按分计算。当前只按原价结算。',
  steps: '更新优惠逻辑，再测试边界。',
  risks: '禁止浮点金额。',
  tests: '99.99 不减，100 减 10，101 同样减 10。',
  blocked: false,
}
export const isCode = (code) => (e) => e.code === code
