import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import * as pdfjsLib from 'pdfjs-dist';
import workerUrl from 'pdfjs-dist/build/pdf.worker.min.mjs?url';
import PdfPage from './PdfPage.jsx';
import BookFlip from './BookFlip.jsx';
import LookupPanel from './LookupPanel.jsx';
import { api, isNative } from '../lib/api.js';
import { getBookBytes } from '../lib/bookStore.js';
import { rangeText, unionRange, wordRangeAt } from '../lib/wordSelect.js';

pdfjsLib.GlobalWorkerOptions.workerSrc = workerUrl;

const PAD_TOP = 18; // .pages 的 padding-top，滚动定位时用于换算
const GAP = 18; // 页间距
const LAYOUT_KEY = 'yuedu.layout';
const COARSE = () => !!window.matchMedia?.('(pointer: coarse)').matches;

/** 从整页文本里截取选中内容前后的句子 */
function contextAround(full, selected) {
  if (!full) return '';
  const key = selected.slice(0, 60);
  const at = full.indexOf(key);
  if (at < 0) return selected;
  let start = Math.max(0, at - 320);
  let end = Math.min(full.length, at + selected.length + 280);
  const dotBefore = full.lastIndexOf('. ', at);
  if (dotBefore > start - 160) start = dotBefore + 2;
  const dotAfter = full.indexOf('. ', at + selected.length);
  if (dotAfter > 0 && dotAfter < end + 180) end = dotAfter + 1;
  return full
    .slice(start, end)
    .trim()
    .replace(/^\d{1,4}\s+/, '')
    .replace(/^(Chapter|CHAPTER)\s+\d+\s+/i, '');
}

export default function Reader({
  book,
  words,
  highlights,
  onAddWord,
  onUpdateWord,
  aiReady,
  onAddHighlight,
  onDeleteHighlight,
  onPageChange,
  onToast,
  jump,
}) {
  const stageRef = useRef(null);
  const bookRef = useRef(null);
  const textMap = useRef(new Map());
  const pendingScroll = useRef(0);
  const rafRef = useRef(0);
  const pagerTimer = useRef(0);

  const [layout, setLayout] = useState(() => {
    try {
      return localStorage.getItem(LAYOUT_KEY) === 'scroll' ? 'scroll' : 'flip';
    } catch {
      return 'flip';
    }
  });
  const [doc, setDoc] = useState(null);
  const [numPages, setNumPages] = useState(book.pages || 0);
  const [page, setPage] = useState(book.lastPage || 1);
  const [baseSize, setBaseSize] = useState(null);
  const [sizes, setSizes] = useState({});
  const [stageW, setStageW] = useState(0);
  const [stageH, setStageH] = useState(0);
  const [scale, setScale] = useState(null);
  const [zoom, setZoom] = useState(1);
  const [pan, setPan] = useState({ x: 0, y: 0 });
  const [error, setError] = useState('');
  const [sel, setSel] = useState(null);
  const [popLeft, setPopLeft] = useState(0);
  const popRef = useRef(null);
  const selRef = useRef(null);
  const touchAtRef = useRef(-1e9); // 最近一次手指抬起的时间
  useEffect(() => {
    selRef.current = sel;
  }, [sel]);
  const [drawer, setDrawer] = useState(null);
  const [peek, setPeek] = useState(null);
  const [bookmark, setBookmark] = useState(book.lastPage || 1);
  const [pagerShow, setPagerShow] = useState(true);
  const [spread, setSpread] = useState(() => {
    try {
      return localStorage.getItem('yuedu.spread') === '1';
    } catch {
      return false;
    }
  });

  const pageRef = useRef(page);
  useEffect(() => {
    pageRef.current = page;
  }, [page]);

  /* ---------- 载入 PDF ---------- */
  useEffect(() => {
    let cancelled = false;
    setDoc(null);
    setError('');
    setPage(book.lastPage || 1);
    setBookmark(book.lastPage || 1);
    setScale(null);
    setZoom(1);
    setPan({ x: 0, y: 0 });
    setSizes({});
    textMap.current.clear();
    pendingScroll.current = book.lastPage || 1;

    const docOpts = {
      cMapUrl: '/cmaps/',
      cMapPacked: true,
      standardFontDataUrl: '/standard_fonts/',
    };
    const fileUrl = `/books/${encodeURIComponent(book.file)}`;
    // 安卓端导入的书正文在 IndexedDB 里，没有 URL 可取
    const fromLib = isNative && book.source === 'import';
    let task = null;

    // 安卓 WebView 对本地资源的 Range 请求支持不稳，整包读成 ArrayBuffer 更保险
    (async () => {
      if (fromLib) {
        const saved = await getBookBytes(book.id);
        if (!saved || !saved.length) {
          throw new Error('这本书的正文找不到了，可能被系统清理过，请重新导入一次');
        }
        task = pdfjsLib.getDocument({ data: new Uint8Array(saved), ...docOpts });
      } else if (isNative) {
        const res = await fetch(fileUrl);
        if (!res.ok) throw new Error(`书籍读取失败（${res.status}）`);
        const buf = new Uint8Array(await res.arrayBuffer());
        task = pdfjsLib.getDocument({ data: buf, ...docOpts });
      } else {
        task = pdfjsLib.getDocument({ url: fileUrl, ...docOpts });
      }
      const d = await task.promise;
      if (cancelled) return;
      const p1 = await d.getPage(1);
      if (cancelled) return;
      const vp = p1.getViewport({ scale: 1 });
      setBaseSize({ w: vp.width, h: vp.height });
      setNumPages(d.numPages);
      setDoc(d);
      onPageChange?.(book.lastPage || 1, d.numPages);
    })().catch((e) => {
      if (!cancelled) setError(e?.message || 'PDF 打开失败');
    });

    return () => {
      cancelled = true;
      task?.destroy?.();
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [book.id]);

  /* ---------- 容器尺寸 ---------- */
  useEffect(() => {
    const el = stageRef.current;
    if (!el) return;
    const ro = new ResizeObserver(() => {
      setStageW(el.clientWidth);
      setStageH(el.clientHeight);
    });
    ro.observe(el);
    setStageW(el.clientWidth);
    setStageH(el.clientHeight);
    return () => ro.disconnect();
  }, []);

  const MAX_READ_W = 1120;
  // 手机屏幕窄，留白按比例收，否则页码区/边距会吃掉近两成宽度
  const padX = stageW && stageW < 560 ? 18 : 80;
  const padY = stageW && stageW < 560 ? 34 : 92;

  const fitScale = useMemo(() => {
    if (!baseSize || !stageW) return 1;
    return Math.max(0.35, Math.min((stageW - 64) / baseSize.w, MAX_READ_W / baseSize.w));
  }, [baseSize, stageW]);

  const pageScale = useMemo(() => {
    if (!baseSize || !stageH) return fitScale;
    return Math.max(0.35, Math.min(fitScale, (stageH - 56) / baseSize.h));
  }, [baseSize, stageH, fitScale]);

  // 横向翻页：整页落在视口里，像看书一样一次一页
  const flipScale = useMemo(() => {
    if (!baseSize || !stageW || !stageH) return 1;
    return Math.max(0.3, Math.min((stageW - padX) / baseSize.w, (stageH - padY) / baseSize.h, 1.6));
  }, [baseSize, stageW, stageH, padX, padY]);

  const perSlot = layout === 'flip' && spread && stageW >= 640 ? 2 : 1;

  const spreadScale = useMemo(() => {
    if (!baseSize || !stageW || !stageH) return 1;
    return Math.max(0.3, Math.min((stageW - padX) / (baseSize.w * 2), (stageH - padY) / baseSize.h, 1.4));
  }, [baseSize, stageW, stageH, padX, padY]);

  const effScale = layout === 'flip' ? (spread && perSlot > 1 ? spreadScale : flipScale) : scale ?? fitScale;

  // 翻页模式下的缩放：直接改渲染倍率，放大后文字是重绘的，不会糊
  const renderScale = layout === 'flip' ? effScale * zoom : effScale;

  const bookW = baseSize ? (perSlot > 1 ? baseSize.w * 2 : baseSize.w) * renderScale : 0;
  const bookH = baseSize ? baseSize.h * renderScale : 0;

  /* 缩放后把平移量夹回可视范围，避免页面被拖丢 */
  useEffect(() => {
    if (layout !== 'flip') return;
    setPan((p) => {
      const mx = Math.max(0, (bookW - stageW) / 2);
      const my = Math.max(0, (bookH - stageH) / 2);
      const x = Math.min(mx, Math.max(-mx, p.x));
      const y = Math.min(my, Math.max(-my, p.y));
      return x === p.x && y === p.y ? p : { x, y };
    });
  }, [bookW, bookH, stageW, stageH, layout]);

  const resetView = useCallback(() => {
    setZoom(1);
    setPan({ x: 0, y: 0 });
  }, []);

  const zoomBy = useCallback((k) => {
    setZoom((z) => Math.min(3, Math.max(0.5, Number((z * k).toFixed(3)))));
  }, []);

  /* ---------- 每页高度与偏移（滚动模式虚拟化依据） ---------- */
  const heights = useMemo(() => {
    const n = numPages || 0;
    const arr = new Array(n);
    for (let i = 0; i < n; i += 1) {
      arr[i] = (sizes[i + 1]?.h ?? baseSize?.h ?? 792) * effScale;
    }
    return arr;
  }, [numPages, sizes, baseSize, effScale]);

  const offsets = useMemo(() => {
    const arr = new Array((numPages || 0) + 1);
    arr[0] = 0;
    for (let i = 0; i < numPages; i += 1) arr[i + 1] = arr[i] + heights[i] + GAP;
    return arr;
  }, [heights, numPages]);

  const totalHeight = numPages ? Math.max(0, offsets[numPages] - GAP) : 0;

  const scrollToPage = useCallback(
    (n) => {
      const stage = stageRef.current;
      if (!stage) return;
      const target = Math.min(Math.max(1, n), numPages || 1);
      stage.scrollTop = PAD_TOP + (offsets[target - 1] || 0) - 8;
    },
    [offsets, numPages],
  );

  /* ---------- 统一跳页：翻页模式交给 BookFlip（相邻页会翻过去） ---------- */
  const goTo = useCallback(
    (n) => {
      const target = Math.min(Math.max(1, n), numPages || 1);
      if (layout === 'flip') {
        bookRef.current?.go(target);
        return;
      }
      setPage(target);
      setBookmark(target);
      scrollToPage(target);
    },
    [layout, numPages, scrollToPage],
  );

  /* 翻页动画落地后提交页码 */
  const commitFlip = useCallback((n) => {
    setPage(n);
    setBookmark(n);
  }, []);

  /* 前后翻一屏：翻页模式走书页动画，滚动模式滚到相邻页 */
  const stepBy = useCallback(
    (dir) => {
      if (layout === 'flip') {
        bookRef.current?.turn(dir);
        return;
      }
      goTo(pageRef.current + dir * perSlot);
    },
    [goTo, layout, perSlot],
  );

  /* ---------- 切换模式：停在当前页 ---------- */
  const switchLayout = (next) => {
    if (next === layout) return;
    setLayout(next);
    resetView();
    try {
      localStorage.setItem(LAYOUT_KEY, next);
    } catch {
      /* ignore */
    }
    if (next === 'scroll') pendingScroll.current = pageRef.current;
  };

  /* ---------- 缩放 / 首屏定位后回到同一页 ---------- */
  useEffect(() => {
    if (layout !== 'scroll' || !doc || !baseSize) return;
    if (!pendingScroll.current) return;
    const n = pendingScroll.current;
    pendingScroll.current = 0;
    const id = requestAnimationFrame(() => scrollToPage(n));
    return () => cancelAnimationFrame(id);
  }, [doc, baseSize, effScale, scrollToPage, layout]);

  /* ---------- 滚动模式：更新当前页 ---------- */
  const handleScroll = useCallback(() => {
    setSel(null);
    setPeek(null);
    setPagerShow(false);
    clearTimeout(pagerTimer.current);
    pagerTimer.current = setTimeout(() => setPagerShow(true), 550);
    if (rafRef.current) return;
    rafRef.current = requestAnimationFrame(() => {
      rafRef.current = 0;
      const stage = stageRef.current;
      if (!stage || !numPages) return;
      const y = stage.scrollTop - PAD_TOP + 40;
      let lo = 0;
      let hi = numPages - 1;
      let cur = 0;
      while (lo <= hi) {
        const mid = (lo + hi) >> 1;
        if (offsets[mid] <= y) {
          cur = mid;
          lo = mid + 1;
        } else {
          hi = mid - 1;
        }
      }
      const n = cur + 1;
      setPage((p) => (p === n ? p : n));
      setBookmark((b) => (String(b) === String(n) ? b : n));
    });
  }, [numPages, offsets]);

  /* ---------- 翻页模式：滚轮竖向滚也当翻页（由 BookFlip 内部处理） ---------- */

  /* ---------- 进度保存 ---------- */
  useEffect(() => {
    if (!doc) return;
    const t = setTimeout(() => onPageChange?.(page, numPages), 700);
    return () => clearTimeout(t);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [page, numPages, doc]);

  /* ---------- 外部跳转 ---------- */
  useEffect(() => {
    if (jump?.page && doc) {
      goTo(jump.page);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [jump?.nonce, doc]);

  /* ---------- 键盘 ---------- */
  useEffect(() => {
    const onKey = (e) => {
      const tag = (e.target?.tagName || '').toLowerCase();
      if (tag === 'input' || tag === 'textarea' || e.metaKey || e.ctrlKey) return;
      const stage = stageRef.current;
      if (e.key === 'ArrowRight' || e.key === 'PageDown') {
        e.preventDefault();
        if (e.key === 'PageDown' && layout === 'scroll' && stage) {
          stage.scrollBy({ top: stage.clientHeight * 0.88 });
        } else {
          stepBy(1);
        }
      } else if (e.key === 'ArrowLeft' || e.key === 'PageUp') {
        e.preventDefault();
        if (e.key === 'PageUp' && layout === 'scroll' && stage) {
          stage.scrollBy({ top: -stage.clientHeight * 0.88 });
        } else {
          stepBy(-1);
        }
      } else if (e.key === 'Home') {
        e.preventDefault();
        goTo(1);
      } else if (e.key === 'End') {
        e.preventDefault();
        goTo(numPages);
      } else if (e.key === '+' || e.key === '=') {
        if (layout === 'flip') {
          zoomBy(1.15);
        } else {
          pendingScroll.current = pageRef.current;
          setScale(Math.min(3, effScale * 1.12));
        }
      } else if (e.key === '-') {
        if (layout === 'flip') {
          zoomBy(1 / 1.15);
        } else {
          pendingScroll.current = pageRef.current;
          setScale(Math.max(0.4, effScale / 1.12));
        }
      } else if (e.key === '0') {
        if (layout === 'flip') resetView();
      } else if (e.key === 'Escape') {
        setSel(null);
        setPeek(null);
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [numPages, effScale, goTo, layout, perSlot, zoomBy, resetView, stepBy]);

  /* ---------- 划词 / 点击已标记处 ---------- */
  /**
   * 把一段 Range 变成待解析对象；无有效内容返回 null。
   * 桌面走浏览器原生选区，手机走自建选区，两条路最后都汇到这里。
   */
  const makeSel = useCallback((range, host, withClient) => {
    if (!range || range.collapsed) return null;
    const text = rangeText(range);
    if (!text || text.length < 2 || text.length > 600) return null;

    let box = host;
    if (!box) {
      const node = range.commonAncestorContainer;
      const el = node.nodeType === 1 ? node : node.parentElement;
      box = el?.closest?.('.page-slot') || null;
    }
    if (!box) return null;
    const r0 = box.getBoundingClientRect();
    if (!r0.width || !r0.height) return null;

    const inPage = (r) => r.width > 0.5 && r.height > 0.5 && r.top >= r0.top - 2 && r.bottom <= r0.bottom + 2;
    const clientRects = [...range.getClientRects()].filter(inPage);
    if (!clientRects.length) return null;
    const rects = clientRects.map((r) => ({
      x: (r.left - r0.left) / r0.width,
      y: (r.top - r0.top) / r0.height,
      w: r.width / r0.width,
      h: r.height / r0.height,
    }));
    const first = clientRects[0];
    const last = clientRects[clientRects.length - 1];
    const hitPage = Number(box.dataset.page);
    const cx = Math.min(Math.max((first.left + last.right) / 2, 110), window.innerWidth - 110);
    return {
      page: hitPage,
      text,
      context: contextAround(textMap.current.get(hitPage) || '', text),
      rects,
      // 自建选区没有原生高亮，得自己画
      client: withClient
        ? clientRects.map((r) => ({ l: r.left, t: r.top, w: r.width, h: r.height }))
        : null,
      cx,
      cy: Math.max(first.top, 64),
    };
  }, []);

  /** 从浏览器当前选区构造（桌面） */
  const buildSel = useCallback(
    (slot) => {
      const selection = window.getSelection();
      if (!selection || selection.rangeCount === 0 || selection.isCollapsed) return null;
      return makeSel(selection.getRangeAt(0), slot, false);
    },
    [makeSel],
  );

  /* 桌面用 mouseup。触屏不走这里 —— 手指抬起后浏览器会补发一个兼容 mouseup，
     不屏蔽的话它会把自建选区立刻清掉。 */
  const handleMouseUp = useCallback(
    (e) => {
      if (performance.now() - touchAtRef.current < 700) return;
      const slot = e?.target?.closest?.('.page-slot') || null;
      const built = buildSel(slot);
      if (built) {
        setSel(built);
        setPeek(null);
        return;
      }

      setSel(null);
      const box = slot?.getBoundingClientRect();
      if (!box || !e) return;
      const hitPage = Number(slot.dataset.page);
      const rx = (e.clientX - box.left) / box.width;
      const ry = (e.clientY - box.top) / box.height;
      const hit = highlights.find(
        (h) =>
          h.bookId === book.id &&
          h.page === hitPage &&
          (h.rects || []).some(
            (r) =>
              rx >= r.x - 0.004 && rx <= r.x + r.w + 0.004 && ry >= r.y - 0.004 && ry <= r.y + r.h + 0.004,
          ),
      );
      if (!hit) {
        setPeek(null);
        return;
      }
      const w = hit.wordId ? words.find((x) => x.id === hit.wordId) : null;
      setPeek(
        w
          ? { word: w, x: e.clientX, y: e.clientY }
          : { text: hit.text, id: hit.id, x: e.clientX, y: e.clientY },
      );
    },
    [buildSel, highlights, words, book.id],
  );

  const mouseUpRef = useRef(null);
  useEffect(() => {
    mouseUpRef.current = handleMouseUp;
  }, [handleMouseUp]);

  /* ---------- 触屏划词：自己做，绕开系统选区菜单 ---------- */
  /**
   * 安卓上只要出现原生选区，系统就会弹它自己的「复制 / 全选 / 分享」条，
   * 把我们的工具条盖住，而且 JS 关不掉。所以手机上全程不碰 window.getSelection()：
   * 长按 0.38 秒锁住手指下面那个单词，之后手指拖到哪儿扩到哪儿，高亮自己画。
   * 文本层因此在触屏下设成 user-select:none（见 styles.css），长按不会触发系统选择。
   */
  useEffect(() => {
    const stage = stageRef.current;
    if (!stage || !COARSE()) return;

    let timer = 0;
    let down = null; // {x,y,id}
    let anchor = null; // 起始单词的 Range
    let live = false; // 正在拖拽扩选

    const apply = (range) => {
      const built = makeSel(range, null, true);
      if (built) {
        setSel(built);
        setPeek(null);
      }
    };

    const onDown = (e) => {
      if (e.pointerType !== 'touch') return;
      clearTimeout(timer);
      down = { x: e.clientX, y: e.clientY, id: e.pointerId };
      anchor = null;
      live = false;
      if (selRef.current) setSel(null); // 点一下先收掉旧选区
      if (!e.target?.closest?.('.textLayer')) return; // 页边留白、工具条上不选
      timer = setTimeout(() => {
        const r = wordRangeAt(down.x, down.y);
        if (!r) return;
        anchor = r;
        live = true;
        apply(r);
        navigator.vibrate?.(10);
      }, 380);
    };

    const onMove = (e) => {
      if (!down || e.pointerId !== down.id) return;
      if (live) {
        // 拦在 React 之前，翻页 / 滚动的手势不会跟着动
        e.stopPropagation();
        const r = wordRangeAt(e.clientX, e.clientY);
        if (r) apply(unionRange(anchor, r));
        return;
      }
      if (Math.abs(e.clientX - down.x) > 10 || Math.abs(e.clientY - down.y) > 10) clearTimeout(timer);
    };

    const onUp = (e) => {
      if (!down || e.pointerId !== down.id) return;
      clearTimeout(timer);
      const wasLive = live;
      const moved = Math.abs(e.clientX - down.x) > 8 || Math.abs(e.clientY - down.y) > 8;
      live = false;
      down = null;
      if (wasLive) {
        touchAtRef.current = performance.now();
        e.stopPropagation();
        return;
      }
      // 单纯点一下：直接跑「点高亮看释义」，不必等系统补发的兼容 mouseup
      if (!moved) mouseUpRef.current?.(e);
      touchAtRef.current = performance.now();
    };

    stage.addEventListener('pointerdown', onDown);
    stage.addEventListener('pointermove', onMove);
    stage.addEventListener('pointerup', onUp);
    stage.addEventListener('pointercancel', onUp);
    return () => {
      clearTimeout(timer);
      stage.removeEventListener('pointerdown', onDown);
      stage.removeEventListener('pointermove', onMove);
      stage.removeEventListener('pointerup', onUp);
      stage.removeEventListener('pointercancel', onUp);
    };
  }, [makeSel]);

  /* 桌面：把浏览器自带的右键菜单关掉（输入框里留着，方便粘贴 Key） */
  useEffect(() => {
    const onCtx = (e) => {
      if (e.target?.closest?.('input, textarea, [contenteditable="true"]')) return;
      e.preventDefault();
    };
    document.addEventListener('contextmenu', onCtx);
    return () => document.removeEventListener('contextmenu', onCtx);
  }, []);

  /* ---------- 查询 ---------- */
  const runLookup = async (target) => {
    const s = target || sel;
    if (!s) return;
    setPeek(null);
    setDrawer({ state: 'loading', sel: s });
    try {
      const { result } = await api.lookup({
        term: s.text,
        context: s.context,
        bookTitle: book.title,
      });
      setDrawer({ state: 'done', result, sel: s });
    } catch (e) {
      setDrawer({ state: 'error', message: e.message, sel: s });
    }
  };

  /* 工具条宽度随选中文字变化，靠 -50% 居中很容易顶出屏幕，量完再夹一次 */
  useLayoutEffect(() => {
    if (!sel) return;
    const el = popRef.current;
    if (!el) return;
    const half = el.offsetWidth / 2;
    const vw = window.innerWidth;
    const lo = 8 + half;
    const hi = Math.max(lo, vw - 8 - half);
    setPopLeft(Math.min(Math.max(sel.cx, lo), hi));
  }, [sel]);

  /* 工具条宽度随选中文字变化，靠 -50% 居中很容易顶出屏幕，量完再夹一次 */
  useLayoutEffect(() => {
    if (!sel) return;
    const el = popRef.current;
    if (!el) return;
    const half = el.offsetWidth / 2;
    const vw = window.innerWidth;
    const lo = 8 + half;
    const hi = Math.max(lo, vw - 8 - half);
    setPopLeft(Math.min(Math.max(sel.cx, lo), hi));
  }, [sel]);

  /** 右键菜单被我们关掉了，复制得自己给一个 */
  const copySel = async (s) => {
    const text = s?.text || '';
    if (!text) return;
    try {
      await navigator.clipboard.writeText(text);
      onToast?.('已复制');
      return;
    } catch {
      /* 老 WebView 没有剪贴板权限，走下面的兜底 */
    }
    const ta = document.createElement('textarea');
    ta.value = text;
    ta.setAttribute('readonly', '');
    ta.style.cssText = 'position:fixed;top:-9999px;left:-9999px;opacity:0';
    document.body.appendChild(ta);
    ta.select();
    try {
      document.execCommand('copy');
      onToast?.('已复制');
    } catch {
      onToast?.('复制失败', true);
    }
    ta.remove();
  };

  const saveHighlight = async (s, wordId = null) => {    if (!s?.rects?.length) {
      onToast?.('这段文字还没有在页面上选中，无法标记');
      return;
    }
    const targetPage = s.page || page;
    const already = highlights.some(
      (h) =>
        h.bookId === book.id &&
        h.page === targetPage &&
        Math.abs((h.rects?.[0]?.y ?? -1) - (s.rects?.[0]?.y ?? -2)) < 0.004,
    );
    if (already) {
      onToast?.('这句已经标记过了');
      return;
    }
    await onAddHighlight({
      bookId: book.id,
      page: targetPage,
      rects: s.rects,
      text: s.text,
      wordId,
    });
    // 提示交给「加入单词本」统一处理，避免两次 toast 互相覆盖
  };

  const existingWord = useMemo(() => {
    const t = (drawer?.result?.term || drawer?.sel?.text || '').toLowerCase().trim();
    if (!t) return null;
    return words.find((w) => w.term.toLowerCase() === t) || null;
  }, [drawer, words]);

  const handleAdd = async (payload) => {
    const targetPage = drawer?.sel?.page || page;
    const res = await onAddWord({ ...payload, bookId: book.id, bookTitle: book.title, page: targetPage });
    if (drawer?.sel?.rects?.length) await saveHighlight(drawer.sel, res?.word?.id || null);
    return res;
  };

  /** 后台补齐释义：先入库立即可见，AI 结果回来再回填 */
  const fillByAI = async (wordId, s) => {
    if (!aiReady) return;
    try {
      const { result } = await api.lookup({
        term: s.text,
        context: s.context,
        bookTitle: book.title,
      });
      const patch = {
        meaning: result.meaning || '',
        literal: result.literal || '',
        phonetic: result.phonetic || '',
        pos: result.pos || '',
        example: result.example || '',
        exampleZh: result.example_zh || '',
        collocations: result.collocations || '',
      };
      if (Object.values(patch).some(Boolean)) await onUpdateWord?.(wordId, patch);
    } catch {
      /* 没 Key 或接口失败就留空，用户可手动补 */
    }
  };

  /** 划词即入库：选中文字直接成为词条，并在原文标亮 */
  const addToBook = async (s) => {
    if (!s) return;
    setSel(null);
    const targetPage = s.page || page;
    const res = await onAddWord({
      term: s.text.length > 160 ? `${s.text.slice(0, 160)}…` : s.text,
      meaning: '',
      context: s.context,
      bookId: book.id,
      bookTitle: book.title,
      page: targetPage,
    });
    if (s.rects?.length) await saveHighlight(s, res?.word?.id || null);
    if (!res?.duplicate && res?.word?.id) fillByAI(res.word.id, s);
  };

  const handleText = useCallback((n, text) => {
    textMap.current.set(n, text);
  }, []);

  const handleSize = useCallback((n, w, h) => {
    setSizes((prev) => {
      const cur = prev[n];
      if (cur && Math.abs(cur.h - h) < 0.5 && Math.abs(cur.w - w) < 0.5) return prev;
      return { ...prev, [n]: { w, h } };
    });
  }, []);

  const highlightsByPage = useMemo(() => {
    const map = new Map();
    for (const h of highlights) {
      if (h.bookId !== book.id) continue;
      if (!map.has(h.page)) map.set(h.page, []);
      map.get(h.page).push(h);
    }
    return map;
  }, [highlights, book.id]);

  const go = (p) => goTo(p);

  // 翻页按钮的可用性要按“屏”判断：对开时停在第 2 页也算第一屏，不能再往前翻
  const slotIdx = Math.floor((Math.max(1, page) - 1) / perSlot);
  const lastSlotIdx = Math.floor((Math.max(1, numPages) - 1) / perSlot);
  const atStart = slotIdx <= 0;
  const atEnd = numPages > 0 && slotIdx >= lastSlotIdx;

  const setSpreadMode = (next) => {
    if (next === spread) return;
    setSpread(next);
    resetView();
    try {
      localStorage.setItem('yuedu.spread', next ? '1' : '0');
    } catch {
      /* ignore */
    }
  };

  /* ---------- 可见窗口（滚动模式虚拟化） ---------- */
  const win = useMemo(() => {
    const start = Math.max(1, page - 2);
    const end = Math.min(numPages || 1, page + 2);
    return {
      start,
      end,
      top: offsets[start - 1] || 0,
      bottom: Math.max(0, totalHeight - (offsets[end] || 0)),
    };
  }, [page, numPages, offsets, totalHeight]);

  const pct = numPages ? Math.min(100, Math.round((page / numPages) * 100)) : 0;
  const pageW = baseSize ? baseSize.w * effScale : 0;

  return (
    <div className="reader">
      <div
        className={`stage ${layout === 'flip' ? 'stage-flip' : ''}`}
        ref={stageRef}
        onMouseUp={handleMouseUp}
        onScroll={layout === 'scroll' ? handleScroll : undefined}
      >
        {error && (
          <div className="empty" style={{ height: '60vh' }}>
            <div className="big">⚠︎</div>
            <div>{error}</div>
          </div>
        )}

        {!error && doc && baseSize && layout === 'scroll' && (
          <div className="pages" style={{ width: pageW }}>
            <div style={{ height: win.top }} />
            {Array.from({ length: win.end - win.start + 1 }, (_, i) => win.start + i).map((n) => (
              <PdfPage
                key={n}
                pdf={doc}
                pageNum={n}
                scale={effScale}
                size={sizes[n] || baseSize}
                highlights={highlightsByPage.get(n)}
                active
                onText={handleText}
                onSize={handleSize}
              />
            ))}
            <div style={{ height: win.bottom }} />
          </div>
        )}

        {!error && doc && baseSize && layout === 'flip' && (
          <BookFlip
            ref={bookRef}
            doc={doc}
            page={page}
            numPages={numPages}
            perSlot={perSlot}
            scale={renderScale}
            baseSize={baseSize}
            sizes={sizes}
            highlightsByPage={highlightsByPage}
            zoom={zoom}
            pan={pan}
            viewportW={stageW}
            viewportH={stageH}
            onPan={setPan}
            onCommit={commitFlip}
            onText={handleText}
            onSize={handleSize}
          />
        )}

        {!error && !doc && (
          <div className="empty" style={{ height: '60vh' }}>
            <span className="spin dark" />
            <div>正在打开 PDF…</div>
          </div>
        )}
      </div>

      {/* 手机自建选区的高亮：原生选区被绕开了，得自己画 */}
      {sel?.client && (
        <div className="sel-preview">
          {sel.client.map((r, i) => (
            <i key={i} style={{ left: r.l, top: r.t, width: r.w, height: r.h }} />
          ))}
        </div>
      )}

      {/* 划词工具条 */}
      {sel && !drawer && (
        <div
          className="popover"
          ref={popRef}
          style={{ left: popLeft, top: sel.cy - 10, transform: 'translate(-50%,-100%)' }}
          onMouseDown={(e) => e.stopPropagation()}
        >
          <span className="sel-text">{sel.text}</span>
          <span className="sep" />
          <button onClick={() => runLookup()}>
            <span>✦</span> AI 解析
          </button>
          <button onClick={() => addToBook(sel)}>
            <span>＋</span> 单词本
          </button>
          <button onClick={() => copySel(sel)}>
            <span>⧉</span> 复制
          </button>
        </div>
      )}

      {/* 高亮点击 */}
      {peek && (
        <div
          className="popover"
          style={{
            left: Math.min(Math.max(peek.x, 140), window.innerWidth - 140),
            top: peek.y - 12,
            transform: 'translate(-50%,-100%)',
          }}
        >
          {peek.word ? (
            <>
              <span className="sel-text">
                {peek.word.term} — {peek.word.meaning}
              </span>
              <span className="sep" />
              <button onClick={() => setPeek(null)}>关闭</button>
            </>
          ) : (
            <>
              <span className="sel-text">{peek.text || '已标记'}</span>
              <span className="sep" />
              <button
                onClick={() => {
                  const t = peek.text || '';
                  setPeek(null);
                  runLookup({ text: t, context: t, rects: [] });
                }}
              >
                ✦ 解析
              </button>
              <button
                onClick={async () => {
                  await onDeleteHighlight(peek.id);
                  setPeek(null);
                }}
              >
                取消标记
              </button>
            </>
          )}
        </div>
      )}

      {/* 翻页条 */}
      {!error && (
        <div className={`pager ${pagerShow ? '' : 'is-hidden'}`}>
          <div className="seg" title="阅读模式">
            <button
              className={layout === 'flip' ? 'on' : ''}
              onClick={() => switchLayout('flip')}
              title="横向翻页"
            >
              ↔
            </button>
            <button
              className={layout === 'scroll' ? 'on' : ''}
              onClick={() => switchLayout('scroll')}
              title="上下滚动"
            >
              ↕
            </button>
          </div>
          {layout === 'flip' && (
            <>
              <div className="seg spread-seg" title="每屏页数">
                <button className={spread ? '' : 'on'} onClick={() => setSpreadMode(false)}>
                  单
                </button>
                <button className={spread ? 'on' : ''} onClick={() => setSpreadMode(true)}>
                  双
                </button>
              </div>
              <span className="sep" style={{ width: 1, height: 18, background: 'var(--line)' }} />
            </>
          )}
          <button
            className="icon-btn"
            title="上一页（←）"
            onClick={() => stepBy(-1)}
            disabled={atStart}
          >
            ‹
          </button>
          <input
            value={bookmark}
            onChange={(e) => setBookmark(e.target.value.replace(/[^\d]/g, ''))}
            onKeyDown={(e) => {
              if (e.key === 'Enter') {
                go(Number(bookmark) || 1);
                e.currentTarget.blur();
              }
            }}
            onBlur={() => setBookmark(page)}
          />
          <span className="total">/ {numPages || '—'}</span>
          <div
            className="progress-track"
            title={`已读 ${pct}% · 点击跳转`}
            onClick={(ev) => {
              const r = ev.currentTarget.getBoundingClientRect();
              const ratio = Math.min(1, Math.max(0, (ev.clientX - r.left) / r.width));
              go(Math.max(1, Math.round(ratio * numPages)));
            }}
            style={{ cursor: 'pointer', width: 110 }}
          >
            <div className="progress-fill" style={{ width: `${pct}%` }} />
          </div>
          <button
            className="icon-btn"
            title="下一页（→）"
            onClick={() => stepBy(1)}
            disabled={atEnd}
          >
            ›
          </button>

          {layout === 'flip' && (
            <>
              <span className="sep" style={{ width: 1, height: 18, background: 'var(--line)' }} />
              <button className="icon-btn" title="适应屏幕（0）" onClick={resetView} style={{ fontSize: 14 }}>
                ⤢
              </button>
              <button className="icon-btn" title="缩小（-）" onClick={() => zoomBy(1 / 1.15)}>
                −
              </button>
              <button className="zoom-pct" title="点此回到适应屏幕" onClick={resetView}>
                {Math.round(zoom * 100)}%
              </button>
              <button className="icon-btn" title="放大（+）" onClick={() => zoomBy(1.15)}>
                +
              </button>
            </>
          )}

          {layout === 'scroll' && (
            <>
              <span className="sep" style={{ width: 1, height: 18, background: 'var(--line)' }} />
              <button
                className="icon-btn"
                title="整页高度"
                onClick={() => {
                  pendingScroll.current = page;
                  setScale(pageScale);
                }}
                style={{ fontSize: 15 }}
              >
                ▭
              </button>
              <button
                className="icon-btn"
                title="缩小"
                onClick={() => {
                  pendingScroll.current = page;
                  setScale(Math.max(0.4, effScale / 1.12));
                }}
              >
                −
              </button>
              <button className="btn small ghost" onClick={() => setScale(null)} title="适应宽度">
                {Math.round(effScale * 100)}%
              </button>
              <button
                className="icon-btn"
                title="放大"
                onClick={() => {
                  pendingScroll.current = page;
                  setScale(Math.min(3, effScale * 1.12));
                }}
              >
                +
              </button>
            </>
          )}
        </div>
      )}

      {drawer && (
        <LookupPanel
          state={drawer.state}
          result={drawer.result}
          message={drawer.message}
          selection={drawer.sel}
          page={drawer.sel?.page || page}
          bookTitle={book.title}
          existing={existingWord}
          onClose={() => {
            setDrawer(null);
            setSel(null);
            window.getSelection()?.removeAllRanges();
          }}
          onRetry={() => runLookup(drawer.sel)}
          onAdd={handleAdd}
        />
      )}
    </div>
  );
}
