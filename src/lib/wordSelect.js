/**
 * 触屏划词用的几何工具。
 *
 * 手机上不用浏览器原生选区 —— 原生选区一出来，安卓就会弹它自己的
 * "复制 / 全选 / 分享" 浮动菜单，把我们自己的工具条盖住，而且没地方关。
 * 所以改成：点住某个词 → 用 Range 自己算范围 → 自己画高亮。
 * Range 不塞进 window.getSelection()，系统就不知道有人在选区，菜单自然不出现。
 */

const WORD = /[A-Za-z0-9\u00C0-\u024F'\u2019-]/;

/** 点下面的文字 span（文本层里每个 span 是一小段文字） */
export function spanAt(x, y) {
  const el = document.elementFromPoint(x, y);
  return el?.closest?.('.textLayer span') || null;
}

/** 用二分找出横坐标 x 落在文本的第几个字符上 */
function offsetAtX(node, x) {
  const len = node.data.length;
  if (!len) return -1;
  const probe = document.createRange();
  let lo = 0;
  let hi = len;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    probe.setStart(node, mid);
    probe.setEnd(node, Math.min(len, mid + 1));
    const b = probe.getBoundingClientRect();
    if (b.left + b.width / 2 < x) lo = mid + 1;
    else hi = mid;
  }
  return Math.min(lo, len - 1);
}

/** 第 offset 个字符所在单词的起止 */
function wordBounds(text, offset) {
  let i = Math.min(Math.max(offset, 0), text.length - 1);
  if (!WORD.test(text[i] || '')) {
    // 点在标点或空白上：先往右找、找不到再往左找
    let r = i;
    while (r < text.length && !WORD.test(text[r])) r += 1;
    if (r < text.length) i = r;
    else {
      let l = i;
      while (l >= 0 && !WORD.test(text[l])) l -= 1;
      if (l < 0) return null;
      i = l;
    }
  }
  let a = i;
  let b = i + 1;
  while (a > 0 && WORD.test(text[a - 1])) a -= 1;
  while (b < text.length && WORD.test(text[b])) b += 1;
  return [a, b];
}

/** (x,y) 处那个单词的 Range；点空处返回 null */
export function wordRangeAt(x, y) {
  const span = spanAt(x, y);
  const node = span?.firstChild;
  if (!node || node.nodeType !== 3) return null;
  const offset = offsetAtX(node, x);
  if (offset < 0) return null;
  const b = wordBounds(node.data, offset);
  if (!b) return null;
  const r = document.createRange();
  r.setStart(node, b[0]);
  r.setEnd(node, b[1]);
  return r;
}

/** 两个单词 Range 之间的整段（用于按住后拖动扩大选区） */
export function unionRange(anchor, other) {
  if (!other) return anchor;
  const u = document.createRange();
  if (other.compareBoundaryPoints(Range.START_TO_START, anchor) >= 0) {
    u.setStart(anchor.startContainer, anchor.startOffset);
    u.setEnd(other.endContainer, other.endOffset);
  } else {
    u.setStart(other.startContainer, other.startOffset);
    u.setEnd(anchor.endContainer, anchor.endOffset);
  }
  return u;
}

/** Range 里的纯文本，清理成一句 */
export function rangeText(range) {
  return String(range)
    .replace(/\s+/g, ' ')
    .trim()
    .replace(/^[^\w"'(]+|[^\w"')]+$/g, '');
}
