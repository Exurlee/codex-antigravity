import { createHash, randomBytes } from 'node:crypto'
import { readFileSync } from 'node:fs'

export const release = JSON.parse(
  readFileSync(new URL('../plugin.json', import.meta.url), 'utf8')
).version

export class Issue extends Error {
  constructor(code, message, detail = {}) {
    super(message)
    this.name = 'Issue'
    this.code = code
    this.detail = detail
  }
}
export function need(ok, code, message, detail) {
  if (!ok) throw new Issue(code, message, detail)
}
export const digest = (data) => createHash('sha256').update(data).digest('hex')
export const token = (n = 12) => randomBytes(n).toString('hex')
export const stamp = () => new Date().toISOString()
export function unlocked(s) {
  need(!s.job, 'BUSY', '上轮正在进行，请等待或取消。', { job: s.job?.id })
  need(s.phase === 'discussion' && !s.paused, 'PHASE', '当前阶段不允许向讨论模型发送内容。')
}
export function field(s, max = 6000, label = '内容') {
  need(
    typeof s === 'string' &&
      s.trim() &&
      s.length <= max &&
      !/[\u0000-\u0008\u000b\u000c\u000e-\u001f]/u.test(s),
    'INPUT',
    label + '须为非空文本，最多 ' + max + ' 个字符。'
  )
  return s.trim()
}
export function problem(err) {
  if (err instanceof Issue)
    return { ok: false, code: err.code, message: err.message, ...err.detail }
  const code = ['EPERM', 'EACCES', 'ENOSPC', 'EROFS', 'ENOENT', 'EIO'].includes(err?.code)
    ? err.code
    : 'UNEXPECTED'
  return {
    ok: false,
    code,
    message: '本地操作未完成。请检查插件数据目录、可用空间和客户端权限。不会自动重发。',
  }
}
