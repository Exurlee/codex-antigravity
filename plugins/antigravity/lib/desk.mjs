import { Issue, need, token, digest, stamp, field, unlocked, release } from './common.mjs'
import { initial, group, select, preference, pin } from './catalog.mjs'
import { Store, topicKey } from './store.mjs'
import { choices, readChoice, guardFor, checkControl } from './intent.mjs'
import { planStatus, planCommand } from './plan.mjs'
import { plain } from './privacy.mjs'
import { AgyDriver, localData } from './driver.mjs'
import { consult } from './turn.mjs'
import { readFileSync } from 'node:fs'

function active(s) {
  return s && s.phase !== 'ended'
}
function snapshot(s) {
  if (!active(s)) return { phase: 'idle' }
  return {
    ...planStatus(s),
    subject: s.summary.topic,
    host: s.host,
    paused: s.paused,
    current: s.pinned,
    topicPreferences: s.pref,
    once: s.once,
    guest: s.guest,
    clarify: s.clarify,
    job: s.job?.id ?? null,
    lastId: s.last?.id,
    secondId: s.second?.id,
    draftId: s.draft?.id,
    unresolved: s.draft?.disputed || undefined,
    facts: s.summary.facts,
    decisions: s.summary.decisions,
    open: s.summary.open,
    interrupted: s.interrupted || undefined,
  }
}
function trigger(raw, guard) {
  const i = checkControl(raw, 'start', guard)
  need(!i.configOnly, 'CONFIRM', '调整偏好无需开启议题。')
  return i
}

export class Desk {
  constructor({ base = localData(), driver = new AgyDriver(base), store = new Store(base) } = {}) {
    this.driver = driver
    this.store = store
  }
  async call(name, args, ctx) {
    const key = topicKey(ctx.threadId)
    this.store.recover(key)
    const scope = guardFor(this.store, key)?.scope
    if (scope && !(name === 'agy_topic' && args.action === 'end')) {
      const existing = this.store.read(key)
      need(
        !existing?.scope || existing.scope === scope,
        'PROJECT',
        '该会话绑定的项目已变化。请切回原项目，或在新项目另开会话。'
      )
    }
    if (name === 'agy_topic') return this.topic(key, args, ctx)
    if (name === 'agy_models') return this.models(key, args, ctx)
    if (name === 'agy_consult') return consult(this, key, args, ctx)
    if (name === 'agy_plan') return planCommand(this.store, key, args)
    throw new Issue('ACTION', '未知操作。')
  }
  topic(key, a, ctx) {
    const db = this.store,
      guard = guardFor(db, key),
      action = a.action
    if (action === 'guide')
      return { guide: readFileSync(new URL('../skills/agy/SKILL.md', import.meta.url), 'utf8') }
    if (action === 'status' || action === 'replay') {
      const s = db.read(key)
      if (action === 'replay') {
        const r = [s?.last, s?.second, s?.draft].find(
          (v) => v && (!a.replyId || v.id === a.replyId)
        )
        need(r?.body, 'REPLAY', '没有这个编号的可重放原文。含获准片段的回复不在本地另存。')
        return { original: r }
      }
      return {
        ...snapshot(s),
        pluginVersion: release,
        guard: guard ? 'local_hook' : 'host_permissions',
        defaults: db.prefs().roles,
      }
    }
    if (action === 'open') {
      const topic = a.subject ? plain(a.subject, 480, '一句话议题') : ''
      return db.lock(key, () => {
        const old = db.read(key)
        if (old?.phase === 'awaiting_topic') {
          need(!old.paused && !guard?.pause && !guard?.end, 'PAUSED', '当前已暂停，未开启讨论。')
          if (!topic) return { ...snapshot(old), next: '只问用户想讨论什么，暂不调用模型。' }
          old.summary.topic = topic
          old.phase = 'discussion'
          db.save(key, old)
          return { ...snapshot(old), next: '问题已补全，查清所需事实后仅发送白话摘要。' }
        }
        trigger(a.command, guard)
        if (active(old)) {
          need(
            !topic || old.summary.topic === topic,
            'TOPIC_EXISTS',
            '当前会话已有另一议题，请另开会话或先明确结束旧议题。',
            snapshot(old)
          )
          return { ...snapshot(old), next: '沿用本议题，未重置主谈或重复发送。' }
        }
        const s = {
          version: 1,
          id: token(),
          host: 'primary',
          phase: topic ? 'discussion' : 'awaiting_topic',
          n: 1,
          summary: { topic, facts: '', decisions: '', open: '' },
          scope: guard?.scope,
          started: stamp(),
          paused: false,
          pref: db.prefs().roles,
          pinned: {},
          once: {},
          sessions: {},
          guest: null,
          clarify: null,
          job: null,
        }
        db.save(key, s)
        return {
          ...snapshot(s),
          guard: guard ? 'local_hook' : 'host_permissions',
          next: topic
            ? '只读查明相关事实。使用 agy_consult 提交白话摘要，控制短语和本地路径不会对外发送。'
            : '只问用户想讨论什么。用户答复后再次调用 open 填写 subject，无需用户重说口令。',
        }
      })
    }
    return db.edit(key, (s) => {
      if (action === 'end') {
        checkControl(a.command, 'end', guard)
        need(!s.job && s.phase !== 'handoff', 'PENDING', '请先取消等待或核实交接结果。')
        for (const k of Object.keys(s)) delete s[k]
        s.phase = 'ended'
        return {
          phase: 'ended',
          next: '已解除本地关联并清空本地议题正文，官方服务的会话历史不受影响。',
        }
      }
      if (action === 'cancel' || action === 'pause') {
        if (action === 'pause') checkControl(a.command, 'pause', guard)
        need(
          !['transferred', 'implementing', 'handoff'].includes(s.phase),
          'PHASE',
          '请在承接工作的 Codex 会话中管理执行。'
        )
        if (s.job) {
          s.interrupted = true
          s.sessions = {}
        }
        s.job = null
        s.clarify = null
        s.guest = null
        if (action === 'pause') s.paused = true
        return {
          ...snapshot(s),
          next: '不会再采纳已取消的回复。请求若已送达，订阅仍可能记录用量。',
        }
      }
      if (action === 'resume') {
        checkControl(a.command, 'resume', guard)
        s.paused = false
        return snapshot(s)
      }
      unlocked(s)
      if (action === 'back') {
        checkControl(a.command, 'back', guard)
        s.host = 'primary'
        s.guest = null
        s.clarify = null
      } else if (action === 'invite') {
        const c = checkControl(a.command, 'claude', guard)
        need(s.host !== 'claude', 'HOST', 'Claude 已是主谈。切回后才可单独邀请。')
        need(!s.clarify, 'CHOICE', '已有待确认的特邀方式，请用 choose 确认。', { choices })
        if (c.parallel || guard?.parallel) {
          s.clarify = { choices, suggested: guard?.suggested || c.suggested }
          s.invitationTurn = guard?.turn || guard?.at
          s.guest = null
          return {
            ...snapshot(s),
            next: '一次展示三个选择，等用户下一条答复。确认前不调用 Claude。',
          }
        }
        s.host = 'claude'
        s.clarify = null
        s.guest = null
      } else if (action === 'choose') {
        need(s.clarify, 'CHOICE', '当前没有待确认的 Claude 参与方式。')
        const choice = readChoice(field(a.command, 300, '用户的选择'))
        need(
          choice &&
            (!guard || (guard.choice === choice && s.invitationTurn !== (guard.turn || guard.at))),
          'CHOICE',
          '请等待用户在独立、针对原文、接替主持之间作出明确选择。',
          { choices }
        )
        if (choice === 'host') {
          s.host = 'claude'
          s.guest = null
        } else s.guest = choice
        s.clarify = null
        delete s.invitationTurn
      } else if (action === 'dispute') {
        need(s.draft && a.replyId === s.draft.id, 'DRAFT', '需要最新草案编号。')
        s.draft.disputed = true
      } else if (action === 'reconnect') {
        need(
          a.command && /(?:重[建连]|重开|重新连接|新建.{0,4}讨论)/.test(a.command),
          'CONFIRM',
          '请先确认重建讨论连接。'
        )
        s.sessions = {}
        s.interrupted = false
      } else throw new Issue('ACTION', '不支持的议题操作。')
      return snapshot(s)
    })
  }
  async models(key, a, ctx) {
    const db = this.store,
      s = db.read(key),
      role = a.role || 'primary',
      current = active(s)
    const prefs = db.prefs()
    if (a.action === 'status') return { defaults: prefs.roles, ...snapshot(s) }
    need(['primary', 'claude'].includes(role), 'ROLE', '不支持的角色。')
    if (a.action === 'usage') return { role, limits: await this.driver.quota(role, ctx.signal) }
    const rows = await this.driver.catalog(ctx.signal)
    const list = group(rows),
      revision = digest(JSON.stringify(list)).slice(0, 12)
    if (a.action === 'list')
      return { revision, models: list, defaults: prefs.roles, ...snapshot(s) }
    need(['set', 'reset'].includes(a.action), 'ACTION', '未知模型操作。')
    const scope = a.scope || 'topic'
    need(['default', 'turn', 'topic'].includes(scope), 'SCOPE', '请指定当轮、议题或长期默认值。')
    if (a.revision)
      need(a.revision === revision, 'STALE_CATALOG', '可用列表已变化，请按新列表重新选择。', {
        revision,
        models: list,
      })
    if (scope === 'default') checkControl(a.command, 'saveDefault', guardFor(db, key))
    else need(current, 'NO_TOPIC', '没有议题可应用临时设置。')
    if (scope !== 'default' || a.applyNow) {
      need(current, 'NO_TOPIC', '请先明确开启讨论。')
      unlocked(s)
    }
    need(a.model || a.effort || a.action === 'reset', 'INPUT', '请明确选择模型或档位。')
    const base =
      a.action === 'reset'
        ? initial()[role]
        : scope === 'default'
          ? prefs.roles[role]
          : s.pref[role]
    const { spec, row } =
      a.action === 'reset'
        ? { spec: base, row: select(rows, role, base) }
        : preference(rows, role, base, a.model, a.effort)
    const change = () => {
      if (scope === 'default')
        db.setPref((q) => {
          q.roles[role] = spec
          q.seen[row.model] = row.effort
        })
    }
    if (scope !== 'default' || a.applyNow) {
      db.edit(key, (t) => {
        unlocked(t)
        need(t.id === s.id, 'STALE_TOPIC', '当前议题已更换。')
        if (scope === 'turn') t.once[role] = pin(rows, role, spec)
        else {
          t.pref[role] = spec
          t.pinned[role] = pin(rows, role, spec)
          delete t.once[role]
          if (t.sessions[role]?.id !== row.id) delete t.sessions[role]
        }
        change()
      })
    } else change()
    return {
      role,
      scope,
      appliedToTopic: scope !== 'default' || !!a.applyNow,
      model: row.title,
      effort: row.effort,
      policy: spec.effort,
      next: '偏好已更新。未调用讨论模型，也没有更换主持人。',
    }
  }
}
