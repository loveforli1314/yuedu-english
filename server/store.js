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
      updatedAt: saved.updatedAt || null,
    };
  });
}

export function saveBookMeta(id, patch) {
  const meta = read('books', {});
  meta[id] = { ...(meta[id] || {}), ...patch, updatedAt: new Date().toISOString() };
  write('books', meta);
}
