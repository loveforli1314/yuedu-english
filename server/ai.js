import { getSettings } from './store.js';
import { createCache, runLookup } from '../shared/lookup.js';

export { planMessages, organizeMessages } from '../shared/prompts.js';

function conf() {
  const s = getSettings();
  if (!s.apiKey) {
    const err = new Error('还没有配置 API Key，请点右上角「配置 AI」填入 DeepSeek Key。');
    err.code = 'NO_KEY';
    throw err;
  }
  return {
    key: s.apiKey,
    baseUrl: s.baseUrl.replace(/\/+$/, ''),
    model: s.model || 'deepseek-chat',
  };
}

async function request(body) {
  const { key, baseUrl, model } = conf();
  const res = await fetch(`${baseUrl}/chat/completions`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${key}`,
    },
    body: JSON.stringify({ model, ...body }),
  });
  if (!res.ok) {
    const text = await res.text().catch(() => '');
    const err = new Error(`AI 接口返回 ${res.status}：${text.slice(0, 300)}`);
    err.code = res.status === 401 ? 'BAD_KEY' : 'UPSTREAM';
    throw err;
  }
  return res;
}

/** 非流式，返回完整文本 */
export async function chat(messages, { json = false, temperature = 0.3, maxTokens = 1200 } = {}) {
  const res = await request({
    messages,
    stream: false,
    temperature,
    max_tokens: maxTokens,
    ...(json ? { response_format: { type: 'json_object' } } : {}),
  });
  const data = await res.json();
  return data.choices?.[0]?.message?.content || '';
}

/** 流式，异步产出文本增量 */
export async function* chatStream(messages, { temperature = 0.6, maxTokens = 2200, json = false } = {}) {
  const res = await request({
    messages,
    stream: true,
    temperature,
    max_tokens: maxTokens,
    ...(json ? { response_format: { type: 'json_object' } } : {}),
  });
  const reader = res.body.getReader();
  const decoder = new TextDecoder();
  let buffer = '';
  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    buffer += decoder.decode(value, { stream: true });
    let idx;
    while ((idx = buffer.indexOf('\n')) >= 0) {
      const line = buffer.slice(0, idx).trim();
      buffer = buffer.slice(idx + 1);
      if (!line.startsWith('data:')) continue;
      const payload = line.slice(5).trim();
      if (!payload || payload === '[DONE]') continue;
      try {
        const json = JSON.parse(payload);
        const delta = json.choices?.[0]?.delta?.content;
        if (delta) yield delta;
      } catch {
        /* 忽略不完整分片 */
      }
    }
  }
}

/** 释义缓存：同一个词回到同一句话再看，直接秒回，不烧 token */
const lookupCache = createCache();

export async function lookup({ term, context, bookTitle, onCore, onExtra }) {
  return runLookup({ stream: chatStream, cache: lookupCache, term, context, bookTitle, onCore, onExtra });
}
