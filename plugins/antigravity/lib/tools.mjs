import { need } from './common.mjs'
const str = (description, maxLength = 500) => ({
  type: 'string',
  description,
  minLength: 1,
  maxLength,
})
const pick = (values, description) => ({ type: 'string', enum: values.split(' '), description })
const bool = (description) => ({ type: 'boolean', description })
const command = str('用户本轮的操作短语，只传决定该动作的原话，不传完整聊天。仅本地核对。', 300)
function tool(name, description, properties, required = ['action'], external = false) {
  return {
    name,
    description,
    inputSchema: { type: 'object', properties, required, additionalProperties: false },
    annotations: {
      readOnlyHint: false,
      destructiveHint: false,
      idempotentHint: false,
      openWorldHint: external,
    },
  }
}
export const tools = [
  tool(
    'agy_topic',
    '用户明确说启动 AntiGravity、开议题或交给 AGY 时使用。未加载技能或无法读文件先用 guide 取得说明。管理暂停、点名 Claude、切回、查看和结束。此工具本身不向模型发送信息。',
    {
      action: pick(
        'open status guide replay pause resume end cancel invite choose back dispute reconnect',
        'guide 取本机使用规则，open 开题，invite 点名 Claude（也或并行时先返回三个选项），choose 按用户下一条答复，back 切回，replay 重看原文，dispute 标记定稿前的争议。'
      ),
      command,
      subject: str(
        'open 提供一句白话议题，无路径、源码、密钥或身份信息。未给主题时省略此参数，进入等待主题阶段。',
        480
      ),
      replyId: str('重放、争议标记所指的原文编号。', 80),
    }
  ),
  tool(
    'agy_models',
    'AGY 模型管理。查询官方目录和额度或按用户要求调整档位，不开议题、不调用推理、不切主持。禁止 Hydrogen、Sonnet 5.5 及编排模式。',
    {
      action: pick(
        'list status usage set reset',
        'list 刷新目录。status 仅看偏好。usage 查询额度。set 或 reset 修改。'
      ),
      role: pick(
        'primary claude',
        '默认 primary（Neon 等 Gemini 讨论型号）或 claude（默认 Opus）。'
      ),
      model: str('来自列表的精确 model 名或无歧义的短名。不传表示保留当前型号。', 110),
      effort: str('例如 highest、xhigh、high、medium。按当前目录校验。', 30),
      scope: pick('turn topic default', '仅一轮、当前议题（默认）或跨议题默认值。'),
      applyNow: bool('只有用户希望同时修改本议题和以后默认才设 true。'),
      revision: str('按列表中的序号选择时必须传相应列表的 revision。', 32),
      command,
    },
    ['action'],
    true
  ),
  tool(
    'agy_consult',
    '向已开启议题中的主谈或确认的特邀顾问提交白话材料。使用本机 AGY CLI 和订阅，可能消耗额度。返回署名原文或 job。不可发送项目原文、路径、敏感信息。',
    {
      kind: pick(
        'ask draft correct',
        'ask 日常讨论或一次特邀意见，draft 整理方案，correct 只纠正上次可证实的事实错误。'
      ),
      input: str('仅本轮必要的白话问题、用户选择或事实更正。不要放控制命令或原始聊天。', 3500),
      facts: str('相关项目事实的完整白话摘要，传入则替换原摘要。', 2500),
      decisions: str('迄今用户已拍板的全部关键取舍（保留理由）。', 2000),
      open: { ...str('仍待决定的问题，已全部解决时传空字符串。', 1000), minLength: 0 },
      replyId: str(
        '纠错、针对原文补充、复用已有主谈原文时提供该条 replyId。独立方案不传则双方各自作答。',
        80
      ),
      basis: pick('verified_fact', 'correct 要求已有可靠证据。'),
      snippet: str('默认省略。仅限确实必要的小段源码，必须通过额外可见的逐次确认才会发送。', 1200),
      reason: str('使用该片段的必要性，须先向用户说明。', 240),
      confirmRetry: bool('只有告知不确定结果后用户明确要求重新发送才设 true。'),
    },
    ['input'],
    true
  ),
  tool(
    'agy_plan',
    '先定稿，再由 Codex 只读评审并展示完整计划。仅在用户明确选择后返回执行交接。不会自行修改代码、发消息或创建会话。',
    {
      action: pick(
        'freeze review view revise here fresh handoff_result',
        'freeze 需定稿指令。review 提交只读评审。view 重看。revise 改稿。here 当前实施。fresh 准备全新会话。handoff_result 核实新会话。'
      ),
      command,
      draftId: str('用户看到且明确拍板的最新草案编号。', 80),
      planId: str('精确的当前计划 ID。', 90),
      decisions: str('用户的关键业务选择、理由和本次不做的事。', 3000),
      review: str('只读技术检查结论和影响范围。', 4000),
      steps: str('能够独立执行的步骤。', 6000),
      risks: str('风险及处理方式。', 2400),
      tests: str('验收场景、测试步骤与预期。', 4800),
      blocked: bool('是否仍有阻碍。只有明确 false 才展示实施选项。'),
      kind: pick('technical business', '改稿是否改变业务选择。'),
      ticket: str('fresh 给出的交接凭单。', 80),
      newThread: str('实际新建的会话标识。', 200),
      receivedHash: str('交接完整性确认后的内容哈希。', 64),
      receivedPrompt: str(
        '可选。新会话实际收到的完整首条用户消息，原样传入以核实交接。不可从原请求重建。仅本地比对。',
        33500
      ),
      result: pick(
        'success not_started unknown',
        '只在确认有新线程且计划完整送达时成功；未启动或状态不明时保留原计划。'
      ),
    }
  ),
  tool(
    'agy_wait',
    '只查询该会话尚未返回的 AGY 操作。pending 时继续等待同一 job，不会重复提交。',
    {
      job: str('前次返回的 job 标识。', 64),
    },
    ['job']
  ),
]
export function validate(name, args) {
  const tool = tools.find((t) => t.name === name)
  need(tool, 'ACTION', '未知 AGY 工具。')
  const { required, properties } = tool.inputSchema
  need(
    args &&
      typeof args === 'object' &&
      !Array.isArray(args) &&
      required.every((k) => Object.hasOwn(args, k)),
    'INPUT',
    '缺少必要的工具参数。'
  )
  for (const [key, value] of Object.entries(args)) {
    const spec = Object.hasOwn(properties, key) && properties[key]
    need(
      spec &&
        typeof value === spec.type &&
        (!spec.enum || spec.enum.includes(value)) &&
        (spec.type !== 'string' ||
          (spec.minLength === 0 && value === '') ||
          (value.trim() && value.length <= (spec.maxLength ?? 120))),
      'INPUT',
      '参数类型、名称或长度不正确。'
    )
  }
}
