import { need, Issue } from './common.mjs'

export const initial = () => ({
  primary: { model: 'gemini-4-neon', effort: 'highest', floor: 'xhigh' },
  claude: { model: 'claude-opus-5-5', effort: 'high' },
})
const order = ['none', 'minimal', 'low', 'medium', 'high', 'xhigh', 'max', 'ultra']
const rank = (e) => order.indexOf(e)
const norm = (v) =>
  String(v ?? '')
    .toLowerCase()
    .normalize('NFKC')
    .replace(/[\s._-]+/g, '')
export function level(s) {
  const n = norm(s)
  if (['extra', 'extrahigh', 'xhigh', '超高'].includes(n)) return 'xhigh'
  if (['最高', '最高档', 'highest', 'autohighest'].includes(n)) return 'highest'
  return { 高: 'high', 中: 'medium', 低: 'low', 极高: 'xhigh' }[n] || n
}
export function excluded(id) {
  return /hydrogen|orchestrat|sonnet[\s._-]*5[\s._-]*5(?:\D|$)|5[\s._-]*5[\s._-]*sonnet|workhorse|auto.?rout|agent.?router/i.test(
    id
  )
}
// Only accept complete records issued by agy models. Never construct a runnable slug.
export function parseCatalog(text) {
  const rows = [],
    seen = new Set()
  for (const raw of text.replace(/\x1b\[[\d;]*m/g, '').split(/\r?\n/)) {
    const match = raw
      .trim()
      .match(/^([a-z0-9][a-z0-9._-]{1,100})\s+(.+?)\s+\(([\p{L}\d _-]{1,28})\)$/u)
    if (!match) continue
    const [, id, title, label] = match
    if (excluded(id + ' ' + title) || seen.has(id)) continue
    const role =
      /^claude-/.test(id) && /^Claude\b/i.test(title)
        ? 'claude'
        : /^gemini-/.test(id) && /^Gemini\b/i.test(title)
          ? 'primary'
          : null
    if (!role) continue
    const effort = level(label)
    if (!effort || effort === 'highest') continue
    const parts = id.split('-')
    let model = id
    for (let n = 1; n <= 2; n++) {
      if (level(parts.slice(-n).join('-')) === effort) {
        model = parts.slice(0, -n).join('-')
        break
      }
    }
    // An unrecognised name is selectable by its exact ID, never inferred to be a successor.
    rows.push({ id, model, title, role, effort })
    seen.add(id)
  }
  need(rows.length, 'CATALOG', '没有识别出可用的直连讨论模型。请检查登录、目录格式或刷新 AGY。')
  return rows
}
export function group(rows, role) {
  const map = new Map()
  for (const r of rows) {
    if (role && r.role !== role) continue
    if (!map.has(r.model))
      map.set(r.model, { role: r.role, model: r.model, title: r.title, efforts: [] })
    map.get(r.model).efforts.push(r.effort)
  }
  for (const g of map.values()) g.efforts.sort((a, b) => rank(b) - rank(a))
  return [...map.values()]
}
export function select(rows, role, spec) {
  const candidates = rows.filter(
    (r) => r.role === role && r.model === spec.model && !excluded(r.id + ' ' + r.title)
  )
  const notFound = (reason) => {
    throw new Issue('MODEL_CHOICE', reason, {
      role,
      requested: spec,
      choices: group(rows, role),
      next: '选择具体型号和档位，也可先暂停。未调用替代模型。',
    })
  }
  if (!candidates.length) notFound('原型号不在最新可选列表中。')
  if (spec.effort === 'highest') {
    if (candidates.some((r) => rank(r.effort) < 0))
      notFound('这个型号出现了排序未知的档位，请明确指定。')
    const top = candidates.reduce((a, b) => (rank(a.effort) > rank(b.effort) ? a : b))
    if (spec.floor && rank(top.effort) < rank(spec.floor))
      notFound('原最高档已经不可用，需由你确认是否降低。')
    return top
  }
  const found = candidates.find((r) => r.effort === level(spec.effort))
  if (!found) notFound('这个型号已不提供指定的思考档位。')
  return found
}
export function preference(rows, role, base, model, effort) {
  need(['primary', 'claude'].includes(role), 'ROLE', '请选择主谈或特邀角色。')
  const name = model?.trim() || base.model
  const available = rows.filter((r) => r.role === role && !excluded(r.id + ' ' + r.title))
  const exact = available.find((r) => r.id === name)
  const same = available.filter((r) => [norm(r.model), norm(r.title)].includes(norm(name)))
  const allowShort = !!model && !/^(?:gemini|claude)[-_]/i.test(name) && !/\d/.test(name)
  const hits = exact
    ? [exact]
    : same.length
      ? same
      : !allowShort
        ? []
        : available.filter(
            (r) =>
              norm(name).length >= 4 &&
              (norm(r.title).includes(norm(name)) || norm(r.model).includes(norm(name)))
          )
  need(
    !excluded(name) && new Set(hits.map((r) => r.model)).size === 1,
    'MODEL_CHOICE',
    '型号不存在、被排除或对应多个版本。请从可用型号中选定一个。',
    { role, choices: group(rows, role) }
  )
  const chosen = hits[0].model
  const target = level(effort || exact?.effort || base.effort)
  if (exact && effort)
    need(exact.effort === target, 'EFFORT_CONFLICT', '完整型号与指定档位互相矛盾。')
  const spec = { model: chosen, effort: target }
  const row = select(rows, role, spec)
  if (target === 'highest') spec.floor = row.effort
  return { spec, row }
}
export function pin(rows, role, spec) {
  const resolved = select(rows, role, spec)
  return { model: resolved.model, effort: resolved.effort, id: resolved.id, title: resolved.title }
}
export function quotaFor(json, role) {
  const text = typeof json === 'string' ? json : json?.response
  if (!text) return []
  return text
    .split(/\r?\n/)
    .map((line) => line.split('\t'))
    .filter(([name]) => (role === 'claude' ? /claude/i.test(name) : /gemini/i.test(name)))
    .flatMap(([, window, remaining, reset]) => {
      const n = /^(\d+(?:\.\d+)?)%$/.exec(remaining?.trim() || '')
      if (!n) return []
      const time = Date.parse(reset)
      return [
        {
          window,
          remaining: +n[1],
          reset: Number.isFinite(time) ? new Date(time).toISOString() : null,
        },
      ]
    })
}
