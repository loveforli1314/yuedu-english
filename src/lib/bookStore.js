/**
 * 导入的 PDF 存在哪儿。
 *
 * 桌面端有 Node 后端，文件直接落盘到 books/；安卓端没有后端，
 * 只能留在设备上。用 IndexedDB 而不是 localStorage：
 * localStorage 只有 5MB 左右额度，一本书就爆了；IndexedDB 存几十兆没压力，
 * 而且和 localStorage 一样是"卸载应用才清"，不会随缓存被回收。
 */

const DB_NAME = 'yuedu-books';
const STORE = 'pdf';
const VERSION = 1;

let dbPromise = null;

function openDB() {
  if (dbPromise) return dbPromise;
  dbPromise = new Promise((resolve, reject) => {
    if (typeof indexedDB === 'undefined') {
      reject(new Error('这个环境不支持本地书库'));
      return;
    }
    const req = indexedDB.open(DB_NAME, VERSION);
    req.onupgradeneeded = () => {
      const db = req.result;
      if (!db.objectStoreNames.contains(STORE)) db.createObjectStore(STORE);
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error || new Error('打开本地书库失败'));
  });
  return dbPromise;
}

function run(mode, fn) {
  return openDB().then(
    (db) =>
      new Promise((resolve, reject) => {
        const tx = db.transaction(STORE, mode);
        const req = fn(tx.objectStore(STORE));
        tx.oncomplete = () => resolve(req?.result ?? null);
        tx.onerror = () => reject(tx.error);
        tx.onabort = () => reject(tx.error || new Error('书库操作被中止'));
      }),
  );
}

export const putBookBytes = (id, bytes) => run('readwrite', (s) => s.put(bytes, id));

export const getBookBytes = (id) => run('readonly', (s) => s.get(id));

export const deleteBookBytes = (id) => run('readwrite', (s) => s.delete(id));
