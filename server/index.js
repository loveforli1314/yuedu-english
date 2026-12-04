import express from 'express';
import path from 'node:path';
import fs from 'node:fs';
import { fileURLToPath } from 'node:url';
import { randomUUID } from 'node:crypto';
import { spawn } from 'node:child_process';
import { read, write, getSettings, DEFAULT_SETTINGS, listBooks, saveBookMeta, importBookBuffer, deleteImportedBook, BOOKS_DIR } from './store.js';
import { lookup, planMessages, organizeMessages, chatStream, chat } from './ai.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const PORT = Number(process.env.PORT || 5178);
const app = express();
app.use(express.json({ limit: '2mb' }));

const todayKey = () => new Date().toISOString().slice(0, 10);
const DAY = 86400000;

/* ---------------- 状态 ---------------- */

app.get('/api/state', (req, res) => {
  const settings = getSettings();
  const words = read('words', []);
  const now = Date.now();
  const weekAgo = now - 7 * DAY;
  res.json({
    settings: { ...settings, apiKey: '', hasKey: Boolean(settings.apiKey) },
    books: listBooks(),
    words,
    highlights: read('highlights', []),
    plans: read('plans', []),
    stats: {
      totalWords: words.length,
      mastered: words.filter((w) => w.mastered).length,
      dueToday: words.filter((w) => !w.mastered && new Date(w.due).getTime() <= now).length,
      weekAdded: words.filter((w) => new Date(w.createdAt).getTime() >= weekAgo).length,
    },
  });
});

app.post('/api/settings', (req, res) => {
  const current = getSettings();
  const next = { ...current };
  for (const k of Object.keys(DEFAULT_SETTINGS)) {
    if (req.body[k] !== undefined) next[k] = req.body[k];
  }
  if (next.apiKey) next.apiKey = String(next.apiKey).trim();
  write('settings', next);
  res.json({ ok: true, settings: { ...next, apiKey: '', hasKey: Boolean(next.apiKey) } });
});

app.post('/api/ai/test', async (req, res) => {
  try {
    const text = await chat(
      [
        { role: 'system', content: '你是一个测试助手。' },
        { role: 'user', content: '只回复两个字：正常' },
      ],
      { temperature: 0, maxTokens: 16 },
    );
    res.json({ ok: true, reply: text.trim() });
  } catch (err) {
    res.status(400).json({ ok: false, message: err.message, code: err.code });
  }
});

/* ---------------- 书目 / 进度 ---------------- */

/**
 * 导入 PDF：前端把文件当二进制原样 POST 过来。
 * 用 express.raw 而不是 multipart，省掉一个依赖；文件名走 header，
 * 中文名先 encodeURIComponent，否则 header 里的原始字节会被当成 latin1 搞乱。
 */
app.post(
  '/api/books/import',
  express.raw({ type: ['application/pdf', 'application/octet-stream'], limit: '300mb' }),
  (req, res) => {
    const buf = Buffer.isBuffer(req.body) ? req.body : null;
    if (!buf || !buf.length) {
      return res.status(400).json({ ok: false, message: '没有收到文件内容' });
    }
    // %PDF- 的魔数：靠 Content-Type 判断不可靠，直接看文件头
    if (buf.slice(0, 5).toString('latin1') !== '%PDF-') {
      return res.status(400).json({ ok: false, message: '这个文件不是 PDF' });
    }
    try {
      let name = 'book.pdf';
      const raw = req.get('x-file-name');
      if (raw) {
        try {
          name = decodeURIComponent(raw);
        } catch {
          name = raw;
        }
      }
      const pages = Number(req.get('x-book-pages')) || 0;
      const book = importBookBuffer(buf, name, { pages });
      res.json({ ok: true, book });
    } catch (err) {
      res.status(500).json({ ok: false, message: `保存失败：${err.message}` });
    }
  },
);

app.delete('/api/books/:id', (req, res) => {
  const book = listBooks().find((b) => b.id === req.params.id);
  if (!book) return res.status(404).json({ ok: false, message: '这本书不在书架上' });
  if (!book.imported) {
    return res.status(400).json({ ok: false, message: '内置书请直接在 books 文件夹里删' });
  }
  try {
    deleteImportedBook(book.id);
    res.json({ ok: true });
  } catch (err) {
    res.status(500).json({ ok: false, message: `删除失败：${err.message}` });
  }
});

app.post('/api/progress', (req, res) => {
  const { bookId, page, pages } = req.body || {};
  if (!bookId) return res.status(400).json({ error: 'bookId required' });
  saveBookMeta(bookId, {
    ...(page ? { lastPage: Number(page) } : {}),
    ...(pages ? { pages: Number(pages) } : {}),
  });
  res.json({ ok: true });
});

/* ---------------- 单词本 ---------------- */

app.post('/api/words', (req, res) => {
  const words = read('words', []);
  const payload = req.body || {};
  const term = String(payload.term || '').trim();
  if (!term) return res.status(400).json({ error: 'term required' });
  const exist = words.find((w) => w.term.toLowerCase() === term.toLowerCase());
  if (exist) {
    // 只是又遇到一次：累加出现次数与上下文
    exist.seen = (exist.seen || 1) + 1;
    exist.lastSeen = new Date().toISOString();
    write('words', words);
    return res.json({ ok: true, duplicate: true, word: exist });
  }
  const word = {
    id: randomUUID(),
    term,
    phonetic: payload.phonetic || '',
    pos: payload.pos || '',
    meaning: payload.meaning || '',
    literal: payload.literal || '',
    example: payload.example || '',
    exampleZh: payload.exampleZh || '',
    collocations: payload.collocations || '',
    context: payload.context || '',
    bookId: payload.bookId || '',
    bookTitle: payload.bookTitle || '',
    page: payload.page || 1,
    createdAt: new Date().toISOString(),
    lastSeen: new Date().toISOString(),
    seen: 1,
    interval: 0,
    ease: 2.5,
    reviews: 0,
    due: new Date().toISOString(),
    mastered: false,
  };
  words.unshift(word);
  write('words', words);
  res.json({ ok: true, word });
});

app.patch('/api/words/:id', (req, res) => {
  const words = read('words', []);
  const idx = words.findIndex((w) => w.id === req.params.id);
  if (idx < 0) return res.status(404).json({ error: 'not found' });
  const allowed = ['term', 'phonetic', 'pos', 'meaning', 'literal', 'example', 'exampleZh', 'collocations', 'context', 'mastered'];
  for (const k of allowed) if (req.body[k] !== undefined) words[idx][k] = req.body[k];
  write('words', words);
  res.json({ ok: true, word: words[idx] });
});

app.delete('/api/words/:id', (req, res) => {
  const words = read('words', []).filter((w) => w.id !== req.params.id);
  write('words', words);
  write('highlights', read('highlights', []).filter((h) => h.wordId !== req.params.id));
  res.json({ ok: true });
});

/** 间隔重复：grade 1=忘了 3=模糊 5=认识 */
app.post('/api/words/:id/review', (req, res) => {
  const words = read('words', []);
  const w = words.find((x) => x.id === req.params.id);
  if (!w) return res.status(404).json({ error: 'not found' });
  const grade = Number(req.body.grade) || 3;
  let ease = w.ease || 2.5;
  let interval = w.interval || 0;
  if (grade <= 1) {
    ease = Math.max(1.3, ease - 0.25);
    interval = 1;
  } else if (grade === 3) {
    interval = interval < 1 ? 1 : Math.round(interval * 1.6);
  } else {
    ease = Math.min(3.0, ease + 0.1);
    interval = interval < 1 ? 2 : Math.round(interval * ease);
  }
  w.ease = Number(ease.toFixed(2));
  w.interval = Math.min(180, interval);
  w.reviews = (w.reviews || 0) + 1;
  w.lastReviewed = new Date().toISOString();
  w.due = new Date(Date.now() + w.interval * DAY).toISOString();
  w.mastered = w.interval >= 21;
  write('words', words);
  res.json({ ok: true, word: w });
});

/* ---------------- 高亮 ---------------- */

app.post('/api/highlights', (req, res) => {
  const list = read('highlights', []);
  const h = {
    id: randomUUID(),
    bookId: req.body.bookId,
    page: Number(req.body.page) || 1,
    rects: req.body.rects || [],
    text: req.body.text || '',
    wordId: req.body.wordId || null,
    color: req.body.color || 'amber',
    createdAt: new Date().toISOString(),
  };
  list.push(h);
  write('highlights', list);
  res.json({ ok: true, highlight: h });
});

app.delete('/api/highlights/:id', (req, res) => {
  write('highlights', read('highlights', []).filter((h) => h.id !== req.params.id));
  res.json({ ok: true });
});

/* ---------------- 计划 ---------------- */

app.post('/api/plans', (req, res) => {
  const plans = read('plans', []);
  const p = {
    id: randomUUID(),
    title: req.body.title || `学习计划 ${todayKey()}`,
    markdown: req.body.markdown || '',
    tasks: req.body.tasks || [],
    createdAt: new Date().toISOString(),
  };
  plans.unshift(p);
  write('plans', plans);
  res.json({ ok: true, plan: p });
});

app.patch('/api/plans/:id', (req, res) => {
  const plans = read('plans', []);
  const p = plans.find((x) => x.id === req.params.id);
  if (!p) return res.status(404).json({ error: 'not found' });
  if (req.body.tasks) p.tasks = req.body.tasks;
  if (req.body.title) p.title = req.body.title;
  write('plans', plans);
  res.json({ ok: true, plan: p });
});

app.delete('/api/plans/:id', (req, res) => {
  write('plans', read('plans', []).filter((p) => p.id !== req.params.id));
  res.json({ ok: true });
});

/* ---------------- AI：划词解析（SSE，边解析边推） ---------------- */

app.post('/api/ai/lookup', async (req, res) => {
  const { term, context, bookTitle } = req.body || {};
  if (!term) return res.status(400).json({ error: 'term required' });

  res.setHeader('Content-Type', 'text/event-stream; charset=utf-8');
  res.setHeader('Cache-Control', 'no-cache, no-transform');
  res.setHeader('Connection', 'keep-alive');
  res.setHeader('X-Accel-Buffering', 'no');
  res.flushHeaders?.();

  let gone = false;
  // 注意监听 res 而不是 req：Node 16+ 里 req 的 'close' 在请求体读完后就会触发，
  // 挂错对象会让第一次 send 就被当成"客户端已断开"，前端什么也收不到
  res.on('close', () => {
    gone = true;
  });
  const send = (obj) => {
    if (gone || res.writableEnded) return;
    try {
      res.write(`data: ${JSON.stringify(obj)}\n\n`);
    } catch {
      gone = true;
    }
  };

  try {
    // onCore 会在第一个字段写完时就被调用，用户这时已经能读到释义了
    await lookup({
      term,
      context,
      bookTitle,
      onCore: (fields) => send({ type: 'core', fields }),
      onExtra: (fields) => send({ type: 'extra', fields }),
    });
    send({ type: 'done' });
  } catch (err) {
    send({ type: 'error', message: err.message, code: err.code });
  }
  send({ type: 'end' });
  res.end();
});

/* ---------------- AI：流式（计划 / 整理） ---------------- */

async function streamRoute(req, res, messages) {
  res.setHeader('Content-Type', 'text/event-stream; charset=utf-8');
  res.setHeader('Cache-Control', 'no-cache, no-transform');
  res.setHeader('Connection', 'keep-alive');
  res.flushHeaders?.();
  try {
    for await (const chunk of chatStream(messages)) {
      res.write(`data: ${JSON.stringify({ delta: chunk })}\n\n`);
    }
    res.write('data: [DONE]\n\n');
  } catch (err) {
    res.write(`data: ${JSON.stringify({ error: err.message, code: err.code })}\n\n`);
    res.write('data: [DONE]\n\n');
  }
  res.end();
}

app.post('/api/ai/plan', async (req, res) => {
  const words = read('words', []);
  const books = listBooks();
  const book = books.find((b) => b.id === req.body.bookId) || books[0] || { title: 'Capital', pages: 0, lastPage: 1 };
  const now = Date.now();
  const totalPages = Number(req.body.totalPages) || book.pages || 0;
  const currentPage = Number(req.body.currentPage) || book.lastPage || 1;
  const stats = {
    bookTitle: book.title,
    totalPages,
    currentPage,
    percent: totalPages ? Math.round((currentPage / totalPages) * 100) : 0,
    totalWords: words.length,
    mastered: words.filter((w) => w.mastered).length,
    dueToday: words.filter((w) => !w.mastered && new Date(w.due).getTime() <= now).length,
    weekAdded: words.filter((w) => new Date(w.createdAt).getTime() >= now - 7 * DAY).length,
    dailyMinutes: req.body.dailyMinutes || getSettings().dailyMinutes || 30,
    goal: req.body.goal || '',
    note: req.body.note || '',
  };
  await streamRoute(req, res, planMessages(stats));
});

app.post('/api/ai/organize', async (req, res) => {
  let words = read('words', []);
  if (req.body.bookId) words = words.filter((w) => !w.bookId || w.bookId === req.body.bookId);
  if (!words.length) {
    res.setHeader('Content-Type', 'text/event-stream; charset=utf-8');
    res.write(`data: ${JSON.stringify({ error: '单词本还是空的，先读几页收几个词吧。' })}\n\n`);
    res.write('data: [DONE]\n\n');
    return res.end();
  }
  await streamRoute(req, res, organizeMessages(words));
});

/* ---------------- 静态资源 ---------------- */

app.use('/books', express.static(BOOKS_DIR, { maxAge: '1h', acceptRanges: true }));
const DIST = path.join(ROOT, 'dist');
if (fs.existsSync(DIST)) {
  app.use(
    express.static(DIST, {
      maxAge: '7d',
      setHeaders: (res, filePath) => {
        if (filePath.endsWith('.html')) res.setHeader('Cache-Control', 'no-cache');
      },
    }),
  );
  app.get('/{*splat}', (req, res, next) => {
    if (req.path.startsWith('/api/')) return next();
    res.sendFile(path.join(DIST, 'index.html'));
  });
} else {
  app.get('/', (req, res) =>
    res
      .status(200)
      .send('<h3>还没有构建前端。请运行 <code>npm run build</code> 后刷新。</h3>'),
  );
}

app.listen(PORT, '127.0.0.1', () => {
  console.log(`\n  悦读英语 已启动 → http://127.0.0.1:${PORT}\n`);
  if (process.argv.includes('--open')) {
    const url = `http://127.0.0.1:${PORT}`;
    setTimeout(() => {
      try {
        const cmd =
          process.platform === 'win32'
            ? ['cmd.exe', ['/c', 'start', '', url]]
            : process.platform === 'darwin'
              ? ['open', [url]]
              : ['xdg-open', [url]];
        spawn(cmd[0], cmd[1], { detached: true, stdio: 'ignore' }).unref();
      } catch {
        /* 打不开浏览器就让用户手动访问 */
      }
    }, 500);
  }
});
