// 随包分发的内置书目（安卓版没有文件系统扫描，这里写死元数据）
// 新增书：把 PDF 放进 books/，在下面加一条，然后 npm run build && npx cap sync
export const BUILTIN_BOOKS = [
  { id: 'Capital-Volume-I', file: 'Capital-Volume-I.pdf', title: 'Capital Volume I', pages: 547 },
  { id: 'Capital-Volume-II', file: 'Capital-Volume-II.pdf', title: 'Capital Volume II', pages: 319 },
  { id: 'Capital-Volume-III', file: 'Capital-Volume-III.pdf', title: 'Capital Volume III', pages: 645 },
];
