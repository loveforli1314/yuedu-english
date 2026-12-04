import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import Reader from './components/Reader.jsx';
import Notebook from './components/Notebook.jsx';
import PlanView from './components/PlanView.jsx';
import Settings from './components/Settings.jsx';
import { api } from './lib/api.js';
import { importPdfFile, splitFiles } from './lib/importFile.js';

export default function App() {
  const [booted, setBooted] = useState(false);
  const [settings, setSettings] = useState({ hasKey: false, dailyMinutes: 30 });
  const [books, setBooks] = useState([]);
  const [words, setWords] = useState([]);
  const [highlights, setHighlights] = useState([]);
  const [plans, setPlans] = useState([]);
  const [bookId, setBookId] = useState(null);
  const [page, setPage] = useState(1);
  const [totalPages, setTotalPages] = useState(0);
  const [tab, setTab] = useState('reader');
  const [toast, setToast] = useState(null);
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [jump, setJump] = useState(null);
  const [organizeNonce, setOrganizeNonce] = useState(0);
  const [planMode, setPlanMode] = useState('plan');
  const toastTimer = useRef(null);
  const fileRef = useRef(null);
  const [importing, setImporting] = useState('');
  const [dragging, setDragging] = useState(false);
  const dragDepth = useRef(0);

  const showToast = useCallback((msg, isErr = false) => {
    setToast({ msg, isErr });
    clearTimeout(toastTimer.current);
    toastTimer.current = setTimeout(() => setToast(null), 2200);
  }, []);

  useEffect(() => {
    api
      .state()
      .then((s) => {
        setSettings(s.settings);
        setBooks(s.books);
        setWords(s.words);
        setHighlights(s.highlights);
        setPlans(s.plans);
        const first = s.books.find((b) => b.lastPage > 1) || s.books[0];
        if (first) {
          setBookId(first.id);
          setPage(first.lastPage || 1);
          setTotalPages(first.pages || 0);
        }
      })
      .catch((e) => showToast(e.message, true))
      .finally(() => setBooted(true));
  }, [showToast]);

  const book = useMemo(() => books.find((b) => b.id === bookId) || books[0] || null, [books, bookId]);

  const stats = useMemo(() => {
    const now = Date.now();
    return {
      totalWords: words.length,
      mastered: words.filter((w) => w.mastered).length,
      dueToday: words.filter((w) => !w.mastered && new Date(w.due).getTime() <= now).length,
      weekAdded: words.filter((w) => now - new Date(w.createdAt).getTime() <= 7 * 86400000).length,
    };
  }, [words]);

  const onPageChange = useCallback(
    (p, total) => {
      setPage(p);
      if (total) setTotalPages(total);
      if (bookId) {
        setBooks((prev) => prev.map((b) => (b.id === bookId ? { ...b, lastPage: p, pages: total || b.pages } : b)));
        api.progress({ bookId, page: p, pages: total }).catch(() => {});
      }
    },
    [bookId],
  );

  const addWord = async (payload) => {
    const res = await api.addWord(payload);
    if (res.duplicate) {
      showToast(`「${res.word.term}」已经在单词本里了`);
      return res;
    }
    setWords((prev) => [res.word, ...prev]);
    showToast(`已加入单词本：${res.word.term}`);
    return res;
  };

  const deleteWord = async (id) => {
    await api.deleteWord(id);
    setWords((prev) => prev.filter((w) => w.id !== id));
    setHighlights((prev) => prev.filter((h) => h.wordId !== id));
  };

  const updateWord = async (id, patch) => {
    const res = await api.updateWord(id, patch);
    setWords((prev) => prev.map((w) => (w.id === id ? res.word : w)));
  };

  const reviewWord = async (id, grade) => {
    const res = await api.review(id, grade);
    setWords((prev) => prev.map((w) => (w.id === id ? res.word : w)));
  };

  const addHighlight = async (payload) => {
    const res = await api.addHighlight(payload);
    setHighlights((prev) => [...prev, res.highlight]);
    return res;
  };

  const deleteHighlight = async (id) => {
    await api.deleteHighlight(id);
    setHighlights((prev) => prev.filter((h) => h.id !== id));
  };

  const saveSettings = async (body) => {
    const res = await api.saveSettings(body);
    setSettings(res.settings);
    showToast('设置已保存');
  };

  const jumpToWord = (w) => {
    if (!w.bookId) return;
    setBookId(w.bookId);
    setTab('reader');
    setJump({ page: w.page, nonce: Date.now() });
  };

  const savePlan = async (payload) => {
    const res = await api.savePlan(payload);
    setPlans((prev) => [res.plan, ...prev]);
    return res;
  };

  const updatePlan = async (id, patch) => {
    const res = await api.updatePlan(id, patch);
    setPlans((prev) => prev.map((p) => (p.id === id ? res.plan : p)));
  };

  const deletePlan = async (id) => {
    await api.deletePlan(id);
    setPlans((prev) => prev.filter((p) => p.id !== id));
  };

  const goOrganize = () => {
    setPlanMode('organize');
    setTab('plan');
    setOrganizeNonce(Date.now());
  };

  const openBook = useCallback((b) => {
    if (!b) return;
    setBookId(b.id);
    setPage(b.lastPage || 1);
    setTotalPages(b.pages || 0);
    setTab('reader');
    setJump({ page: b.lastPage || 1, nonce: Date.now() });
  }, []);

  /** 选文件 / 拖文件都走这里：逐个导入，失败一个不影响后面 */
  const importFiles = useCallback(
    async (fileList) => {
      const { pdfs, others } = splitFiles(fileList);
      if (!pdfs.length) {
        showToast(others.length ? '只能导入 PDF 文件' : '没有选到文件', true);
        return;
      }
      if (others.length) showToast(`跳过了 ${others.length} 个非 PDF 文件`, true);

      const added = [];
      for (let i = 0; i < pdfs.length; i++) {
        const tail = pdfs.length > 1 ? `（${i + 1}/${pdfs.length}）` : '';
        try {
          const book = await importPdfFile(pdfs[i], (step) => {
            setImporting(step);
            showToast(step + tail);
          });
          added.push(book);
          setBooks((prev) => [book, ...prev.filter((b) => b.id !== book.id)]);
        } catch (e) {
          showToast(e.message || '导入失败', true);
        }
      }
      setImporting('');
      if (added.length) {
        const last = added[added.length - 1];
        openBook({ ...last, lastPage: 1 });
        showToast(`已导入《${last.title}》${last.pages ? ` · 共 ${last.pages} 页` : ''}`);
      }
    },
    [openBook, showToast],
  );

  const removeBook = useCallback(async () => {
    if (!book?.imported) return;
    const ok = window.confirm(`从书架移除《${book.title}》？\nPDF 文件会一起删掉，单词本里的记录保留。`);
    if (!ok) return;
    try {
      await api.deleteBook(book.id);
      const rest = books.filter((b) => b.id !== book.id);
      setBooks(rest);
      if (rest.length) openBook(rest[0]);
      else {
        setBookId(null);
        setPage(1);
        setTotalPages(0);
      }
      showToast('已从书架移除');
    } catch (e) {
      showToast(e.message || '删除失败', true);
    }
  }, [book, books, openBook, showToast]);

  /* 拖拽导入：用计数器而不是布尔，否则从子元素上划过就会误关 */
  const hasFiles = (e) => Array.from(e.dataTransfer?.types || []).includes('Files');
  const onDragEnter = (e) => {
    if (!hasFiles(e)) return;
    e.preventDefault();
    dragDepth.current += 1;
    setDragging(true);
  };
  const onDragOver = (e) => {
    if (!hasFiles(e)) return;
    e.preventDefault();
    e.dataTransfer.dropEffect = 'copy';
  };
  const onDragLeave = () => {
    dragDepth.current = Math.max(0, dragDepth.current - 1);
    if (!dragDepth.current) setDragging(false);
  };
  const onDrop = (e) => {
    if (!hasFiles(e)) return;
    e.preventDefault();
    dragDepth.current = 0;
    setDragging(false);
    importFiles(e.dataTransfer.files);
  };

  return (
    <div
      className="app"
      onDragEnter={onDragEnter}
      onDragOver={onDragOver}
      onDragLeave={onDragLeave}
      onDrop={onDrop}
    >
      <input
        ref={fileRef}
        type="file"
        accept="application/pdf,.pdf"
        multiple
        hidden
        onChange={(e) => {
          // 先拷成数组：input.value='' 会把这张活 FileList 一起清空
          const files = Array.from(e.target.files || []);
          e.target.value = ''; // 清掉，否则同一个文件选第二次不触发 change
          importFiles(files);
        }}
      />
      <header className="topbar">
        <div className="brand">
          <div className="brand-mark">悦</div>
          <div>
            <div className="brand-name">悦读英语</div>
            <div className="brand-sub" style={{ fontSize: 9.5, letterSpacing: 1.8 }}>
              READ · LOOKUP · REMEMBER
            </div>
          </div>
        </div>

        <div className="tabs">
          <button className={`tab ${tab === 'reader' ? 'active' : ''}`} onClick={() => setTab('reader')}>
            阅读
          </button>
          <button className={`tab ${tab === 'words' ? 'active' : ''}`} onClick={() => setTab('words')}>
            单词本
            {stats.dueToday > 0 && <span className="badge">{stats.dueToday}</span>}
          </button>
          <button className={`tab ${tab === 'plan' ? 'active' : ''}`} onClick={() => setTab('plan')}>
            AI 规划
          </button>
        </div>

        <div className="topbar-right">
          {tab === 'reader' && books.length > 0 && (
            <select
              className="book-select"
              value={book?.id || ''}
              onChange={(e) => openBook(books.find((x) => x.id === e.target.value))}
            >
              {books.map((b) => (
                <option key={b.id} value={b.id}>
                  {b.title}
                </option>
              ))}
            </select>
          )}
          {tab === 'reader' && (
            <button
              className="btn small"
              onClick={() => fileRef.current?.click()}
              disabled={Boolean(importing)}
              title="导入本机的 PDF"
            >
              {importing ? '导入中…' : '＋ 导入'}
            </button>
          )}
          {tab === 'reader' && book?.imported && !importing && (
            <button className="icon-btn" title="从书架移除这本书" onClick={removeBook}>
              ✕
            </button>
          )}
          {tab === 'reader' && book && (
            <span className="hint" style={{ whiteSpace: 'nowrap' }}>
              读到 {page} 页 · {totalPages ? Math.round((page / totalPages) * 100) : 0}%
            </span>
          )}
          <button
            className={`btn small ${settings.hasKey ? 'ghost' : 'primary'}`}
            onClick={() => setSettingsOpen(true)}
          >
            {settings.hasKey ? '设置' : '配置 AI'}
          </button>
        </div>
      </header>

      {!booted && (
        <div className="page">
          <div className="empty" style={{ height: '70vh' }}>
            <span className="spin dark" />
            <div>正在打开书架…</div>
          </div>
        </div>
      )}

      {booted && tab === 'reader' && books.length > 0 && (
        <Reader
          book={book}
          words={words}
          highlights={highlights}
          onAddWord={addWord}
          onUpdateWord={updateWord}
          aiReady={Boolean(settings.hasKey)}
          onAddHighlight={addHighlight}
          onDeleteHighlight={deleteHighlight}
          onPageChange={onPageChange}
          onToast={showToast}
          jump={jump}
        />
      )}

      {booted && tab === 'reader' && !books.length && (
        <div className="page">
          <div className="empty" style={{ height: '60vh' }}>
            <div className="big">📚</div>
            <div>
              书架还是空的。
              <br />
              把英文 PDF 拖进窗口，或者点下面的按钮选一个。
            </div>
            <button
              className="btn primary"
              onClick={() => fileRef.current?.click()}
              disabled={Boolean(importing)}
            >
              {importing ? importing : '＋ 导入 PDF'}
            </button>
            <div className="hint" style={{ fontSize: 12 }}>
              导入的书会留在这台设备上，下次打开自动回到书架
            </div>
          </div>
        </div>
      )}

      {booted && tab === 'words' && (
        <Notebook
          words={words}
          stats={stats}
          onDelete={deleteWord}
          onUpdate={updateWord}
          onReview={reviewWord}
          onJump={jumpToWord}
          onGoOrganize={goOrganize}
        />
      )}

      {booted && tab === 'plan' && (
        <PlanView
          book={book}
          words={words}
          plans={plans}
          settings={settings}
          currentPage={page}
          totalPages={totalPages || book?.pages || 0}
          onSavePlan={savePlan}
          onUpdatePlan={updatePlan}
          onDeletePlan={deletePlan}
          onOpenSettings={() => setSettingsOpen(true)}
          onToast={showToast}
          initialMode={planMode}
          autoNonce={organizeNonce}
        />
      )}

      {settingsOpen && (
        <Settings settings={settings} onClose={() => setSettingsOpen(false)} onSave={saveSettings} />
      )}

      {dragging && (
        <div className="drop-veil">
          <div className="drop-card">
            <div className="drop-icon">📥</div>
            松手就加入书架
            <div className="hint" style={{ fontSize: 12 }}>
              支持一次拖入多个 PDF
            </div>
          </div>
        </div>
      )}

      {toast && <div className={`toast ${toast.isErr ? 'err' : ''}`}>{toast.msg}</div>}
    </div>
  );
}
