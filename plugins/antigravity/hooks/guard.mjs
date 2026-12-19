// Trusted optional host hooks. Never open a network connection or persist user text.
import { Store, topicKey } from '../lib/store.mjs'
import { localData } from '../lib/driver.mjs'
import { intent, readChoice } from '../lib/intent.mjs'
import { digest } from '../lib/common.mjs'
import { freshPrompt } from '../lib/plan.mjs'
import path from 'node:path'
const out = (data) => process.stdout.write(JSON.stringify(data))
const deny = (message) =>
  out({
    hookSpecificOutput: {
      hookEventName: 'PreToolUse',
      permissionDecision: 'deny',
      permissionDecisionReason: message,
    },
  })
function safeRead(command) {
  const s = String(command || '').trim()
  if (
    !s ||
    s.length > 2200 ||
    /[\r\n;&|><\x60$%{}()!@^]|--(?:pre|exec|config|output|pager|ext-diff|textconv|open-files|filters|help|show-signature|upload-pack)|-(?:of|out|errorvar|pipelinevar|ov|outvariable|redirect|enc|command)\w*\b/i.test(
      s
    )
  )
    return false
  // One simple inspection at a time. Leave other execution to the host after explicit implementation.
  return (
    /^(?:Get-Content|Get-ChildItem|Get-Item|Get-Location|Test-Path|Resolve-Path|Select-String|Get-FileHash|pwd|cat|ls|head|tail|rg|grep)(?:\s|$)/i.test(
      s
    ) ||
    (/^git (?:ls-files|status|diff|log|show|rev-parse|grep)(?:\s|$)/i.test(s) &&
      !/\s-[a-z]*O\S*/.test(s))
  )
}
function run(q) {
  if (!q.session_id) return
  const db = new Store(localData()),
    key = topicKey(q.session_id)
  const s = db.read(key)
  const inDiscussion =
    s &&
    ['awaiting_topic', 'discussion', 'review', 'ready', 'handoff', 'transferred'].includes(s.phase)
  if (q.hook_event_name === 'UserPromptSubmit') {
    const text = String(q.prompt || '')
    const flags = intent(text)
    const prefs = /\b(?:agy|anti[-\s]?gravity)\b/i.test(text) && flags.config
    const gkey = 'g-' + key.slice(2)
    if (!inDiscussion && !flags.start && !prefs && !db.read(gkey)) return
    const folder = typeof q.cwd === 'string' && path.isAbsolute(q.cwd) ? path.resolve(q.cwd) : ''
    const scope = folder
      ? digest(process.platform === 'win32' ? folder.toLowerCase() : folder)
      : undefined
    db.lock(gkey, () =>
      db.save(gkey, {
        ...flags,
        scope,
        choice: readChoice(text),
        at: Date.now(),
        turn: q.turn_id ? digest(q.turn_id) : null,
      })
    )
    if (!inDiscussion && !flags.start) return
    if (inDiscussion && s.paused && !flags.resume && !flags.end) return
    const guidance = inDiscussion
      ? '本线程已有 AGY 议题。先调用 agy_topic status，按 agy 技能承接。未明确选择实施前只读。不要重复开题。'
      : '用户可能在明确调用 AGY。先核对真实意图，按 agy 技能办理。管理型号无需开题，引用示例不启动。'
    return out({
      hookSpecificOutput: { hookEventName: 'UserPromptSubmit', additionalContext: guidance },
    })
  }
  if (q.hook_event_name !== 'PreToolUse') return
  if (!inDiscussion) {
    if (s && s.phase !== 'ended') return
    const initial = db.read('g-' + key.slice(2))
    if (!initial?.start || initial.configOnly || Date.now() - initial.at > 15 * 60000) return
  }
  const name = q.tool_name || ''
  if (/^(?:mcp__agy__)?agy_(?:topic|consult|models|plan|wait)$/.test(name)) return
  if (
    /^(?:Bash|exec_command|shell|shell_command)$/.test(name) &&
    safeRead(q.tool_input?.command || q.tool_input?.cmd)
  )
    return
  if (
    /^(?:update_plan|request_user_input(_async)?|send_message_to_user_async|view_image|read_file|list_dir|grep_files|list_mcp_resources|list_mcp_resource_templates|search_tool|tool_search|request_permissions)$/.test(
      name
    )
  )
    return
  if (/(?:^|__)codex_app__(?:list_threads|read_thread|list_projects)$/.test(name)) return
  const dest = q.tool_input?.target
  if (
    s?.phase === 'handoff' &&
    /(?:^|__)codex_app__create_thread$/.test(name) &&
    s.plan?.text &&
    q.tool_input?.prompt === freshPrompt(s.plan) &&
    dest?.type === 'project' &&
    dest.environment?.type === 'local' &&
    dest.projectId
  ) {
    try {
      const first = db.edit(key, (t) => {
        if (
          t.phase !== 'handoff' ||
          t.delivery?.ticket !== s.delivery?.ticket ||
          t.delivery.attempted
        )
          return false
        t.delivery.attempted = true
        return true
      })
      if (first) return
    } catch {}
    return deny('这份计划已有交接记录或状态不明，请核实后再决定，勿重复派发。')
  }
  if (
    /^(?:Bash|exec_command|shell|shell_command|apply_patch|Edit|Write|write_stdin|spawn_agent|Agent|write_file|file_edit|mcp__|codex_app__|create_thread|computer_use)/i.test(
      name
    )
  )
    deny(
      'AGY 正在讨论或评审。请只做简单的只读查询。先核对计划并获得明确实施选择，或按用户要求结束议题。'
    )
}
let raw = ''
for await (const part of process.stdin) {
  raw += part
  if (raw.length > 800000) break
}
try {
  run(JSON.parse(raw))
} catch {
  if (/"hook_event_name"\s*:\s*"UserPromptSubmit"/.test(raw))
    out({ systemMessage: 'AGY 本地保护状态未能核对。请先检查宿主只读权限。' })
}
