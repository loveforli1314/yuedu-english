/**
 * 把 pdf.js 运行时要用的 cMap 与标准字体从 node_modules 同步到 public/。
 *
 * 这些是第三方资源（169 个 cMap + 16 个字体），加起来上百个文件，
 * 不适合塞进仓库，所以不进 git，由这个脚本在 npm install / dev / build 时自动补齐。
 * 缺了它们：中文、日文等 CJK 字形和部分非嵌入字体会渲染不出来。
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const from = path.join(root, 'node_modules', 'pdfjs-dist');
const to = path.join(root, 'public');

const DIRS = ['cmaps', 'standard_fonts'];

const count = (dir) => {
  try {
    return fs.readdirSync(dir).length;
  } catch {
    return 0;
  }
};

if (!fs.existsSync(from)) {
  console.log('[pdfjs-assets] 还没装依赖，跳过');
  process.exit(0);
}

let copied = 0;
for (const name of DIRS) {
  const src = path.join(from, name);
  const dest = path.join(to, name);
  if (!fs.existsSync(src)) continue;
  // 数量一致就当作已经齐了，别每次构建都白拷几百个文件
  if (count(dest) === count(src)) continue;
  fs.rmSync(dest, { recursive: true, force: true });
  fs.cpSync(src, dest, { recursive: true });
  copied += 1;
  console.log(`[pdfjs-assets] ${name} → public/${name}（${count(src)} 个文件）`);
}

if (!copied) console.log('[pdfjs-assets] 已是最新');
