import { field, need } from './common.mjs'

// Only short control phrases are checked. A host hook stores booleans, never a user's full prompt.
const trimQuotes = (text) =>
  String(text || '')
    .normalize('NFKC')
    .replace(
      /\x60{3}[\s\S]*?\x60{3}|\x60[^\x60\n]*\x60|「[^」]*」|『[^』]*』|“[^”]*”|‘[^’]*’|"[^"\n]*"|'[^'\n]*'|^\s*>.*$/gm,
      ' '
    )
    .replace(/anti[-\s]?gravity|\bagy\b/gi, 'AGY')
    .replace(/\b(?:claude|cloud)\b|克劳德|克劳徳/gi, 'Claude')
    .replace(/neon|霓虹/gi, 'Neon')
    .trim()
    .slice(0, 1800)
const negativeLead =
  /(?:不(?:要|用|需要|许|得|准|想|能|必)|别|暂缓|禁止|取消|无需|先不|别再|并非|暂不|还不|没有让|不打算)/
const hypothetical =
  /(?:示例|举例|例子|口令是什么|怎么(?:用|启动|调用)|如何|假如|如果|假设|说过|他说|她说|原话是|介绍一下|什么意思|解释(?:一下)?这句|翻译|代码里|文档中|提到过|命令格式|什么是|告诉我.{0,15}(?:步骤|方式|方法)|教程|演示一下)/
const unsure =
  /(?:[?？]|是否|能不能|好不好|可不可以|是不是|要不要|可以吗|行不行|还是|吗[，。,\s]*$)/
const explicitRepeat = /(?:也|并行|同时|一[起并]|另外|第二(?:种|份)|独立(?:的)?意见|补充|另给)/

function positive(clauses, pattern) {
  return clauses.some(
    (c) => pattern.test(c) && !negativeLead.test(c) && !unsure.test(c) && !hypothetical.test(c)
  )
}
function implementation(s, clauses) {
  const doubtful =
    unsure.test(clauses[0] || '') ||
    hypothetical.test(s.slice(0, 32)) ||
    clauses.some(
      (c) => negativeLead.test(c) && /(?:实施|执行|实现|清空|新会话|开工|动手|改代码|开始)/.test(c)
    )
  const revise =
    /(?:调整|修改(?:一下)?(?:计划|方案)|改稿|先改|重做|改一下|改为|想改|要改|重新讨论|补充(?:一下)?(?:计划|方案)|再讨论|differently)/i.test(
      s
    )
  if (doubtful || revise) return { here: false, fresh: false, revise }
  // Only an affirmative phrase or a direct menu selection can authorize a handoff.
  const strip = s.toLowerCase().replace(/[。，,.!！、：:\s]/g, '')
  const core = strip
    .replace(/^(clearcontext|清(?:除|空)(?:上下文|历史))然后让(?:一个)?/, '$1')
    .replace(
      /^(?:(?:ok|okay|好(?:的)?|确认|可以|现在|请|那就|就|直接|同意|我选(?:择)?|选择|选|继续|由?codex|让codex|按(?:这个|此|当前|刚才的|上面的)?(?:v\d+)?(?:方案|计划)?))+/,
      ''
    )
  const freshMenu = /^(?:2|二|第二[个项]|新会话|新对话|clearcontext)$/.test(core)
  const hereMenu = /^(?:1|一|第一[个项]|当前对话|当前会话|原会话|原对话)$/.test(core)
  const action =
    '(?:开始实施|开始执行|实施|执行计划|执行|动手实施|开始改代码|实现|开工|implement(?:theplan)?)'
  const end = '(?:吧|即可|了)?(?:然后|请|优先|完成后|做完|并|记得|测试|跑一遍|验证|用|$)'
  const fresh =
    freshMenu ||
    (new RegExp(
      '^(?:(?:clearcontext|清(?:除|空)(?:上下文|历史))(?:之后|后)?(?:再)?(?:让codex)?)?(?:(?:开|在|用|另开|新建|转到)?(?:一个)?(?:同一项目的)?新(?:的)?(?:对话|会话|线程)(?:中|里)?(?:让codex)?(?:再)?)?' +
        action +
        end
    ).test(core) &&
      /(?:新(?:的)?(?:对话|会话|线程)|清(?:除|空)(?:上下文|历史)|clearcontext)/.test(core))
  const here =
    !fresh &&
    (hereMenu ||
      new RegExp(
        '^(?:(?:在|用)?(?:当前|这个|原|原来|同一|同一个|本)(?:会话|对话|线程)(?:里|中)?(?:用(?:当前|同一个)模型)?(?:直接|继续)?)?' +
          action +
          end
      ).test(core))
  return { here, fresh, revise }
}

export function intent(raw = '') {
  const s = trimQuotes(raw)
  const clauses = s
    .split(/[。！!，,;；:：\n]/)
    .map((c) => c.trim())
    .filter(Boolean)
  const negative = clauses.some(
    (c) => negativeLead.test(c) && /(?:AGY|开议题|Claude|实施|开工|执行|动代码|交给)/.test(c)
  )
  const clean = !hypothetical.test(clauses[0] || '')
  const desktop =
    /(?:启动|打开|运行)\s*(?:AGY\s*)?(?:客户端|桌面(?:版|应用|端)|Desktop|App|CLI)(?:\s|$|[。！.!,，])/i.test(
      s
    )
  const open =
    /(?:开(?:个|一个|新)?议题|(?:启动|调用|启用|使用|用上|找|请|问问|唤起|让|用|交[给由]|转给|委托给|调起|开启)\s*(?:这个)?(?:插件\s*)?[$@]?AGY|^(?:[$@]AGY|AGY\s*(?:帮|来|讨论|接手|请|开会|谈谈))|(?:^|\s)[$@]AGY\b)/i
  const start =
    clean &&
    !desktop &&
    (positive(clauses, open) || /^AGY[,，]\s*(?:帮|来|讨论|接手|请|开会|谈谈)/.test(s))
  const config =
    /(?:列出|查看|查询|刷新|换|选|调整|改|调|默认|恢复|固定|档位|什么模型|哪些模型|思考|额度|最高|effort|high|medium|low|模型列表)/i.test(
      s
    )
  const adjusting =
    config &&
    /(?:以后|设为|设成|默认|设置|调整|调成|改成|固定|列表|刷新|查看|查询)/.test(s) &&
    !/(?:主持|让.{0,8}看|给.*(?:方案|意见)|参与|主谈|接手|加入)/.test(s)
  const invite =
    /(?:叫|请|让|给|找|问|换|用|听|交由|邀请|咨询|想听|切到|切成|切换|改由|加上|同时|一起|并行)\s*(?:一下|给)?\s*(?:Claude|Opus)|(?:Claude|Opus)\s*(?:也|来|请|给|看|说|出|提供|主持|主谈|接手|参与|加入|同时|并行|补充|独立)/i
  const claude =
    clean &&
    positive(clauses, invite) &&
    !adjusting &&
    !/(?:云端|云服务|云平台|google\s+cloud|cloud\s+(?:run|storage)|云存储)/i.test(String(raw))
  const parallel = claude && explicitRepeat.test(s)
  const transition = implementation(s, clauses)
  const freeze =
    clean &&
    !transition.revise &&
    positive(
      clauses,
      /(?:定稿|拍板|就按.{0,12}定了|这(?:个|样)定了|就这么定|确认(?:这份|这个)?方案|方案确认|^定了|^确定了|^同意方案|^定案|^锁定方案)/i
    )
  return {
    start: start && !transition.here && !transition.fresh,
    negative,
    config,
    claude,
    parallel,
    freeze,
    ...transition,
    configOnly: adjusting,
    saveDefault: clean && positive(clauses, /(?:以后|今后|默认|始终|永久|全局|一直使用)/),
    back:
      clean &&
      positive(
        clauses,
        /(?:回|换|改|切|恢复|让|由|启用|用).{0,10}(?:Neon|Gemini|原主谈|原主持|原来)/i
      ),
    end:
      (clean &&
        positive(
          clauses,
          /(?:关闭|结束|退出|停止|关掉)(?:这个|本次|本轮|当前)?\s*(?:议题|讨论|AGY|会话)/i
        )) ||
      /^取消(?:这个|本次|当前)?\s*(?:议题|讨论|AGY)[。！!]*$/.test(s),
    pause:
      positive(clauses, /(?:暂停|先停|等等|停一下|暂时停)/) || /别再发|先不要再发|先别发/.test(s),
    resume: clean && positive(clauses, /(?:继续|恢复|重启|接着)/),
    suggested: /(?:这个方案|这份|上述|刚才|现有|已有|原文|原方案|补充|看看.{0,4}方案)/.test(s)
      ? 'supplement'
      : 'independent',
  }
}
export function checkControl(raw, flag, guard) {
  const parsed = intent(field(raw, 300, '用户的本地操作短语'))
  need(
    parsed[flag] && (!guard || guard[flag]),
    'CONFIRM',
    '没有识别到用户对这一步的明确授权。请保持当前进度。'
  )
  return parsed
}
export const choices = {
  independent: '独立给方案（不看主谈本轮回答）',
  supplement: '针对当前方案原文补充一轮',
  host: '由 Claude 接手主持，直到切回',
}
export function readChoice(text) {
  const s = trimQuotes(text).replace(/\([^)]*\)/g, '')
  if (negativeLead.test(s) || unsure.test(s) || hypothetical.test(s)) return null
  const results = []
  if (
    /^(?:选(?:择)?|我选)?(?:1|一|第一[个项]|A)(?:$|[\s,，.。])|独立|另写|各自|第一[个项]/i.test(s)
  )
    results.push('independent')
  if (
    /^(?:选(?:择)?|我选)?(?:2|二|第二[个项]|B)(?:$|[\s,，.。])|原文|针对|补充|第二[个项]/i.test(s)
  )
    results.push('supplement')
  if (
    /^(?:选(?:择)?|我选)?(?:3|三|第三[个项]|C)(?:$|[\s,，.。])|主持|主谈|接[手棒]|第三[个项]/i.test(
      s
    )
  )
    results.push('host')
  return results.length === 1 ? results[0] : null
}
export function guardFor(store, key) {
  const g = store.read('g-' + key.slice(2))
  return g && Date.now() - g.at < 3 * 3600_000 ? g : null
}
