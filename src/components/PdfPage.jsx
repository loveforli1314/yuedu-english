import { memo, useEffect, useRef, useState } from 'react';
import * as pdfjsLib from 'pdfjs-dist';

/**
 * 单页渲染。
 *
 * 渲染结果（画布 + 文本层坐标）按「页码@缩放」缓存，翻页时同一页被
 * 重新挂载就能瞬间出图 —— 否则每次换层都会闪一下空白，翻页看起来就不连贯。
 * 缓存只留最近若干页，避免一直涨内存。
 */

const cache = new Map();
const CACHE_MAX = 12;

const remember = (key, rec) => {
  cache.delete(key);
  cache.set(key, rec);
  while (cache.size > CACHE_MAX) cache.delete(cache.keys().next().value);
};

function PdfPage({ pdf, pageNum, scale, size, highlights, active, onText, onSize }) {
  const hostRef = useRef(null);
  const layerRef = useRef(null);
  const token = useRef(0);
  const [ready, setReady] = useState(false);

  const key = `${pageNum}@${scale}`;
  const hit = cache.get(key);

  /** 把缓存的文本层坐标重新铺成 span */
  const buildText = (recs) => {
    const layer = layerRef.current;
    if (!layer) return;
    const frag = document.createDocumentFragment();
    for (const r of recs) {
      const span = document.createElement('span');
      span.textContent = r.s;
      span.style.left = r.l;
      span.style.top = r.t;
      span.style.fontSize = r.f;
      if (r.sx) span.style.transform = `scaleX(${r.sx})`;
      frag.appendChild(span);
    }
    layer.innerHTML = '';
    layer.appendChild(frag);
  };

  useEffect(() => {
    if (!active || !pdf) return;
    const host = hostRef.current;
    if (!host) return;
    let cancelled = false;
    const id = ++token.current;
    const k = `${pageNum}@${scale}`;
    let task = null;

    // 命中缓存：直接拷一份画布铺上，几乎零等待
    const cached = cache.get(k);
    if (cached) {
      remember(k, cached); // 刷新 LRU 位置
      try {
        const cv = document.createElement('canvas');
        cv.width = cached.canvas.width;
        cv.height = cached.canvas.height;
        cv.style.width = `${cached.cw}px`;
        cv.style.height = `${cached.ch}px`;
        cv.getContext('2d', { alpha: false }).drawImage(cached.canvas, 0, 0);
        host.replaceChildren(cv);
      } catch {
        /* 画布丢了就重渲染 */
      }
      buildText(cached.spans);
      onSize?.(pageNum, cached.bw, cached.bh);
      onText?.(pageNum, cached.text);
      setReady(true);
      return () => {
        cancelled = true;
      };
    }

    setReady(false);

    (async () => {
      const pg = await pdf.getPage(pageNum);
      if (cancelled || id !== token.current) return;
      const viewport = pg.getViewport({ scale });
      const canvas = document.createElement('canvas');
      const dpr = Math.min(window.devicePixelRatio || 1, 2);
      canvas.width = Math.floor(viewport.width * dpr);
      canvas.height = Math.floor(viewport.height * dpr);
      canvas.style.width = `${viewport.width}px`;
      canvas.style.height = `${viewport.height}px`;
      host.replaceChildren(canvas);
      const ctx = canvas.getContext('2d', { alpha: false });
      ctx.fillStyle = '#ffffff';
      ctx.fillRect(0, 0, canvas.width, canvas.height);

      task = pg.render({
        canvasContext: ctx,
        viewport,
        transform: dpr !== 1 ? [dpr, 0, 0, dpr, 0, 0] : null,
      });
      await task.promise;
      if (cancelled || id !== token.current) return;

      const base = pg.getViewport({ scale: 1 });
      onSize?.(pageNum, base.width, base.height);

      const tc = await pg.getTextContent();
      if (cancelled || id !== token.current) return;

      const text = tc.items
        // 行尾补空格，避免上下文拼成 "Chapter 1But because"
        .map((i) => `${i.str}${i.hasEOL ? ' ' : ''}`)
        .join('')
        .replace(/[ \t]+/g, ' ')
        .replace(/\s*\n\s*/g, ' ')
        .trim();
      onText?.(pageNum, text);

      // 先算出每段文字的位置与宽度修正，缓存起来供下次直接复用
      const recs = [];
      const measure = [];
      for (const item of tc.items) {
        if (!item.str) continue;
        const tx = pdfjsLib.Util.transform(viewport.transform, item.transform);
        const fontHeight = Math.hypot(tx[2], tx[3]);
        if (!fontHeight || fontHeight < 0.5) continue;
        const rec = { s: item.str, l: `${tx[4]}px`, t: `${tx[5] - fontHeight}px`, f: `${fontHeight}px`, sx: 0 };
        recs.push(rec);
        if (item.width) measure.push([rec, item.width * viewport.scale]);
      }
      buildText(recs);

      // 让 span 的实际宽度对上 PDF 里的字宽，选中范围才不会错位
      const layer = layerRef.current;
      if (layer) {
        const spans = layer.children;
        for (let i = 0; i < measure.length; i += 1) {
          const [rec, target] = measure[i];
          const span = spans[i];
          if (!span) continue;
          const w = span.getBoundingClientRect().width;
          if (w > 1 && target > 1) {
            const r = target / w;
            if (Math.abs(r - 1) > 0.008) {
              rec.sx = r.toFixed(4);
              span.style.transform = `scaleX(${rec.sx})`;
            }
          }
        }
      }

      setReady(true);
      remember(k, {
        canvas,
        cw: viewport.width,
        ch: viewport.height,
        bw: base.width,
        bh: base.height,
        spans: recs,
        text,
      });
    })().catch((e) => {
      if (!cancelled && e?.name !== 'RenderingCancelledException') setReady(true);
    });

    return () => {
      cancelled = true;
      try {
        task?.cancel();
      } catch {
        /* ignore */
      }
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [active, pdf, pageNum, scale]);

  return (
    <div className="page-slot" data-page={pageNum} style={{ width: size.w * scale, height: size.h * scale }}>
      <div className="page-box" style={{ width: '100%', height: '100%' }}>
        {active && <div className="cv-host" ref={hostRef} />}
        {active && <div className="textLayer" ref={layerRef} />}
        {(highlights || []).map((h) =>
          (h.rects || []).map((r, i) => (
            <div
              key={`${h.id}-${i}`}
              className={`hl ${h.color === 'green' ? 'green' : ''}`}
              style={{
                left: `${r.x * 100}%`,
                top: `${r.y * 100}%`,
                width: `${r.w * 100}%`,
                height: `${r.h * 100}%`,
              }}
            />
          )),
        )}
        {active && !ready && !hit && <div className="loading">载入第 {pageNum} 页…</div>}
      </div>
    </div>
  );
}

export default memo(PdfPage);
