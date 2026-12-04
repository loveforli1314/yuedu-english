/**
 * 划词解析的执行器：桌面端（Node 代理）和安卓端（直连模型）共用这一份。
 *
 * 三件事：
 *  1. 把一次解析拆成 core（释义音标）和 extra（例句搭配）两路**并发**跑；
 *  2. 上游是流式的，这里边收边把 JSON 里已经写完的字段抠出来，回调给界面，
 *     所以用户不用等整段生成完 —— 释义通常一秒内就在屏幕上了；
 *  3. 同一个 key 的重复查询走缓存，正在跑的同一 key 直接搭车，不重复烧 token。
 *
 * 调用方只需要给一个 stream 工厂：
 *    async function* stream(messages, { json, temperature, maxTokens }) -> 文本增量
 * 不支持流式的环境（如被 CapacitorHttp 接管的 fetch）就 yield 一次全文，逻辑不用改。
 */
import { lookupCoreMessages, lookupExtraMessages, safeJson } from './prompts.js';

export const CORE_KEYS = ['kind', 'term', 'phonetic', 'pos', 'meaning'];
export const EXTRA_KEYS = ['literal', 'example', 'example_zh', 'collocations'];

const unquote = (raw) => {
  try {
    return JSON.parse(`"${raw}"`);
  } catch {
    return raw;
  }
};

/**
 * 从**可能还是半截**的 JSON 文本里抠出已知字符串字段。
 * 值还没写完（流式刚到一半）时也返回已到的部分，前端按打字机显示。
 */
export function extractFields(text, keys = CORE_KEYS) {
  const out = {};
  if (!text) return out;
  for (const k of keys) {
    const closed = text.match(new RegExp(`"${k}"\\s*:\\s*"((?:[^"\\\\]|\\\\.)*)"`));
    if (closed) {
      out[k] = unquote(closed[1]);
      continue;
    }
    const open = text.match(new RegExp(`"${k}"\\s*:\\s*"((?:[^"\\\\]|\\\\.)*)$`));
    if (open) out[k] = unquote(open[1]);
  }
  return out;
}

const pick = (obj, keys) => {
  const out = {};
  if (!obj || typeof obj !== 'object') return out;
  for (const k of keys) if (obj[k] !== undefined && obj[k] !== null) out[k] = String(obj[k]);
  return out;
};

export function cacheKey(term, context) {
  const t = String(term || '')
    .trim()
    .toLowerCase()
    .replace(/\s+/g, ' ');
  // 上下文只取前 160 字符：足够区分不同句子的用法，又不至于让同一个词
  // 因为段落里一个标点不同就无法复用
  const c = String(context || '')
    .trim()
    .replace(/\s+/g, ' ')
    .slice(0, 160);
  return `${t}\u0000${c}`;
}

/** 简单的 LRU：Map 的插入顺序天然就是最近使用顺序 */
export function createCache(limit = 400) {
  const map = new Map();
  return {
    get(k) {
      if (!map.has(k)) return null;
      const v = map.get(k);
      map.delete(k);
      map.set(k, v);
      return v;
    },
    set(k, v) {
      map.set(k, v);
      if (map.size > limit) map.delete(map.keys().next().value);
    },
    get size() {
      return map.size;
    },
    clear() {
      map.clear();
    },
  };
}

const inflight = new Map();

/** 跑一路流：边收边抠字段，有变化就回调 */
async function pump(stream, messages, keys, opts, emit) {
  let buf = '';
  let last = '';
  for await (const chunk of stream(messages, opts)) {
    buf += chunk;
    const fields = extractFields(buf, keys);
    if (!Object.keys(fields).length) continue;
    const sig = JSON.stringify(fields);
    if (sig === last) continue;
    last = sig;
    emit(fields);
  }
  // 流结束再严格解析一次：被转义字符卡住的字段在这里补齐/纠正
  const parsed = safeJson(buf);
  const final = pick(parsed, keys);
  if (Object.keys(final).length) {
    const sig = JSON.stringify(final);
    if (sig !== last) emit(final);
    return final;
  }
  return extractFields(buf, keys);
}

const broadcast = (entry, kind, fields) => {
  entry[kind] = fields;
  for (const sub of entry.subs) {
    try {
      (kind === 'core' ? sub.onCore : sub.onExtra)?.(fields);
    } catch {
      /* 回调自己炸了不该影响别人 */
    }
  }
};

/**
 * @param {object} opts
 * @param {(messages:any[], o:any)=>AsyncGenerator<string>} opts.stream
 * @param {ReturnType<typeof createCache>} [opts.cache]
 * @param {(fields:object)=>void} [opts.onCore]  释义/音标/词性，先到
 * @param {(fields:object)=>void} [opts.onExtra] 字面义/例句/搭配，后到
 */
export async function runLookup({ stream, cache, term, context, bookTitle, onCore, onExtra }) {
  const key = cacheKey(term, context);
  const hit = cache?.get(key);
  if (hit) {
    if (hit.core) onCore?.(hit.core);
    if (hit.extra) onExtra?.(hit.extra);
    return { ...hit, cached: true };
  }

  const sub = { onCore, onExtra };
  const running = inflight.get(key);
  if (running) {
    // 同一个词正在解析：搭个车，把已经跑出来的结果先补给它
    running.subs.add(sub);
    if (running.core) onCore?.(running.core);
    if (running.extra) onExtra?.(running.extra);
    return running.promise;
  }

  const entry = { subs: new Set([sub]), core: null, extra: null, promise: null };
  inflight.set(key, entry);
  const args = { term, context, bookTitle };

  entry.promise = (async () => {
    const coreTask = pump(stream, lookupCoreMessages(args), CORE_KEYS, {
      json: true,
      temperature: 0.1,
      maxTokens: 200,
    }, (f) => broadcast(entry, 'core', f));

    const extraTask = pump(stream, lookupExtraMessages(args), EXTRA_KEYS, {
      json: true,
      temperature: 0.3,
      maxTokens: 560,
    }, (f) => broadcast(entry, 'extra', f)).catch(() => null);

    try {
      const core = await coreTask;
      if (!entry.core) broadcast(entry, 'core', core);
      await extraTask;
      const result = { core: entry.core || {}, extra: entry.extra || {} };
      if (result.core.meaning || result.core.term || result.extra.example) {
        cache?.set(key, result);
      }
      return result;
    } finally {
      inflight.delete(key);
    }
  })();

  return entry.promise;
}

/** 把两路结果合成界面要的形状 */
export const mergeLookup = ({ core, extra }) => ({ ...(core || {}), ...(extra || {}) });
