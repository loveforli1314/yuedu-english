import { localApi, localStreamText } from './nativeApi.js';

const H = { 'Content-Type': 'application/json' };

/** 安卓（Capacitor）里没有 Node 后端，走本机存储 + 直连模型 */
export const isNative = Boolean(
  typeof window !== 'undefined' && window.Capacitor?.isNativePlatform?.(),
);

async function unwrap(res) {
  const data = await res.json().catch(() => ({}));
  if (!res.ok || data.ok === false) {
    throw new Error(data.message || data.error || `请求失败（${res.status}）`);
  }
  return data;
}

const post = (url, body) =>
  fetch(url, { method: 'POST', headers: H, body: JSON.stringify(body || {}) }).then(unwrap);
const patch = (url, body) =>
  fetch(url, { method: 'PATCH', headers: H, body: JSON.stringify(body || {}) }).then(unwrap);
const del = (url) => fetch(url, { method: 'DELETE' }).then(unwrap);

/** 逐条读 SSE 里的 JSON 事件 */
async function readSSE(res, onEvent) {
  const reader = res.body.getReader();
  const decoder = new TextDecoder();
  let buffer = '';
  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    buffer += decoder.decode(value, { stream: true });
    let idx;
    while ((idx = buffer.indexOf('\n\n')) >= 0) {
      const raw = buffer.slice(0, idx);
      buffer = buffer.slice(idx + 2);
      const line = raw.split('\n').find((l) => l.startsWith('data:'));
      if (!line) continue;
      const payload = line.slice(5).trim();
      if (!payload) continue;
      try {
        onEvent(JSON.parse(payload));
      } catch {
        /* 半截事件，丢掉等下一个 */
      }
    }
  }
}

const httpApi = {
  state: () => fetch('/api/state').then(unwrap),
  saveSettings: (body) => post('/api/settings', body),
  testAI: () => post('/api/ai/test'),
  /**
   * 划词解析：服务端会先推 core（释义/音标），再推 extra（例句/搭配）。
   * 每收到一次就回调一次，界面因此能边解析边出字。
   */
  lookup: async ({ term, context, bookTitle, onCore, onExtra }) => {
    const res = await fetch('/api/ai/lookup', {
      method: 'POST',
      headers: H,
      body: JSON.stringify({ term, context, bookTitle }),
    });
    if (!res.ok || !res.body) {
      const data = await res.json().catch(() => ({}));
      throw new Error(data.message || data.error || `请求失败（${res.status}）`);
    }
    let core = {};
    let extra = {};
    let failure = null;
    await readSSE(res, (ev) => {
      if (ev.type === 'core') {
        core = { ...core, ...ev.fields };
        onCore?.(core);
      } else if (ev.type === 'extra') {
        extra = { ...extra, ...ev.fields };
        onExtra?.(extra);
      } else if (ev.type === 'error') {
        failure = new Error(ev.message || 'AI 解析失败');
      }
    });
    if (failure) throw failure;
    return { core, extra, result: { ...core, ...extra } };
  },
  addWord: (body) => post('/api/words', body),
  updateWord: (id, body) => patch(`/api/words/${id}`, body),
  deleteWord: (id) => del(`/api/words/${id}`),
  review: (id, grade) => post(`/api/words/${id}/review`, { grade }),
  progress: (body) => post('/api/progress', body),
  addHighlight: (body) => post('/api/highlights', body),
  deleteHighlight: (id) => del(`/api/highlights/${id}`),
  savePlan: (body) => post('/api/plans', body),
  updatePlan: (id, body) => patch(`/api/plans/${id}`, body),
  deletePlan: (id) => del(`/api/plans/${id}`),
  /** 中文书名放 header 里必须先转义，否则 fetch 会拒绝非 ASCII 头 */
  importBook: ({ name, pages, bytes }) =>
    fetch('/api/books/import', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/pdf',
        'X-File-Name': encodeURIComponent(name || 'book.pdf'),
        'X-Book-Pages': String(pages || 0),
      },
      body: bytes,
    }).then(unwrap),
  deleteBook: (id) => del(`/api/books/${encodeURIComponent(id)}`),
};

/** 桌面版与安卓版共用的门面 */
export const api = isNative ? localApi : httpApi;

/** 读取 SSE 流，逐段回调；安卓端没有流式，一次性回调全文 */
export async function streamText(url, body, onDelta) {
  if (isNative) return localStreamText(url, body, onDelta);
  const res = await fetch(url, { method: 'POST', headers: H, body: JSON.stringify(body || {}) });
  if (!res.ok || !res.body) {
    const text = await res.text().catch(() => '');
    throw new Error(text.slice(0, 200) || `请求失败（${res.status}）`);
  }
  const reader = res.body.getReader();
  const decoder = new TextDecoder();
  let buffer = '';
  let full = '';
  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    buffer += decoder.decode(value, { stream: true });
    let idx;
    while ((idx = buffer.indexOf('\n\n')) >= 0) {
      const raw = buffer.slice(0, idx);
      buffer = buffer.slice(idx + 2);
      const line = raw.split('\n').find((l) => l.startsWith('data:'));
      if (!line) continue;
      const payload = line.slice(5).trim();
      if (!payload || payload === '[DONE]') continue;
      try {
        const json = JSON.parse(payload);
        if (json.error) throw new Error(json.error);
        if (json.delta) {
          full += json.delta;
          onDelta(json.delta, full);
        }
      } catch (err) {
        if (err.message && !err.message.startsWith('Unexpected')) throw err;
      }
    }
  }
  return full;
}

/** 朗读英文 */
export function speak(text) {
  if (!window.speechSynthesis || !text) return;
  window.speechSynthesis.cancel();
  const u = new SpeechSynthesisUtterance(text);
  u.lang = 'en-US';
  u.rate = 0.92;
  const voice = window.speechSynthesis
    .getVoices()
    .find((v) => /en-(US|GB)/i.test(v.lang) && /natural|google|aria|zira|samantha|daniel/i.test(v.name));
  if (voice) u.voice = voice;
  window.speechSynthesis.speak(u);
}

export const fmtDate = (iso) => {
  if (!iso) return '';
  const d = new Date(iso);
  return `${d.getMonth() + 1}月${d.getDate()}日`;
};

export const fmtRelative = (iso) => {
  if (!iso) return '';
  const diff = Date.now() - new Date(iso).getTime();
  const day = 86400000;
  if (diff < 3600000) return '刚刚';
  if (diff < day) return `${Math.floor(diff / 3600000)} 小时前`;
  if (diff < 2 * day) return '昨天';
  if (diff < 30 * day) return `${Math.floor(diff / day)} 天前`;
  return fmtDate(iso);
};
