import { useEffect, useMemo, useRef, useState } from 'react';
import { marked } from 'marked';
import { streamText, fmtRelative } from '../lib/api.js';

const TASK_RE = /^(\s*)- \[( |x|X)\] (.*)$/;

/** 统一换行，避免 CRLF 让行内正则失配 */
const norm = (s) => String(s || '').replace(/\r\n?/g, '\n');

function parseTasks(md) {
  return norm(md)
    .split('\n')
    .map((l) => l.match(TASK_RE))
    .filter(Boolean)
    .map((m) => ({ text: m[3].trim(), done: m[2].toLowerCase() === 'x' }));
}

function toggleTask(md, index, done) {
  let i = -1;
  return norm(md)
    .split('\n')
    .map((line) => {
      const m = line.match(TASK_RE);
      if (!m) return line;
      i += 1;
      return i === index ? `${m[1]}- [${done ? 'x' : ' '}] ${m[3]}` : line;
    })
    .join('\n');
}

/** 把已保存的勾选状态写回 Markdown，避免重开计划时丢失进度 */
function applyTasks(md, tasks) {
  if (!tasks?.length) return norm(md);
  let i = -1;
  return norm(md)
    .split('\n')
    .map((line) => {
      const m = line.match(TASK_RE);
      if (!m) return line;
      i += 1;
      const t = tasks[i];
      if (!t) return line;
      return `${m[1]}- [${t.done ? 'x' : ' '}] ${m[3]}`;
    })
    .join('\n');
}

marked.setOptions({ gfm: true, breaks: false });

export default function PlanView({
  book,
  words,
  plans,
  currentPage,
  totalPages,
  settings,
  onSavePlan,
  onUpdatePlan,
  onDeletePlan,
  onOpenSettings,
  onToast,
  initialMode,
  autoNonce,
}) {
  const [mode, setMode] = useState(initialMode || 'plan');
  const [output, setOutput] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [activePlan, setActivePlan] = useState(null);
  const [dailyMinutes, setDailyMinutes] = useState(settings.dailyMinutes || 30);
  const [goal, setGoal] = useState('');
  const [note, setNote] = useState('');
  const mdRef = useRef(null);
  const autoRan = useRef(0);

  const html = useMemo(() => {
    if (!output) return '';
    return marked.parse(output).replace(/<script[\s\S]*?<\/script>/gi, '');
  }, [output]);

  // marked 会给任务复选框加 disabled，而禁用元素不派发 click，去掉后才能勾选
  useEffect(() => {
    mdRef.current?.querySelectorAll('input[type="checkbox"]').forEach((el) => {
      el.removeAttribute('disabled');
    });
  }, [html]);

  const run = async (kind) => {
    if (!settings.hasKey) {
      setError('还没有填写 API Key，点右上角「配置 AI」填入 DeepSeek Key。');
      return;
    }
    setBusy(true);
    setError('');
    setOutput('');
    setActivePlan(null);
    setMode(kind);
    try {
      const full = await streamText(
        kind === 'plan' ? '/api/ai/plan' : '/api/ai/organize',
        kind === 'plan'
          ? {
              bookId: book?.id,
              currentPage,
              totalPages,
              dailyMinutes,
              goal,
              note,
            }
          : { bookId: book?.id },
        (_d, whole) => setOutput(norm(whole)),
      );
      if (kind === 'plan' && full.trim()) {
        const title = `${book?.title || 'Capital'} · ${new Date().toLocaleDateString('zh-CN')} 计划`;
        const saved = await onSavePlan({ title, markdown: full, tasks: parseTasks(full) });
        setActivePlan(saved?.plan || null);
        onToast?.('计划已保存');
      }
    } catch (e) {
      setError(e.message);
    } finally {
      setBusy(false);
    }
  };

  useEffect(() => {
    if (initialMode === 'organize' && autoNonce && autoNonce !== autoRan.current) {
      autoRan.current = autoNonce;
      run('organize');
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [autoNonce, initialMode]);

  const openPlan = (p) => {
    setActivePlan(p);
    setOutput(applyTasks(p.markdown, p.tasks));
    setMode('plan');
    setError('');
  };

  const onMarkdownClick = async (e) => {
    const box = e.target;
    if (!(box instanceof HTMLInputElement) || box.type !== 'checkbox') return;
    e.preventDefault();
    const boxes = [...(mdRef.current?.querySelectorAll('input[type=checkbox]') || [])];
    const index = boxes.indexOf(box);
    if (index < 0) return;
    // 不能依赖 box.checked：原生 toggle 已在事件处理前后被浏览器改写，以 Markdown 为准
    const currentTasks = parseTasks(output);
    const nextDone = !(currentTasks[index]?.done ?? box.checked);
    const nextMd = toggleTask(output, index, nextDone);
    setOutput(nextMd);
    const tasks = parseTasks(nextMd);
    if (activePlan) {
      await onUpdatePlan(activePlan.id, { tasks });
      setActivePlan({ ...activePlan, tasks });
    }
  };

  const copy = async () => {
    try {
      await navigator.clipboard.writeText(output);
      onToast?.('已复制 Markdown');
    } catch {
      onToast?.('复制失败', true);
    }
  };

  const exportMd = () => {
    if (!output) return;
    const blob = new Blob([output], { type: 'text/markdown;charset=utf-8' });
    const a = document.createElement('a');
    a.href = URL.createObjectURL(blob);
    a.download = `${mode === 'plan' ? '学习计划' : '单词整理'}-${new Date().toISOString().slice(0, 10)}.md`;
    a.click();
    URL.revokeObjectURL(a.href);
  };

  const doneCount = parseTasks(output).filter((t) => t.done).length;
  const totalTasks = parseTasks(output).length;

  return (
    <div className="page">
      <div className="page-inner">
        <h1 className="page-title">AI 学习规划</h1>
        <p className="page-desc">
          基于你的阅读进度、单词本和可用时间生成计划；也可以让 AI 把散落的生词整理成主题表。
        </p>

        {!settings.hasKey && (
          <div className="card card-pad" style={{ marginBottom: 16, borderColor: '#f0e0b6', background: 'var(--amber-soft)' }}>
            <div style={{ display: 'flex', alignItems: 'center', gap: 12 }}>
              <div style={{ flex: 1, fontSize: 13.5, color: '#7a5416' }}>
                还没有配置 AI。填入 DeepSeek 的 API Key 后，划词解析和计划生成都能用。
              </div>
              <button className="btn" onClick={onOpenSettings}>
                去设置
              </button>
            </div>
          </div>
        )}

        <div className="plan-grid">
          <div>
            <div className="card card-pad" style={{ marginBottom: 14 }}>
              <div className="form-row">
                <label>当前进度</label>
                <div style={{ fontSize: 13, color: 'var(--ink-2)' }}>
                  {book ? `${book.title}` : '未选择书目'} · 第 {currentPage} 页 / 共{' '}
                  {totalPages || '—'} 页
                </div>
              </div>
              <div className="form-row">
                <label>每天可用时间（分钟）</label>
                <select value={dailyMinutes} onChange={(e) => setDailyMinutes(Number(e.target.value))}>
                  {[15, 20, 30, 45, 60, 90, 120].map((m) => (
                    <option key={m} value={m}>
                      {m} 分钟
                    </option>
                  ))}
                </select>
              </div>
              <div className="form-row">
                <label>我的目标（可留空）</label>
                <textarea
                  rows={2}
                  placeholder="例：三个月读完第一卷，生词控制在每周 40 个"
                  value={goal}
                  onChange={(e) => setGoal(e.target.value)}
                />
              </div>
              <div className="form-row">
                <label>补充说明（可留空）</label>
                <textarea
                  rows={2}
                  placeholder="例：每天只有通勤路上能看，周末想多读一点"
                  value={note}
                  onChange={(e) => setNote(e.target.value)}
                />
              </div>
              <button
                className="btn primary"
                style={{ width: '100%', justifyContent: 'center', padding: 10 }}
                onClick={() => run('plan')}
                disabled={busy || !book}
              >
                {busy && mode === 'plan' ? <span className="spin" /> : '✦'} 生成学习计划
              </button>
              <button
                className="btn"
                style={{ width: '100%', justifyContent: 'center', marginTop: 8 }}
                onClick={() => run('organize')}
                disabled={busy || !words.length}
              >
                {busy && mode === 'organize' ? <span className="spin dark" /> : '▤'} 整理单词本（
                {words.length}）
              </button>
              <p className="hint" style={{ marginTop: 10 }}>
                生成结果会自动保存，可勾选今日清单里的任务。
              </p>
            </div>

            <div className="card card-pad">
              <div style={{ fontSize: 12, letterSpacing: 1.2, color: 'var(--ink-3)' }}>
                历史计划 {plans.length ? `· ${plans.length}` : ''}
              </div>
              <div className="plan-list">
                {!plans.length && <div className="hint" style={{ padding: '8px 0' }}>还没有保存过计划。</div>}
                {plans.map((p) => (
                  <div
                    key={p.id}
                    className={`plan-item ${activePlan?.id === p.id ? 'active' : ''}`}
                    onClick={() => openPlan(p)}
                  >
                    <span className="t">{p.title}</span>
                    <span style={{ color: 'var(--ink-3)', fontSize: 11.5 }}>{fmtRelative(p.createdAt)}</span>
                    <button
                      className="icon-btn"
                      style={{ width: 24, height: 24 }}
                      onClick={(e) => {
                        e.stopPropagation();
                        if (confirm('删除这份计划？')) onDeletePlan(p.id);
                      }}
                    >
                      ✕
                    </button>
                  </div>
                ))}
              </div>
            </div>
          </div>

          <div className="card" style={{ minHeight: 460 }}>
            <div
              style={{
                display: 'flex',
                alignItems: 'center',
                gap: 10,
                padding: '12px 18px',
                borderBottom: '1px solid var(--line-2)',
              }}
            >
              <div style={{ flex: 1, fontSize: 13, color: 'var(--ink-2)' }}>
                {mode === 'plan' ? '学习计划' : '单词整理'}
                {totalTasks ? ` · 任务 ${doneCount}/${totalTasks}` : ''}
                {busy && <span className="cursor-blink" />}
              </div>
              <button className="btn small ghost" onClick={copy} disabled={!output}>
                复制
              </button>
              <button className="btn small ghost" onClick={exportMd} disabled={!output}>
                导出 .md
              </button>
            </div>

            <div style={{ padding: '6px 22px 26px' }}>
              {error && (
                <div className="empty" style={{ height: 'auto', padding: '26px 0', color: 'var(--rose)' }}>
                  {error}
                </div>
              )}
              {!error && !output && !busy && (
                <div className="empty" style={{ height: 360 }}>
                  <div className="big">✦</div>
                  <div>
                    左侧填好时间与目标，点「生成学习计划」。
                    <br />
                    AI 会按你的进度排一张 7 天日程表，并列出今日可勾选的清单。
                  </div>
                </div>
              )}
              {!error && !output && busy && (
                <div style={{ paddingTop: 20 }}>
                  <div className="skeleton" style={{ width: '40%', height: 18 }} />
                  <div className="skeleton" style={{ width: '86%' }} />
                  <div className="skeleton" style={{ width: '72%' }} />
                  <div className="skeleton" style={{ width: '90%' }} />
                  <div className="skeleton" style={{ width: '60%' }} />
                </div>
              )}
              {output && (
                <div
                  className="md"
                  ref={mdRef}
                  onClick={onMarkdownClick}
                  dangerouslySetInnerHTML={{ __html: html }}
                />
              )}
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}
