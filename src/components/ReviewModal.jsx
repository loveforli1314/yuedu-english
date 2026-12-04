import { useMemo, useState } from 'react';
import { speak } from '../lib/api.js';

const LABELS = [
  { grade: 1, cls: 'grade-0', text: '忘了', hint: '1 天' },
  { grade: 3, cls: 'grade-1', text: '模糊', hint: '×1.6' },
  { grade: 5, cls: 'grade-2', text: '认识', hint: '×间隔' },
];

export default function ReviewModal({ queue, onGrade, onClose }) {
  const [idx, setIdx] = useState(0);
  const [shown, setShown] = useState(false);
  const [done, setDone] = useState(0);

  const list = useMemo(() => queue.slice(0, 25), [queue]);
  const word = list[idx];

  const grade = async (g) => {
    if (!word) return;
    await onGrade(word.id, g);
    setDone((d) => d + 1);
    if (idx + 1 >= list.length) {
      setIdx(idx + 1);
    } else {
      setIdx(idx + 1);
      setShown(false);
    }
  };

  const finished = idx >= list.length;

  return (
    <div className="review-mask" onClick={onClose}>
      <div className="flashcard" onClick={(e) => e.stopPropagation()}>
        {!list.length && (
          <div className="empty" style={{ height: 180 }}>
            <div className="big">✓</div>
            <div>没有待复习的词，今天可以放心读新内容。</div>
            <button className="btn" onClick={onClose} style={{ marginTop: 8 }}>
              关闭
            </button>
          </div>
        )}

        {!!list.length && !finished && (
          <>
            <div className="hint" style={{ marginBottom: 10 }}>
              {idx + 1} / {list.length}
            </div>
            <div className={`fc-term ${word.term.length > 22 ? 'long' : ''}`}>{word.term}</div>
            <div className="fc-phon">
              {shown ? [word.phonetic, word.pos].filter(Boolean).join(' · ') || '—' : '先在心里想一遍意思'}
              <button
                className="icon-btn"
                style={{ width: 24, height: 24, verticalAlign: 'middle', marginLeft: 4 }}
                onClick={() => speak(word.term)}
              >
                🔊
              </button>
            </div>

            <div className="fc-body">
              {shown ? (
                <>
                  <div className="ans">{word.meaning}</div>
                  {word.example && (
                    <div className="ctx" style={{ borderTop: 0, paddingTop: 8 }}>
                      {word.example}
                    </div>
                  )}
                  {word.context && (
                    <div className="ctx">{word.context}</div>
                  )}
                </>
              ) : (
                <div className="empty" style={{ height: 110, color: 'var(--ink-3)' }}>
                  想好了就点「显示答案」
                </div>
              )}
            </div>

            {shown ? (
              <div className="grade-row">
                {LABELS.map((l) => (
                  <button key={l.grade} className={`btn ${l.cls}`} onClick={() => grade(l.grade)}>
                    {l.text}
                  </button>
                ))}
              </div>
            ) : (
              <div className="grade-row">
                <button className="btn primary" style={{ flex: 1, justifyContent: 'center', padding: 10 }} onClick={() => setShown(true)}>
                  显示答案
                </button>
              </div>
            )}
          </>
        )}

        {finished && !!list.length && (
          <div className="empty" style={{ height: 200 }}>
            <div className="big">✓</div>
            <div>
              这一轮复习了 {done} 个词
            </div>
            <button className="btn primary" onClick={onClose} style={{ marginTop: 10 }}>
              完成
            </button>
          </div>
        )}
      </div>
    </div>
  );
}
