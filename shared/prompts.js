// 前后端共用的提示词：桌面版由 Node 转发，安卓版在设备上直连模型
export const SYSTEM_BASE =
  '你是一位为中国读者服务的英语精读助教，擅长讲解 19 世纪英文政经类长难句与学术词汇。';

export function lookupMessages({ term, context, bookTitle }) {
  return [
    {
      role: 'system',
      content: `${SYSTEM_BASE} 你只输出 JSON 对象，不加任何解释、不加代码块标记。`,
    },
    {
      role: 'user',
      content: `我在精读英文《${bookTitle || 'Capital'}》（19 世纪政经著作，语言较古旧），选中的文本与上下文如下。

【选中文本】${term}

【所在句子/上下文】${context || '（无）'}

请输出这个 JSON：
{
  "kind": "word 或 sentence",
  "term": "选中内容的词典形（句子题时留空）",
  "phonetic": "英式音标，形如 /ˈvæljuː/，句子题留空",
  "pos": "词性简写，如 n. / v. / adj. / phrase，句子题留空",
  "literal": "字面基本义（句子题时填语法结构说明）",
  "meaning": "在上下文中的确切中文含义，30 字以内；句子题时填整句中文翻译",
  "example": "一句体现该词学术/经济学用法的英文例句",
  "example_zh": "例句中文翻译",
  "collocations": "常见搭配或易混词辨析，中文，60 字内"
}
若选中内容是一句或更长的话：kind 填 sentence，meaning 为整句翻译，literal 为长难句结构拆解，phonetic/pos/term 留空字符串。`,
    },
  ];
}

/**
 * 划词解析拆成"先用"和"后用"两段并发请求。
 *
 * 原因：一整份 JSON 有 8 个字段、两三百 token，按 30 tok/s 生成要五六秒，
 * 用户盯着"解析中…"很久才看到第一个字。真正要先知道的是"这词在这句里啥意思"，
 * 例句和搭配可以慢一拍。拆开后 core 只有一百来个 token，一两秒就能读完，
 * 而且两边并发跑，总时长并没有比一次贵多少。
 */
const bookLead = ({ term, context, bookTitle }) =>
  `我在精读英文《${bookTitle || 'Capital'}》（19 世纪政经著作，语言古旧）。
【选中文本】${term}
【上下文】${context || '（无）'}`;

export function lookupCoreMessages({ term, context, bookTitle }) {
  return [
    {
      role: 'system',
      content: `${SYSTEM_BASE} 只输出 JSON 对象，不加解释、不加代码块标记。`,
    },
    {
      role: 'user',
      content: `${bookLead({ term, context, bookTitle })}

只输出这 5 个字段（不要输出别的字段）：
{"kind":"word 或 sentence","term":"词典形","phonetic":"英式音标如 /ˈvæljuː/","pos":"n. / v. / adj. / phrase","meaning":"在当前语境中的确切中文含义，30 字内"}

选中内容是一句或更长时：kind 填 sentence，term/phonetic/pos 留空字符串，meaning 填整句中文翻译。`,
    },
  ];
}

export function lookupExtraMessages({ term, context, bookTitle }) {
  return [
    {
      role: 'system',
      content: `${SYSTEM_BASE} 只输出 JSON 对象，不加解释、不加代码块标记。`,
    },
    {
      role: 'user',
      content: `${bookLead({ term, context, bookTitle })}

只输出这 4 个字段（不要输出别的字段）：
{"literal":"字面基本义；若选中是句子，则填长难句的语法结构拆解","example":"一句体现该词学术/经济学用法的英文例句","example_zh":"例句中文翻译","collocations":"常见搭配或易混词辨析，中文，60 字内"}`,
    },
  ];
}

export function statsBlock(stats) {
  return `- 当前书目：《${stats.bookTitle}》，共 ${stats.totalPages} 页，已读到第 ${stats.currentPage} 页（进度 ${stats.percent}%）
- 全库生词：${stats.totalWords} 个，已掌握 ${stats.mastered} 个，今日待复习 ${stats.dueToday} 个
- 近 7 天新增生词：${stats.weekAdded} 个
- 每天可用于学习的时间：${stats.dailyMinutes} 分钟
- 目标：${stats.goal || '稳步读完该书，同时把生词真正记住'}
- 备注：${stats.note || '无'}`;
}

export function planMessages(stats) {
  return [
    {
      role: 'system',
      content: `${SYSTEM_BASE} 现在你是学习规划师，输出务实、可执行、不空洞的中文学习计划。只输出 Markdown 正文。`,
    },
    {
      role: 'user',
      content: `请为我制定一份英文《资本论》精读学习计划。

【我的现状】
${statsBlock(stats)}

【输出要求】
1. 纯 Markdown，不要寒暄、不要结尾客套，总长 600–800 字。
2. 结构：## 本周目标 → ## 每日日程（Markdown 表格：日期 | 阅读页码 | 精读要点 | 生词目标 | 复习 | 分钟）→ ## 今日清单 → ## 方法建议。
3. 「每日日程」表格按 7 天排，页码要基于当前页往后推算，符合我的每日时间。
4. 「今日清单」用 8–12 条 \`- [ ] \` 复选框任务，具体到页码区间、生词数量、复习数量。
5. 「方法建议」3 条，必须针对本书特点：19 世纪长句、抽象经济学名词（value / labour-power / surplus-value 等）、大量脚注。
6. 数值要前后自洽：每天阅读页数 × 天数 ≈ 本周推进量；生词目标总和要合理。`,
    },
  ];
}

export function organizeMessages(words) {
  const compact = words
    .slice(0, 220)
    .map((w) => `${w.term}${w.pos ? ` (${w.pos})` : ''}: ${w.meaning || ''}`)
    .join('\n');
  return [
    {
      role: 'system',
      content: `${SYSTEM_BASE} 现在你是词汇整理助手，帮读者把零散生词变成结构化的知识。只输出 Markdown 正文。`,
    },
    {
      role: 'user',
      content: `以下是我精读英文《资本论》时记下的生词（${words.length} 个，最多展示 220 个）：

${compact}

请帮我整理，输出纯 Markdown，600–900 字：
## 主题分组
按概念主题分组（例如：价值与劳动、资本与积累、流通与交换、社会关系、方法论/抽象名词、其他）。
每组一个表格：| 单词 | 词性 | 中文 | 记忆提示 |
## 核心词 Top 10
挑出最关键的 10 个，每个一句话说明为什么在本书里重要。
## 易混词辨析
3–5 组，格式：**A vs B** —— 一句话区别。
## 下一步建议
3 条，具体到怎么背、背多少。`,
    },
  ];
}

/** 从模型输出里抠出 JSON（容忍代码块与前后噪声） */
export function safeJson(text) {
  const cleaned = String(text || '')
    .replace(/^```(?:json)?/i, '')
    .replace(/```$/, '')
    .trim();
  try {
    return JSON.parse(cleaned);
  } catch {
    const m = cleaned.match(/\{[\s\S]*\}/);
    if (m) {
      try {
        return JSON.parse(m[0]);
      } catch {
        return null;
      }
    }
    return null;
  }
}
