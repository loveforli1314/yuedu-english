// 构建后把 books/*.pdf 拷进 dist/books，App 内置书就是这么进 APK 的
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const src = path.join(root, 'books');
const dest = path.join(root, 'dist', 'books');

fs.mkdirSync(dest, { recursive: true });
const pdfs = fs.existsSync(src)
  ? fs.readdirSync(src).filter((f) => f.toLowerCase().endsWith('.pdf'))
  : [];

for (const f of pdfs) {
  fs.copyFileSync(path.join(src, f), path.join(dest, f));
}

console.log(`[copy-books] ${pdfs.length} 本 PDF 已复制到 dist/books`);
