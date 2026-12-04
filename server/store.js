import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
export const DATA_DIR = path.join(ROOT, 'data');
export const BOOKS_DIR = path.join(ROOT, 'books');

if (!fs.existsSync(DATA_DIR)) fs.mkdirSync(DATA_DIR, { recursive: true });
if (!fs.existsSync(BOOKS_DIR)) fs.mkdirSync(BOOKS_DIR, { recursive: true });

function file(name) {
  return path.join(DATA_DIR, name + '.json');
}

export function read(name, fallback) {
  try {
    const raw = fs.readFileSync(file(name), 'utf8');
    return JSON.parse(raw);
  } catch {
    return fallback;
  }
}

export function write(name, value) {
  const tmp = file(name) + '.tmp';
  fs.writeFileSync(tmp, JSON.stringify(value, null, 2), 'utf8');
  fs.renameSync(tmp, file(name));
}

export const DEFAULT_SETTINGS = {
  apiKey: '',
  baseUrl: 'https://api.deepseek.com',
  model: 'deepseek-chat',
  dailyMinutes: 30,
  targetWordsPerDay: 8,
  readerName: '同学',
};

export function getSettings() {
  return { ...DEFAULT_SETTINGS, ...read('settings', {}) };
}

/** 扫描 books 目录，返回带阅读进度的书目 */
export function listBooks() {
  const files = fs.readdirSync(BOOKS_DIR).filter((f) => f.toLowerCase().endsWith('.pdf'));
  const meta = read('books', {});
  return files.map((f) => {
    const id = f.replace(/\.pdf$/i, '');
    const st = fs.statSync(path.join(BOOKS_DIR, f));
    const saved = meta[id] || {};
    return {
      id,
      file: f,
      title: saved.title || id.replace(/[-_]/g, ' '),
      pages: saved.pages || 0,
      lastPage: saved.lastPage || 1,
      size: st.size,
      // 只有从界面导入的书才允许在应用里删除，手动丢进 books/ 的不归应用管
      imported: Boolean(saved.imported),
      updatedAt: saved.updatedAt || null,
    };
  });
}

export function saveBookMeta(id, patch) {
  const meta = read('books', {});
  meta[id] = { ...(meta[id] || {}), ...patch, updatedAt: new Date().toISOString() };
  write('books', meta);
}

/** 文件名去掉危险字符，保留可读的书名 */
function safeStem(name) {
  const stem = String(name || '')
    .replace(/\.pdf$/i, '')
    .replace(/[\\/:*?"<>|\u0000-\u001f]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .replace(/^\.+/, '')
    .slice(0, 80);
  return stem || 'book';
}

/**
 * 把上传的 PDF 落到 books/，重名自动加序号。
 * 先写临时文件再 rename：中途失败不会留下半本书被当成正常书目扫出来。
 */
export function importBookBuffer(buffer, originalName, meta = {}) {
  const stem = safeStem(originalName);
  let base = stem;
  let i = 2;
  while (fs.existsSync(path.join(BOOKS_DIR, base + '.pdf'))) base = `${stem} (${i++})`;
  const file = base + '.pdf';
  const tmp = path.join(DATA_DIR, `.upload-${Date.now()}.tmp`);
  fs.writeFileSync(tmp, buffer);
  fs.renameSync(tmp, path.join(BOOKS_DIR, file));
  const saved = {
    // 重名加了序号，书名也跟着走，否则下拉框里会出现两条一模一样的
    title: String(meta.title || base).slice(0, 120),
    pages: Number(meta.pages) || 0,
    imported: true,
    size: buffer.length,
  };
  saveBookMeta(base, saved);
  return { id: base, file, ...saved, lastPage: 1 };
}

/** 删除导入的书（连同元数据）；返回 false 表示这书不是导入来的 */
export function deleteImportedBook(id) {
  const book = listBooks().find((b) => b.id === id);
  if (!book || !book.imported) return false;
  const target = path.join(BOOKS_DIR, book.file);
  if (fs.existsSync(target)) fs.unlinkSync(target);
  const meta = read('books', {});
  delete meta[id];
  write('books', meta);
  return true;
}
