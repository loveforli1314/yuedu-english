// 安卓端（Capacitor）实现：没有 Node 后端，数据存本机 localStorage，AI 直连模型
import { BUILTIN_BOOKS } from './booklist.js';
import { putBookBytes, deleteBookBytes } from './bookStore.js';
import { createCache, runLookup } from '../../shared/lookup.js';
import { planMessages, organizeMessages } from '../../shared/prompts.js';

const K = {
  settings: 'yd.settings',
  words: 'yd.words',
  highlights: 'yd.highlights',
  plans: 'yd.plans',
  books: 'yd.books',
  imported: 'yd.imported',
};

const DEFAULT_SETTINGS = {
  apiKey: '',
  baseUrl: 'https://api.deepseek.com',
  model: 'deepseek-chat',
  dailyMinutes: 30,
  targetWordsPerDay: 8,
  readerName: '同学',
};

const DAY = 86400000;
const now = () => Date.now();
const uid = () =>
  typeof crypto !== 'undefined' && crypto.randomUUID
    ? crypto.randomUUID()
    : `w${Date.now().toString(36)}${Math.random().toString(36).slice(2, 8)}`;

function read(key, fallback) {
  try {
    const raw = localStorage.getItem(key);
    return raw ? JSON.parse(raw) : fallback;
  } catch {
    return fallback;
  }
}

function write(key, value) {
  try {
    localStorage.setItem(key, JSON.stringify(value));
  } catch (e) {
    console.warn('本地存储写入失败', e);
  }
}

const getSettings = () => ({ ...DEFAULT_SETTINGS, ...read(K.settings, {}) });

/* ---------------- AI ---------------- */

async function chat(messages, { json = false, temperature = 0.3, maxTokens = 1200 } = {}) {
  const s = getSettings();
  if (!s.apiKey) throw new Error('还没有配置 API Key，请在「设置」里填入 DeepSeek Key。');
  const baseUrl = (s.baseUrl || 'https://api.deepseek.com').replace(/\/+$/, '');
  const body = {
    model: s.model || 'deepseek-chat',
    messages,
    stream: false,
    temperature,
    max_tokens: maxTokens,
  };
  const send = (withJson) =>
    fetch(`${baseUrl}/chat/completions`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${s.apiKey}` },
      body: JSON.stringify(withJson ? { ...body, response_format: { type: 'json_object' } } : body),
    });

  let res = await send(json);
  // 某些兼容接口不认 response_format，退回普通模式
  if (!res.ok && json && res.status === 400) res = await send(false);
  if (!res.ok) {
    const text = await res.text().catch(() => '');
    throw new Error(`AI 接口返回 ${res.status}：${text.slice(0, 200)}`);
  }
  const data = await res.json();
  return data.choices?.[0]?.message?.content || '';
}

/** 把非流式的 chat 包成"一次性 yield 全文"，好和桌面端共用同一套执行器 */
async function* chatOnce(messages, opts = {}) {
  yield await chat(messages, opts);
}

/** 释义缓存：同一个词回到同一句话再看，秒回，不再烧 token */
const lookupCache = createCache();

export async function localStreamText(url, body, onDelta) {
  if (url.includes('/plan')) {
    const words = read(K.words, []);
    const books = localBooks();
    const book = books.find((b) => b.id === body?.bookId) || books[0] || {
      title: 'Capital',
      pages: 0,
      lastPage: 1,
    };
    const totalPages = Number(body?.totalPages) || book.pages || 0;
    const currentPage = Number(body?.currentPage) || book.lastPage || 1;
    const stats = {
      bookTitle: book.title,
      totalPages,
      currentPage,
      percent: totalPages ? Math.round((currentPage / totalPages) * 100) : 0,
      totalWords: words.length,
      mastered: words.filter((w) => w.mastered).length,
      dueToday: words.filter((w) => !w.mastered && new Date(w.due).getTime() <= now()).length,
      weekAdded: words.filter((w) => now() - new Date(w.createdAt).getTime() <= 7 * DAY).length,
      dailyMinutes: body?.dailyMinutes || getSettings().dailyMinutes || 30,
      goal: body?.goal || '',
      note: body?.note || '',
    };
    const text = await chat(planMessages(stats), { temperature: 0.6, maxTokens: 2000 });
    onDelta(text, text);
    return text;
  }

  if (url.includes('/organize')) {
    let words = read(K.words, []);
    if (body?.bookId) words = words.filter((w) => !w.bookId || w.bookId === body.bookId);
    if (!words.length) throw new Error('单词本还是空的，先读几页收几个词吧。');
    const text = await chat(organizeMessages(words), { temperature: 0.6, maxTokens: 2200 });
    onDelta(text, text);
    return text;
  }

  throw new Error('未知的 AI 请求');
}

/* ---------------- 书目与进度 ---------------- */

function localBooks() {
  const progress = read(K.books, {});
  const imported = read(K.imported, []).map((b) => ({
    ...b,
    source: 'import', // 正文在 IndexedDB 里，读取方式和内置书不同
    imported: true,
    size: b.size || 0,
    lastPage: progress[b.id]?.lastPage || 1,
    updatedAt: progress[b.id]?.updatedAt || b.createdAt || null,
  }));
  const builtin = BUILTIN_BOOKS.map((b) => ({
    ...b,
    lastPage: progress[b.id]?.lastPage || 1,
    updatedAt: progress[b.id]?.updatedAt || null,
  }));
  return [...imported, ...builtin];
}

export const localApi = {
  async state() {
    const settings = getSettings();
    const words = read(K.words, []);
    const t = now();
    return {
      settings: { ...settings, apiKey: '', hasKey: Boolean(settings.apiKey) },
      books: localBooks(),
      words,
      highlights: read(K.highlights, []),
      plans: read(K.plans, []),
      stats: {
        totalWords: words.length,
        mastered: words.filter((w) => w.mastered).length,
        dueToday: words.filter((w) => !w.mastered && new Date(w.due).getTime() <= t).length,
        weekAdded: words.filter((w) => t - new Date(w.createdAt).getTime() <= 7 * DAY).length,
      },
    };
  },

  async saveSettings(body) {
    const current = getSettings();
    const next = { ...current };
    for (const key of Object.keys(DEFAULT_SETTINGS)) {
      if (body[key] !== undefined) next[key] = body[key];
    }
    if (next.apiKey) next.apiKey = String(next.apiKey).trim();
    write(K.settings, next);
    return { ok: true, settings: { ...next, apiKey: '', hasKey: Boolean(next.apiKey) } };
  },

  async testAI() {
    const reply = await chat(
      [
        { role: 'system', content: '你是一个测试助手。' },
        { role: 'user', content: '只回复两个字：正常' },
      ],
      { temperature: 0, maxTokens: 16 },
    );
    return { ok: true, reply: reply.trim() };
  },

  /**
   * 手机上没有 Node 代理，直接把模型当流用 —— 但 CapacitorHttp 会接管 fetch，
   * 拿不到可读的 ReadableStream，所以这里退成"一次性拿到全文"再交给同一个执行器：
   * 两路并发和缓存照旧生效，只是少了逐字效果。
   */
  async lookup({ term, context, bookTitle, onCore, onExtra }) {
    const { core, extra } = await runLookup({
      stream: chatOnce,
      cache: lookupCache,
      term,
      context,
      bookTitle,
      onCore,
      onExtra,
    });
    return { core, extra, result: { ...core, ...extra } };
  },

  async addWord(payload) {
    const words = read(K.words, []);
    const term = String(payload.term || '').trim();
    if (!term) throw new Error('term 不能为空');
    const exist = words.find((w) => w.term.toLowerCase() === term.toLowerCase());
    if (exist) {
      exist.seen = (exist.seen || 1) + 1;
      exist.lastSeen = new Date().toISOString();
      write(K.words, words);
      return { ok: true, duplicate: true, word: exist };
    }
    const word = {
      id: uid(),
      term,
      phonetic: payload.phonetic || '',
      pos: payload.pos || '',
      meaning: payload.meaning || '',
      literal: payload.literal || '',
      example: payload.example || '',
      exampleZh: payload.exampleZh || '',
      collocations: payload.collocations || '',
      context: payload.context || '',
      bookId: payload.bookId || '',
      bookTitle: payload.bookTitle || '',
      page: payload.page || 1,
      createdAt: new Date().toISOString(),
      lastSeen: new Date().toISOString(),
      seen: 1,
      interval: 0,
      ease: 2.5,
      reviews: 0,
      due: new Date().toISOString(),
      mastered: false,
    };
    words.unshift(word);
    write(K.words, words);
    return { ok: true, word };
  },

  async updateWord(id, patch) {
    const words = read(K.words, []);
    const word = words.find((w) => w.id === id);
    if (!word) throw new Error('词条不存在');
    const allowed = [
      'term',
      'phonetic',
      'pos',
      'meaning',
      'literal',
      'example',
      'exampleZh',
      'collocations',
      'context',
      'mastered',
    ];
    for (const key of allowed) if (patch[key] !== undefined) word[key] = patch[key];
    write(K.words, words);
    return { ok: true, word };
  },

  async deleteWord(id) {
    write(
      K.words,
      read(K.words, []).filter((w) => w.id !== id),
    );
    write(
      K.highlights,
      read(K.highlights, []).filter((h) => h.wordId !== id),
    );
    return { ok: true };
  },

  async review(id, grade) {
    const words = read(K.words, []);
    const w = words.find((x) => x.id === id);
    if (!w) throw new Error('词条不存在');
    const g = Number(grade) || 3;
    let ease = w.ease || 2.5;
    let interval = w.interval || 0;
    if (g <= 1) {
      ease = Math.max(1.3, ease - 0.25);
      interval = 1;
    } else if (g === 3) {
      interval = interval < 1 ? 1 : Math.round(interval * 1.6);
    } else {
      ease = Math.min(3.0, ease + 0.1);
      interval = interval < 1 ? 2 : Math.round(interval * ease);
    }
    w.ease = Number(ease.toFixed(2));
    w.interval = Math.min(180, interval);
    w.reviews = (w.reviews || 0) + 1;
    w.lastReviewed = new Date().toISOString();
    w.due = new Date(now() + w.interval * DAY).toISOString();
    w.mastered = w.interval >= 21;
    write(K.words, words);
    return { ok: true, word: w };
  },

  async progress(body) {
    const map = read(K.books, {});
    map[body.bookId] = {
      ...(map[body.bookId] || {}),
      ...(body.page ? { lastPage: Number(body.page) } : {}),
      ...(body.pages ? { pages: Number(body.pages) } : {}),
      updatedAt: new Date().toISOString(),
    };
    write(K.books, map);
    return { ok: true };
  },

  /** 正文进 IndexedDB，元数据进 localStorage：几十兆的书塞不进 localStorage */
  async importBook({ name, pages, bytes }) {
    const stem = String(name || '').replace(/\.pdf$/i, '').trim().slice(0, 80) || 'book';
    const used = new Set(localBooks().map((b) => b.id));
    let id = stem;
    let i = 2;
    while (used.has(id)) id = `${stem} (${i++})`;
    await putBookBytes(id, bytes);
    const list = read(K.imported, []);
    const book = {
      id,
      file: `${id}.pdf`,
      // 重名会加序号，书名用 id 才不会出现两条同名书目
      title: id,
      pages: Number(pages) || 0,
      size: bytes.length || 0,
      createdAt: new Date().toISOString(),
    };
    list.unshift(book);
    write(K.imported, list);
    return { ok: true, book: { ...book, source: 'import', imported: true, lastPage: 1 } };
  },

  async deleteBook(id) {
    const list = read(K.imported, []);
    if (!list.some((b) => b.id === id)) throw new Error('内置书不在可删除范围内');
    await deleteBookBytes(id);
    write(
      K.imported,
      list.filter((b) => b.id !== id),
    );
    const progress = read(K.books, {});
    delete progress[id];
    write(K.books, progress);
    return { ok: true };
  },

  async addHighlight(body) {
    const list = read(K.highlights, []);
    const highlight = {
      id: uid(),
      bookId: body.bookId,
      page: Number(body.page) || 1,
      rects: body.rects || [],
      text: body.text || '',
      wordId: body.wordId || null,
      color: body.color || 'amber',
      createdAt: new Date().toISOString(),
    };
    list.push(highlight);
    write(K.highlights, list);
    return { ok: true, highlight };
  },

  async deleteHighlight(id) {
    write(
      K.highlights,
      read(K.highlights, []).filter((h) => h.id !== id),
    );
    return { ok: true };
  },

  async savePlan(body) {
    const plans = read(K.plans, []);
    const plan = {
      id: uid(),
      title: body.title || `学习计划 ${new Date().toISOString().slice(0, 10)}`,
      markdown: body.markdown || '',
      tasks: body.tasks || [],
      createdAt: new Date().toISOString(),
    };
    plans.unshift(plan);
    write(K.plans, plans);
    return { ok: true, plan };
  },

  async updatePlan(id, patch) {
    const plans = read(K.plans, []);
    const plan = plans.find((p) => p.id === id);
    if (!plan) throw new Error('计划不存在');
    if (patch.tasks) plan.tasks = patch.tasks;
    if (patch.title) plan.title = patch.title;
    write(K.plans, plans);
    return { ok: true, plan };
  },

  async deletePlan(id) {
    write(
      K.plans,
      read(K.plans, []).filter((p) => p.id !== id),
    );
    return { ok: true };
  },
};
