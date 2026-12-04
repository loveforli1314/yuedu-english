import { forwardRef, useCallback, useEffect, useImperativeHandle, useLayoutEffect, useMemo, useRef, useState } from 'react';
import PdfPage from './PdfPage.jsx';

/**
 * 真实翻书。
 *
 * 关键不在于"让纸转起来"，而在于把一次翻页还原成真书里的样子：
 * 把当前那一屏中间那张纸抽走 —— 底下垫着的是它抬起后露出的页，
 * 抬起的那张纸正面是原右页、背面是下一页。
 *
 *   对开 (3|4) → (5|6)：被翻的是"正面 4、背面 5"的那张纸，
 *   纸底下垫着的是 (3 | 6)。纸从 0° 转到 -180°：
 *     0°   纸盖住右边 → 看到 3|4，和翻页前一模一样
 *     45°  右边 6 开始露出来
 *     90°  纸侧对镜头，只剩一条线
 *     135° 纸的背面 5 从左边压下来
 *     180° 纸落在左边 → 看到 5|6，和解完页一模一样
 *   整段过程不需要任何"换层"，也就不会有跳变。
 *
 * 单页 (N) → (N+1)：纸正面是 N、背面留白，底下垫着 N+1。
 *
 * 纸为什么是弯的：切成 10 条竖片，每条绕自己的左边缘比前一条多转一点点，
 * 串起来就是一条弧线；越靠自由边转得越少，纸就"耷"下去。
 * 纸面贴的是真实页面画布的截图，所以弯曲不会把字拉歪。
 */

const SEG = 12; // 竖片数量：越多越圆滑，12 条肉眼已经看不出棱
const MAX_BEND = 20; // 立起来时纸面最多弯多少度
const TURN_MS = 560; // 整屏翻完的基准时长
const DRAG_THRESHOLD = 12; // 超过这个位移才认定是翻页手势
const COMMIT_RATIO = 0.3; // 松手时翻过这个比例就算翻页
const SPREAD_GAP = 0; // 对开页之间不留缝，靠书脊阴影分隔

const easeOutCubic = (p) => 1 - (1 - p) ** 3;
const easeInOutCubic = (p) => (p < 0.5 ? 4 * p ** 3 : 1 - ((-2 * p + 2) ** 3) / 2);

const BookFlip = forwardRef(function BookFlip(
  {
    doc,
    page,
    numPages,
    perSlot,
    scale,
    baseSize,
    sizes,
    highlightsByPage,
    zoom = 1,
    pan = { x: 0, y: 0 },
    viewportW = 0,
    viewportH = 0,
    onPan,
    onCommit,
    onText,
    onSize,
  },
  ref,
) {
  const [turn, setTurn] = useState(null);
  const [tex, setTex] = useState({ front: null, back: null });
  const [dragging, setDragging] = useState(false);

  const raf = useRef(0);
  const turnRef = useRef(null);
  const angleRef = useRef(0);
  const pageRef = useRef(page);
  const dragRef = useRef(null);
  const panRef = useRef(null);
  const wheelAcc = useRef(0);
  const wheelLock = useRef(0);
  const viewportRef = useRef(null);

  const strips = useRef([]);
  const shadeRefs = useRef([]);
  const leafEl = useRef(null);
  const castRef = useRef(null);
  const edgeRef = useRef(null);
  const texRef = useRef({ front: null, back: null });
  const showingBack = useRef(false);
  const snapCache = useRef(new Map());
  const wantBack = useRef(null); // 需要补拍的背面页码

  useEffect(() => {
    pageRef.current = page;
  }, [page]);

  useEffect(() => () => cancelAnimationFrame(raf.current), []);

  const pageW = baseSize ? baseSize.w * scale : 0;
  const pageH = baseSize ? baseSize.h * scale : 0;
  const bookW = perSlot > 1 ? pageW * 2 + SPREAD_GAP : pageW;
  const bookH = pageH;
  const leafLeft = perSlot > 1 ? pageW + SPREAD_GAP : 0;
  const leafLeftRef = useRef(0);
  useEffect(() => {
    leafLeftRef.current = leafLeft;
  }, [leafLeft]);

  /* ---------------- 页码 → 屏 ---------------- */

  const viewPages = useCallback(
    (p) => {
      const slot = Math.floor((Math.max(1, p) - 1) / perSlot);
      const out = [];
      for (let k = 0; k < perSlot; k += 1) {
        const n = slot * perSlot + k + 1;
        if (n >= 1 && n <= (numPages || 1)) out.push(n);
      }
      return out.length ? out : [1];
    },
    [numPages, perSlot],
  );

  // 页码可能停在屏中间（对开显示第 2 页时这一屏其实是 1-2 页），一律按屏首算
  const slotStart = useCallback((p) => Math.floor((Math.max(1, p) - 1) / perSlot) * perSlot + 1, [perSlot]);

  const inRange = useCallback((n) => n >= 1 && n <= (numPages || 1), [numPages]);

  /* ---------------- 页面截图（给竖片当贴图） ---------------- */

  const findCanvas = (n) => {
    for (const s of document.querySelectorAll(`[data-page="${n}"]`)) {
      const c = s.querySelector('canvas');
      if (c && c.width > 2) return c;
    }
    return null;
  };

  const snapshot = useCallback(
    (n, mirror) => {
      if (!n) return null;
      const key = `${n}|${mirror ? 1 : 0}|${Math.round(scale * 100)}`;
      const cache = snapCache.current;
      if (cache.has(key)) return cache.get(key);
      const src = findCanvas(n);
      if (!src) return null; // 画布还没渲染好，先不缓存，等补拍
      let url = null;
      try {
        const c = document.createElement('canvas');
        c.width = src.width;
        c.height = src.height;
        const g = c.getContext('2d');
        g.fillStyle = '#ffffff';
        g.fillRect(0, 0, c.width, c.height);
        if (mirror) {
          g.translate(c.width, 0);
          g.scale(-1, 1);
        }
        g.drawImage(src, 0, 0);
        url = c.toDataURL('image/jpeg', 0.94);
      } catch {
        url = null;
      }
      cache.set(key, url);
      return url;
    },
    [scale],
  );

  /* ---------------- 逐帧摆放纸上的竖片 ---------------- */

  const paintTextures = useCallback((back) => {
    const { front, back: backUrl } = texRef.current;
    strips.current.forEach((el) => {
      if (!el) return;
      if (!back) {
        el.classList.remove('is-paper');
        el.style.backgroundImage = front ? `url(${front})` : 'none';
      } else if (backUrl) {
        el.classList.remove('is-paper');
        el.style.backgroundImage = `url(${backUrl})`;
      } else {
        el.style.backgroundImage = 'none';
        el.classList.add('is-paper');
      }
    });
  }, []);

  useEffect(() => {
    texRef.current = tex;
    if (turnRef.current) paintTextures(showingBack.current);
  }, [tex, paintTextures]);

  const applyFrame = useCallback(
    (a) => {
      const n = strips.current.length;
      if (!n || !pageW) return;
      const sw = pageW / n;
      const rad = Math.PI / 180;
      const k = Math.sin(Math.abs(a) * rad);
      // 抬起越多弯得越狠；平躺时（0° / -180°）必须是平的，否则起翻会跳
      const bend = k * MAX_BEND;
      const fold = leafLeftRef.current;

      let px = 0;
      let pz = 0;
      for (let i = 0; i < n; i += 1) {
        // 越靠自由边转得越少 —— 纸在重力下"耷"下去，弧线就出来了。
        // u^1.6：靠书脊那半边几乎还是平的，弯集中在自由边，才像纸不像胶皮
        const u = i / (n - 1);
        const th = a + bend * u ** 1.6;
        const el = strips.current[i];
        if (el) {
          el.style.transform = `translate3d(${px.toFixed(2)}px,0,${pz.toFixed(2)}px) rotateY(${th.toFixed(2)}deg)`;
          const sh = shadeRefs.current[i];
          // 越立越暗；靠书脊那侧更暗一点（转折处最背光）
          if (sh) sh.style.opacity = String(Math.min(0.62, k * (0.20 + 0.26 * (1 - u))));
        }
        px += sw * Math.cos(th * rad);
        pz -= sw * Math.sin(th * rad);
      }

      // 立起来时离眼更近，给一点上浮；+0.6 保证平躺时压在底页上面不打架
      if (leafEl.current) leafEl.current.style.transform = `translateZ(${(0.6 + k * 20).toFixed(2)}px)`;

      const back = Math.abs(a) > 90;
      if (back !== showingBack.current) {
        showingBack.current = back;
        paintTextures(back);
      }

      // 自由边压在底下那页上的一条投影：有它纸才像"离开"了下面的页
      if (edgeRef.current) edgeRef.current.style.opacity = String(Math.abs(a) < 90 ? k * 0.55 : 0);

      // 自由边压在底下那页上的一条投影：有它纸才像"离开"了下面的页
      if (edgeRef.current) edgeRef.current.style.opacity = String(Math.abs(a) < 90 ? k * 0.55 : 0);

      // 纸投在底下的影子：从书脊铺到自由边，越立越浓
      const cast = castRef.current;
      if (cast) {
        const edge = fold + px;
        const x0 = Math.min(fold, edge);
        const w = Math.abs(edge - fold);
        cast.style.width = `${w.toFixed(1)}px`;
        cast.style.transform = `translate3d(${x0.toFixed(1)}px,0,0)`;
        cast.style.transformOrigin = edge >= fold ? 'left center' : 'right center';
        cast.style.opacity = String(Math.min(0.7, k * 0.95));
      }
    },
    [pageW, paintTextures],
  );

  /* 结构一挂上就摆好第一帧，避免闪一下正立的纸 */
  useLayoutEffect(() => {
    if (turn) applyFrame(angleRef.current);
  }, [turn, applyFrame]);

  const animTo = useCallback(
    (t, fromA, toA, commit) => {
      cancelAnimationFrame(raf.current);
      const span = Math.abs(toA - fromA);
      // 剩下的角度越小越快：拖到 80% 松手不该再等满半秒
      const dur = Math.max(180, TURN_MS * (span / 180) ** 0.72);
      const ease = commit ? easeOutCubic : easeInOutCubic;
      const t0 = performance.now();
      const step = (now) => {
        const p = Math.min(1, (now - t0) / dur);
        const a = fromA + (toA - fromA) * ease(p);
        angleRef.current = a;
        applyFrame(a);
        if (p < 1) {
          raf.current = requestAnimationFrame(step);
          return;
        }
        turnRef.current = null;
        setTurn(null);
        setDragging(false);
        angleRef.current = 0;
        if (commit) onCommit?.(t.to);
      };
      raf.current = requestAnimationFrame(step);
    },
    [applyFrame, onCommit],
  );

  const prepareTurn = useCallback(
    (t) => {
      const front = snapshot(t.sheet.front, false) || null;
      const back = t.sheet.back ? snapshot(t.sheet.back, true) || null : null;
      wantBack.current = t.sheet.back && !back ? t.sheet.back : null;
      texRef.current = { front, back };
      setTex({ front, back });
      showingBack.current = false;
      turnRef.current = t;
      setTurn(t);
    },
    [snapshot],
  );

  const startTurn = useCallback(
    (t) => {
      if (!t) return;
      prepareTurn(t);
      setDragging(true);
      const fromA = t.dir > 0 ? 0 : -180;
      angleRef.current = fromA;
      animTo(t, fromA, t.dir > 0 ? -180 : 0, true);
    },
    [animTo, prepareTurn],
  );

  const reset = useCallback(() => {
    cancelAnimationFrame(raf.current);
    turnRef.current = null;
    setTurn(null);
    setDragging(false);
    angleRef.current = 0;
    showingBack.current = false;
  }, []);

  /* ---------------- 组织一次翻页：抽走中间那张纸 ---------------- */

  const buildTurn = useCallback(
    (dir) => {
      const cur = pageRef.current;
      const A = slotStart(cur);
      const B = A + dir * perSlot;
      if (B < 1 || B > (numPages || 1)) return null;

      const lo = Math.min(A, B);
      // 被翻的那张纸：正面是低槽的右页，背面是它的下一页
      const front = lo + perSlot - 1;
      const back = perSlot > 1 ? lo + perSlot : null;

      // 纸抽走后垫在底下的：对开时是「低槽左页 + 高槽右页」，单页时是下一页
      const base = perSlot > 1 ? [lo, lo + perSlot * 2 - 1] : [front + 1];

      return { dir, from: cur, to: B, sheet: { front, back }, base };
    },
    [numPages, perSlot, slotStart],
  );

  const go = useCallback(
    (target) => {
      if (turnRef.current) return;
      const cur = pageRef.current;
      const next = Math.min(Math.max(1, target), numPages || 1);
      if (slotStart(next) === slotStart(cur)) {
        onCommit?.(next); // 同一屏，只挪页码不翻纸
        return;
      }
      if (Math.abs(slotStart(next) - slotStart(cur)) === perSlot) {
        const t = buildTurn(next > cur ? 1 : -1);
        if (t) {
          startTurn(t);
          return;
        }
      }
      reset();
      onCommit?.(next);
    },
    [buildTurn, numPages, onCommit, perSlot, reset, slotStart, startTurn],
  );

  useImperativeHandle(ref, () => ({ go, turn: (dir) => !turnRef.current && startTurn(buildTurn(dir)), reset }), [
    buildTurn,
    go,
    reset,
    startTurn,
  ]);

  /* ---------------- 手势：拖动翻页 / 放大后拖动平移 ---------------- */

  const clampPan = useCallback(
    (x, y) => {
      const maxX = Math.max(0, (bookW - viewportW) / 2);
      const maxY = Math.max(0, (bookH - viewportH) / 2);
      return {
        x: Math.min(maxX, Math.max(-maxX, x)),
        y: Math.min(maxY, Math.max(-maxY, y)),
      };
    },
    [bookH, bookW, viewportH, viewportW],
  );

  const onPointerDown = (e) => {
    if (e.pointerType === 'mouse' && e.button !== 0) return;
    // 鼠标从文字上按下是划词，不抢；从页边空白处拖才是翻页
    if (e.pointerType === 'mouse' && e.target?.closest?.('.textLayer span')) return;
    if (zoom > 1) {
      panRef.current = { x: e.clientX, y: e.clientY, px: pan.x, py: pan.y, id: e.pointerId };
      return;
    }
    if (turnRef.current) return;
    dragRef.current = { x: e.clientX, y: e.clientY, id: e.pointerId, active: false, dir: 0 };
  };

  const onPointerMove = (e) => {
    if (panRef.current && panRef.current.id === e.pointerId) {
      const dx = e.clientX - panRef.current.x;
      const dy = e.clientY - panRef.current.y;
      onPan?.(clampPan(panRef.current.px + dx, panRef.current.py + dy));
      return;
    }
    const d = dragRef.current;
    if (!d || d.id !== e.pointerId) return;
    const dx = e.clientX - d.x;

    if (!d.active) {
      if (Math.abs(dx) < DRAG_THRESHOLD) return;
      const dir = dx < 0 ? 1 : -1;
      const t = buildTurn(dir);
      if (!t) return;
      d.active = true;
      d.dir = dir;
      d.width = Math.max(1, bookW);
      d.lastX = e.clientX;
      d.lastT = performance.now();
      d.vel = 0;
      prepareTurn(t);
      setDragging(true);
      // 立刻按当前位移摆好，否则会先停在 0° 等下一帧
      const ratio = Math.min(1, Math.abs(dx) / d.width);
      angleRef.current = dir > 0 ? -180 * ratio : -180 + 180 * ratio;
      applyFrame(angleRef.current);
      return;
    }

    // 记录手指速度，松手时用来判断"甩"的力度
    const now = performance.now();
    const dt = Math.max(1, now - d.lastT);
    d.vel = (e.clientX - d.lastX) / dt;
    d.lastX = e.clientX;
    d.lastT = now;

    const ratio = Math.min(1, Math.abs(dx) / d.width);
    const a = d.dir > 0 ? -180 * ratio : -180 + 180 * ratio;
    angleRef.current = a;
    applyFrame(a);
  };

  const endDrag = (e) => {
    if (panRef.current && panRef.current.id === e.pointerId) {
      panRef.current = null;
      return;
    }
    const d = dragRef.current;
    if (!d || d.id !== e.pointerId) return;
    dragRef.current = null;
    if (!d.active) return;
    const t = turnRef.current;
    if (!t) return;

    const done = Math.min(1, Math.abs(angleRef.current) / 180);
    // dir>0：角度越大=翻得越多；dir<0：角度越小（越靠近 0）=翻得越多
    const progress = t.dir > 0 ? done : 1 - done;
    // 甩得够快也算数，不必非得拖过 30%；但手指停住不动就不算甩
    const idle = performance.now() - (d.lastT || 0);
    const vel = idle > 110 ? 0 : d.vel || 0;
    const flick = Math.abs(vel) > 0.75 && Math.sign(vel) === -Math.sign(t.dir);
    if (progress > COMMIT_RATIO || flick) {
      animTo(t, angleRef.current, t.dir > 0 ? -180 : 0, true);
    } else {
      animTo(t, angleRef.current, t.dir > 0 ? 0 : -180, false);
    }
  };

  /* ---------------- 滚轮翻页 ---------------- */
  useEffect(() => {
    const el = viewportRef.current;
    if (!el) return;
    const onWheel = (e) => {
      if (Math.abs(e.deltaX) > Math.abs(e.deltaY)) return;
      e.preventDefault();
      if (turnRef.current) return;
      if (Date.now() < wheelLock.current) return;
      wheelAcc.current += e.deltaY;
      if (Math.abs(wheelAcc.current) < 45) return;
      const dir = Math.sign(wheelAcc.current);
      wheelAcc.current = 0;
      wheelLock.current = Date.now() + 520;
      startTurn(buildTurn(dir));
    };
    el.addEventListener('wheel', onWheel, { passive: false });
    return () => el.removeEventListener('wheel', onWheel);
  }, [buildTurn, startTurn]);

  // 换书 / 换单双页时复位，避免残留半张纸
  useEffect(() => {
    reset();
  }, [doc, perSlot, reset]);

  /* 背面画布可能晚一拍才渲染好：翻起来一点后补拍一次 */
  useEffect(() => {
    if (!turn || !wantBack.current) return;
    const n = wantBack.current;
    const id = setTimeout(() => {
      const url = snapshot(n, true);
      if (!url) return;
      wantBack.current = null;
      texRef.current = { ...texRef.current, back: url };
      setTex((t) => ({ ...t, back: url }));
    }, 60);
    return () => clearTimeout(id);
  }, [turn, snapshot]);

  /* ---------------- 渲染 ---------------- */

  // 预渲染左右邻居：翻页要拿它们的画布当贴图，提前画好才不会开天窗
  const preload = useMemo(() => {
    const A = slotStart(page);
    const cand = perSlot > 1 ? [A - 1, A + 2] : [A - 1, A + 1];
    return cand.filter(inRange);
  }, [page, perSlot, inRange, slotStart]);

  const pageOf = (n) =>
    inRange(n) ? (
      <PdfPage
        pdf={doc}
        pageNum={n}
        scale={scale}
        size={sizes[n] || baseSize}
        highlights={highlightsByPage?.get(n)}
        active
        onText={onText}
        onSize={onSize}
      />
    ) : (
      <div className="page-blank" style={{ width: pageW, height: pageH }} />
    );

  const layered = (pages, keyPrefix) =>
    pages.map((n, k) => (
      <div
        key={`${keyPrefix}-${k}`}
        style={{ position: 'absolute', top: 0, left: k * (pageW + SPREAD_GAP), width: pageW, height: pageH }}
      >
        {pageOf(n)}
      </div>
    ));

  const basePages = turn ? turn.base : viewPages(page);
  const sw = pageW / SEG;

  return (
    <div
      className={`book-viewport ${zoom > 1 ? 'is-zoom' : ''} ${dragging ? 'is-drag' : ''}`}
      ref={viewportRef}
      onPointerDown={onPointerDown}
      onPointerMove={onPointerMove}
      onPointerUp={endDrag}
      onPointerCancel={endDrag}
      style={{
        touchAction: zoom > 1 ? 'none' : 'pan-y',
        cursor: zoom > 1 ? 'grab' : undefined,
        // 透视强度跟着书的大小走：小屏太远会显得平，大屏太近会扭曲
        perspective: `${Math.max(1100, Math.round(bookW * 1.7))}px`,
      }}
    >
      <div
        className="book"
        style={{
          width: bookW,
          height: bookH,
          transform: `translate3d(${pan.x}px, ${pan.y}px, 0)`,
        }}
      >
        {/* 纸抽走后垫在底下的那一层 */}
        <div className="book-layer">{layered(basePages, 'base')}</div>

        {perSlot > 1 && <div className="book-spine" />}

        {turn && (
          <>
            {/* 纸投在底下的影子：从书脊铺到自由边 */}
            <div className="leaf-cast" ref={castRef} style={{ height: pageH }} />

            <div className="leaf" ref={leafEl} style={{ left: leafLeft, width: pageW, height: pageH }}>
              {!tex.front ? (
                // 截图失败时退回平面渲染，至少不会开天窗
                <div className="leaf-face">{layered([turn.sheet.front], 'flat')}</div>
              ) : (
                Array.from({ length: SEG }, (_, i) => (
                  <div
                    key={i}
                    className="bk-seg"
                    ref={(el) => {
                      strips.current[i] = el;
                    }}
                    style={{
                      width: sw + 3,
                      height: pageH,
                      backgroundImage: `url(${tex.front})`,
                      backgroundSize: `${pageW}px ${pageH}px`,
                      backgroundPosition: `${-(i * sw)}px 0`,
                    }}
                  >
                    <i
                      className="bk-seg-shade"
                      ref={(el) => {
                        shadeRefs.current[i] = el;
                      }}
                    />
                    {i === SEG - 1 && <i className="bk-seg-edge" ref={edgeRef} />}
                    {i === SEG - 1 && <i className="bk-seg-edge" ref={edgeRef} />}
                  </div>
                ))
              )}
            </div>
          </>
        )}

        {/* 离屏预渲染，只为了提前拿到邻居页的画布 */}
        {preload.length > 0 && (
          <div className="book-preload" aria-hidden="true">
            {layered(preload, 'pre')}
          </div>
        )}
      </div>
    </div>
  );
});

export default BookFlip;
