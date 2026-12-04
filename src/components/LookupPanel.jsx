import { useState } from 'react';
import { speak } from '../lib/api.js';

function Highlighted({ text, needle }) {
  if (!text) return null;
  if (!needle) return <>{text}</>;
  const i = text.toLowerCase().indexOf(needle.toLowerCase().slice(0, 40));
  if (i < 0) return <>{text}</>;
  return (
    <>
      {text.slice(0, i)}
      <mark>{text.slice(i, i + needle.length)}</mark>
      {text.slice(i + needle.length)}
    </>
  );
}

export default function LookupPanel({
  state,
  result,
  message,
  selection,
  page,
  bookTitle,
  existing,
  onClose,
  onRetry,
  onAdd,
}) {
  const [adding, setAdding] = useState(false);
  const [added, setAdded] = useState(false);

  // partial = 已经有字段到了、后面的还在路上，先把已有的显示出来
  const ready = state === 'done' || state === 'partial';
  const kind = result?.kind;
  const isSentence = kind === 'sentence' || (kind !== 'word' && !result?.term);
  const title = result?.term || selection?.text || '';
  const inBook = existing || added;
  // 释义一到就允许收藏，不用等例句和搭配 —— 缺的字段单词本里能再补
  const canAdd = Boolean(result) && (state === 'done' || (state === 'partial' && result.meaning));

  const add = async () => {
    if (!result) return;
    setAdding(true);
    try {
      await onAdd({
        term: isSentence ? (result.term || selection.text.slice(0, 80)) : result.term,
        phonetic: result.phonetic || '',
        pos: result.pos || '',
        meaning: result.meaning || '',
        literal: result.literal || '',
        example: result.example || '',
        exampleZh: result.example_zh || '',
        collocations: result.collocations || '',
        context: selection?.context || '',
      });
      setAdded(true);
    } finally {
      setAdding(false);
    }
  };

  return (
    <aside className="drawer">
      <div className="drawer-head">
        <div style={{ flex: 1, minWidth: 0 }}>
          {state === 'loading' && <div className="word-title" style={{ color: 'var(--ink-3)' }}>解析中…</div>}
          {state !== 'loading' && (
            <>
              <div className="word-title" style={{ wordBreak: 'break-word' }}>
                {ready ? (isSentence ? '整句翻译' : title || '解析') : (selection?.text || '解析').slice(0, 60)}
              </div>
              {ready && !isSentence && (
                <div className="word-phon">
                  <button
                    className="icon-btn"
                    style={{ width: 24, height: 24, marginRight: 2, verticalAlign: 'middle' }}
                    onClick={() => speak(title)}
                    title="朗读"
                  >
                    🔊
                  </button>
                  {result?.phonetic || '—'}
                  {result?.pos && (
                    <span className="tag" style={{ marginLeft: 8 }}>
                      {result.pos}
                    </span>
                  )}
                  {state === 'partial' && <span className="spin dark" style={{ marginLeft: 8 }} />}
                </div>
              )}
            </>
          )}
        </div>
        <button className="icon-btn" onClick={onClose} title="关闭">
          ✕
        </button>
      </div>

      <div className="drawer-body">
        {state === 'loading' && (
          <div>
            <div className="skeleton" style={{ width: '82%' }} />
            <div className="skeleton" style={{ width: '64%' }} />
            <div className="skeleton" style={{ width: '90%' }} />
            <div className="skeleton" style={{ width: '45%' }} />
            <div style={{ height: 14 }} />
            <div className="skeleton" style={{ width: '76%' }} />
            <div className="skeleton" style={{ width: '58%' }} />
            <p className="hint" style={{ marginTop: 18 }}>
              正在让 AI 结合上下文解析…
            </p>
          </div>
        )}

        {state === 'error' && (
          <div className="empty" style={{ height: 'auto', padding: '30px 0' }}>
            <div className="big">⚠︎</div>
            <div style={{ color: 'var(--rose)' }}>{message}</div>
            <button className="btn small" onClick={onRetry} style={{ marginTop: 8 }}>
              重试
            </button>
          </div>
        )}

        {state === 'partial' && !result?.meaning && (
          <div>
            <div className="skeleton" style={{ width: '72%' }} />
            <div className="skeleton" style={{ width: '46%' }} />
            <p className="hint" style={{ marginTop: 12 }}>
              释义马上出来…
            </p>
          </div>
        )}

        {ready && result && (result.meaning || state === 'done') && (
          <>
            <div className="field">
              <div className="field-label">{isSentence ? '整句翻译' : '在当前语境中'}</div>
              <div className="field-value" style={{ fontSize: 16 }}>
                {result.meaning || '—'}
              </div>
            </div>

            {result.literal && (
              <div className="field">
                <div className="field-label">{isSentence ? '句子结构' : '字面义'}</div>
                <div className="field-value" style={{ color: 'var(--ink-2)' }}>
                  {result.literal}
                </div>
              </div>
            )}

            {result.example && (
              <div className="field">
                <div className="field-label">例句</div>
                <div className="field-value serif">{result.example}</div>
                {result.example_zh && (
                  <div className="field-value" style={{ color: 'var(--ink-3)', fontSize: 13, marginTop: 4 }}>
                    {result.example_zh}
                  </div>
                )}
              </div>
            )}

            {result.collocations && (
              <div className="field">
                <div className="field-label">搭配 / 辨析</div>
                <div className="field-value" style={{ fontSize: 13.5, color: 'var(--ink-2)' }}>
                  {result.collocations}
                </div>
              </div>
            )}

            {selection?.context && (
              <div className="field">
                <div className="field-label">原文上下文 · 第 {page} 页</div>
                <div className="quote">
                  <Highlighted text={selection.context} needle={selection.text} />
                </div>
              </div>
            )}

            <p className="hint" style={{ marginTop: 16 }}>
              {bookTitle} · 结果由 AI 生成，专有术语请以权威译法为准。
            </p>
          </>
        )}
      </div>

      <div className="drawer-foot">
        {canAdd && (
          <>
            <button className="btn primary" style={{ flex: 1 }} onClick={add} disabled={inBook || adding}>
              {adding ? <span className="spin" /> : null}
              {inBook ? '已在单词本' : '加入单词本'}
            </button>
            {state === 'done' && (
              <button className="btn ghost" onClick={onRetry} title="重新解析">
                ↻
              </button>
            )}
          </>
        )}
        {!canAdd && (
          <button className="btn" style={{ flex: 1, justifyContent: 'center' }} onClick={onClose}>
            关闭
          </button>
        )}
      </div>
    </aside>
  );
}
