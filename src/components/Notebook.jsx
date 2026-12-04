import { useMemo, useState } from 'react';
import ReviewModal from './ReviewModal.jsx';
import { speak, fmtRelative } from '../lib/api.js';

const FILTERS = [
  { id: 'all', label: '全部' },
  { id: 'due', label: '待复习' },
  { id: 'new', label: '新词' },
  { id: 'mastered', label: '已掌握' },
];

const shortBook = (t) => {
  const m = String(t).match(/Volume\s+([IVXLC]+)/i);
  return m ? `Vol. ${m[1].toUpperCase()}` : String(t).slice(0, 14);
};

export default function Notebook({ words, stats, onDelete, onUpdate, onReview, onJump, onGoOrganize }) {
  const [q, setQ] = useState('');
  const [filter, setFilter] = useState('all');
  const [sort, setSort] = useState('recent');
  const [reviewing, setReviewing] = useState(false);
  const [editing, setEditing] = useState(null);
  const [draft, setDraft] = useState('');

  const dueWords = useMemo(
    () => words.filter((w) => !w.mastered && new Date(w.due).getTime() <= Date.now()),
    [words],
  );

  const list = useMemo(() => {
    const now = Date.now();
    let arr = [...words];
    if (filter === 'due') arr = arr.filter((w) => !w.mastered && new Date(w.due).getTime() <= now);
    if (filter === 'new') arr = arr.filter((w) => !w.reviews);
    if (filter === 'mastered') arr = arr.filter((w) => w.mastered);
    const key = q.trim().toLowerCase();
    if (key) {
      arr = arr.filter(
        (w) =>
          w.term.toLowerCase().includes(key) ||
          (w.meaning || '').includes(key) ||
          (w.context || '').toLowerCase().includes(key),
      );
    }
    if (sort === 'recent') arr.sort((a, b) => new Date(b.createdAt) - new Date(a.createdAt));
    if (sort === 'alpha') arr.sort((a, b) => a.term.localeCompare(b.term));
    if (sort === 'seen') arr.sort((a, b) => (b.seen || 1) - (a.seen || 1));
    if (sort === 'due') arr.sort((a, b) => new Date(a.due) - new Date(b.due));
    return arr;
  }, [words, filter, q, sort]);

  return (
    <div className="page">
      <div className="page-inner">
        <h1 className="page-title">单词本</h1>
        <p className="page-desc">
          划词加入的词会自动排进复习队列。认识 → 间隔翻倍，模糊 → 小幅拉长，忘了 → 明天再来。
        </p>

        <div className="stat-row">
          <div className="stat">
            <div className="n">{stats.totalWords}</div>
            <div className="l">生词总数</div>
          </div>
          <div className="stat hi">
            <div className="n">{stats.dueToday}</div>
            <div className="l">今日待复习</div>
          </div>
          <div className="stat">
            <div className="n">{stats.mastered}</div>
            <div className="l">已掌握</div>
          </div>
          <div className="stat">
            <div className="n">{stats.weekAdded}</div>
            <div className="l">近 7 天新增</div>
          </div>
        </div>

        <div className="toolbar">
          <div className="search">
            <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2">
              <circle cx="11" cy="11" r="7" />
              <path d="M20 20l-3.5-3.5" strokeLinecap="round" />
            </svg>
            <input
              placeholder="搜索单词、释义或原文…"
              value={q}
              onChange={(e) => setQ(e.target.value)}
            />
          </div>
          <div className="chips">
            {FILTERS.map((f) => (
              <button
                key={f.id}
                className={`chip ${filter === f.id ? 'active' : ''}`}
                onClick={() => setFilter(f.id)}
              >
                {f.label}
                {f.id === 'due' && stats.dueToday ? ` ${stats.dueToday}` : ''}
              </button>
            ))}
          </div>
          <select className="book-select" value={sort} onChange={(e) => setSort(e.target.value)}>
            <option value="recent">按加入时间</option>
            <option value="due">按到期顺序</option>
            <option value="alpha">按字母</option>
            <option value="seen">按遇到次数</option>
          </select>
          <button className="btn primary" onClick={() => setReviewing(true)} disabled={!words.length}>
            开始复习
          </button>
          <button className="btn" onClick={onGoOrganize} disabled={!words.length}>
            ✦ AI 整理
          </button>
        </div>

        {!words.length && (
          <div className="card">
            <div className="empty" style={{ height: 260 }}>
              <div className="big">✦</div>
              <div>单词本还是空的。</div>
              <div>去「阅读」页拖动选中生词或句子，点「＋ 单词本」——选中的内容会直接入库并在原文标亮。</div>
            </div>
          </div>
        )}

        {!!words.length && (
          <div className="card word-list">
            {list.map((w) => {
              const isDue = !w.mastered && new Date(w.due).getTime() <= Date.now();
              return (
                <div className="word-row" key={w.id}>
                  <div className="term" title={w.term}>
                    <span className="term-text">{w.term}</span>
                    <small>{w.phonetic || w.pos || '—'}</small>
                  </div>
                  <div className="mean">
                    <div className="m">
                      {w.meaning || <span style={{ color: 'var(--ink-3)' }}>释义待补，点 ✎ 手动填写</span>}
                    </div>
                    {w.example && <div className="ex">{w.example}</div>}
                  </div>
                  <div className="meta">
                    <div>
                      {w.mastered ? (
                        <span className="tag green">已掌握</span>
                      ) : isDue ? (
                        <span className="tag amber">待复习</span>
                      ) : (
                        <span className="tag">{w.reviews ? '复习中' : '新词'}</span>
                      )}
                    </div>
                    <div style={{ marginTop: 3 }}>
                      {w.bookTitle ? `${shortBook(w.bookTitle)} · p.${w.page}` : '—'}
                    </div>
                    <div>{fmtRelative(w.createdAt)}</div>
                  </div>
                  <div className="word-actions">
                    <button className="icon-btn" title="朗读" onClick={() => speak(w.term)}>
                      🔊
                    </button>
                    {w.bookId && (
                      <button className="icon-btn" title="跳到原文" onClick={() => onJump(w)}>
                        ⌖
                      </button>
                    )}
                    <button
                      className="icon-btn"
                      title="编辑释义"
                      onClick={() => {
                        setEditing(w);
                        setDraft(w.meaning || '');
                      }}
                    >
                      ✎
                    </button>
                    <button
                      className="icon-btn"
                      title="删除"
                      onClick={() => {
                        if (confirm(`删除「${w.term}」？`)) onDelete(w.id);
                      }}
                    >
                      🗑
                    </button>
                  </div>
                </div>
              );
            })}
            {!list.length && (
              <div className="empty" style={{ height: 180 }}>
                <div>没有符合条件的词。</div>
              </div>
            )}
          </div>
        )}
      </div>

      {reviewing && (
        <ReviewModal
          queue={dueWords.length ? dueWords : words.filter((w) => !w.mastered)}
          onGrade={onReview}
          onClose={() => setReviewing(false)}
        />
      )}

      {editing && (
        <div className="modal-mask" onClick={() => setEditing(null)}>
          <div className="modal" onClick={(e) => e.stopPropagation()}>
            <h3>{editing.term}</h3>
            <div className="sub">{editing.phonetic || ''} {editing.pos || ''}</div>
            <div className="form-row">
              <label>我的释义</label>
              <textarea rows={3} value={draft} onChange={(e) => setDraft(e.target.value)} />
            </div>
            {editing.context && (
              <div className="quote" style={{ maxHeight: 120 }}>
                {editing.context}
              </div>
            )}
            <div className="modal-actions">
              <button
                className="btn"
                onClick={async () => {
                  await onUpdate(editing.id, { mastered: !editing.mastered });
                  setEditing(null);
                }}
              >
                {editing.mastered ? '标记为未掌握' : '标记为已掌握'}
              </button>
              <button className="btn" onClick={() => setEditing(null)}>
                取消
              </button>
              <button
                className="btn primary"
                onClick={async () => {
                  await onUpdate(editing.id, { meaning: draft });
                  setEditing(null);
                }}
              >
                保存
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
