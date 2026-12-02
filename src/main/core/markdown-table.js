'use strict';

function splitMarkdownTableRow(row) {
  let source = String(row || '').trim();
  if (source.startsWith('|')) source = source.slice(1);
  if (source.endsWith('|')) {
    let backslashes = 0;
    for (let i = source.length - 2; i >= 0 && source[i] === '\\'; i--) backslashes++;
    if (backslashes % 2 === 0) source = source.slice(0, -1);
  }

  const spans = new Map();
  // 公式和代码里的竖线属于单元格内容。
  for (const match of source.matchAll(/(?<!\\)(\x60+)([^\x60\n]*?)\1|(?<!\\)(\${1,2})(?!\$)([^\n$]+?)(?<!\\)\3(?!\$)/g)) {
    spans.set(match.index, match[0]);
  }
  const cells = [];
  let cell = '';
  for (let i = 0; i < source.length; i++) {
    const span = spans.get(i);
    if (span) {
      cell += span;
      i += span.length - 1;
      continue;
    }
    if (source[i] === '\\') {
      let next = i;
      while (source[next] === '\\') next++;
      const count = next - i;
      if (source[next] === '|') {
        cell += '\\'.repeat(Math.floor(count / 2));
        if (count % 2) {
          cell += '|';
          i = next;
          continue;
        }
        cells.push(cell.trim());
        cell = '';
        i = next;
        continue;
      }
      cell += '\\'.repeat(count);
      i = next - 1;
      continue;
    }
    if (source[i] === '|') {
      cells.push(cell.trim());
      cell = '';
      continue;
    }
    cell += source[i];
  }
  cells.push(cell.trim());
  return cells;
}

function isTableRow(value) {
  const line = String(value || '').trim();
  return line.includes('|') && (line.startsWith('|') || splitMarkdownTableRow(line).length > 1);
}

function isTableStart(line, next) {
  if (!next || !/^[\s|:-]+$/.test(next) || !next.includes('|') || !isTableRow(line)) return false;
  const divider = splitMarkdownTableRow(next);
  return divider.every(cell => /^:?-+:?$/.test(cell)) && splitMarkdownTableRow(line).length === divider.length;
}

module.exports = { splitMarkdownTableRow, isTableRow, isTableStart };
