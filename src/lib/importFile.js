/**
 * 从「用户选的文件」到「书架上一本书」。
 *
 * 两端的落地方式不同，但对调用方是同一个 API：
 *   桌面端 → 二进制 POST 给本地 Node，落盘到 books/
 *   安卓端 → 存进 IndexedDB（见 bookStore.js）
 * 页数在这里先用 pdf.js 数一遍，这样书架上不用打开就能显示总页数；
 * 数不出来（文件怪、内存紧）也不拦着导入，打开时 Reader 会再算。
 */
import * as pdfjsLib from 'pdfjs-dist';
import { api } from './api.js';

const MAX_MB = 300;

const isPdf = (file) => /\.pdf$/i.test(file.name || '') || /pdf/i.test(file.type || '');

function hasPdfMagic(bytes) {
  if (bytes.length < 5) return false;
  return String.fromCharCode(bytes[0], bytes[1], bytes[2], bytes[3], bytes[4]) === '%PDF-';
}

/** 数页数。传进去的 buffer 会被 pdf.js 转移（detach），所以调用方要给副本 */
async function countPages(data) {
  const task = pdfjsLib.getDocument({
    data,
    cMapUrl: '/cmaps/',
    cMapPacked: true,
    standardFontDataUrl: '/standard_fonts/',
  });
  try {
    const doc = await task.promise;
    const n = doc.numPages;
    return n;
  } finally {
    task.destroy?.();
  }
}

/**
 * 导入单个 PDF。返回书架上的书对象。
 * @param {{name:string, type:string, size:number, arrayBuffer:()=>Promise<ArrayBuffer>}} file
 */
export async function importPdfFile(file, onStep) {
  const name = file.name || 'book.pdf';
  if (!isPdf(file)) throw new Error(`「${name}」不是 PDF`);
  if (file.size > MAX_MB * 1024 * 1024) {
    throw new Error(`「${name}」有 ${Math.round(file.size / 1048576)} MB，超过 ${MAX_MB} MB 上限`);
  }

  onStep?.('正在读取文件…');
  const bytes = new Uint8Array(await file.arrayBuffer());
  if (!hasPdfMagic(bytes)) throw new Error(`「${name}」不是有效的 PDF，可能已损坏`);

  onStep?.('正在数页数…');
  let pages = 0;
  try {
    // slice 一份副本给 pdf.js：它会把 buffer 移交给 worker，原数组还要拿去上传
    pages = await countPages(bytes.slice());
  } catch {
    /* 数不出来就交给 Reader */
  }

  onStep?.('正在保存…');
  const res = await api.importBook({ name, pages, bytes });
  return res.book;
}

/** 过滤出选中的 PDF，非 PDF 单独报出来 */
export function splitFiles(fileList) {
  const all = Array.from(fileList || []);
  const pdfs = all.filter(isPdf);
  const others = all.filter((f) => !isPdf(f)).map((f) => f.name || '未知文件');
  return { pdfs, others };
}
