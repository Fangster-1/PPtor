'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { clipboard } = require('electron');

function parseWideList(buf) {
  const out = [];
  let start = 0;
  for (let i = 0; i + 1 < buf.length; i += 2) {
    if (buf[i] === 0 && buf[i + 1] === 0) {
      const chunk = buf.subarray(start, i);
      if (!chunk.length) {
        start = i + 2;
        continue;
      }
      out.push(chunk.toString('utf16le'));
      start = i + 2;
    }
  }
  if (start < buf.length) {
    const tail = buf.subarray(start).toString('utf16le').replace(/\u0000+$/, '');
    if (tail) out.push(tail);
  }
  return out.filter(Boolean);
}

function parseDropFiles(buf) {
  if (buf.length < 20) return [];

  const offset = buf.readUInt32LE(0);
  const wide = buf.readUInt32LE(16) !== 0;
  if (offset <= 0 || offset >= buf.length) return [];

  const body = buf.subarray(offset);
  return wide
    ? parseWideList(body)
    : body
        .toString('latin1')
        .split('\u0000')
        .map((s) => s.trim())
        .filter(Boolean);
}

function fromUriList(text) {
  return String(text)
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter((l) => l.startsWith('file:'))
    .map((l) => {
      try {
        return require('node:url').fileURLToPath(l);
      } catch {
        return '';
      }
    })
    .filter(Boolean);
}

function readClipboardFiles() {
  const attempts = [
    ['FileNameW', parseWideList],
    ['CF_HDROP', parseDropFiles],
    ['FileName', (b) => b.toString('latin1').split('\u0000').map((s) => s.trim()).filter(Boolean)]
  ];

  for (const [format, parser] of attempts) {
    try {
      const buf = clipboard.readBuffer(format);
      if (!buf || !buf.length) continue;
      const files = parser(buf)
        .map((p) => p.replace(/\\+$/, ''))
        .filter((p) => p && fs.existsSync(p) && fs.statSync(p).isFile());
      if (files.length) return { files, source: format };
    } catch {

    }
  }

  try {
    const text = clipboard.readText();
    if (text) {
      const uris = fromUriList(text);
      if (uris.length) return { files: uris, source: 'uri-list' };

      const lines = text
        .split(/\r?\n/)
        .map((l) => l.trim().replace(/^"|"$/g, ''))
        .filter((l) => l && /\.(pdf|md|markdown|txt)$/i.test(l) && fs.existsSync(l));
      if (lines.length) return { files: lines, source: 'text' };
    }
  } catch {

  }

  return { files: [], source: 'none' };
}

function filterPaths(paths, allowedExt) {
  const ok = [];
  const rejected = [];

  for (const p of paths || []) {
    try {
      const abs = path.resolve(p);
      if (!fs.existsSync(abs) || !fs.statSync(abs).isFile()) {
        rejected.push({ path: p, reason: '文件不存在' });
        continue;
      }
      if (allowedExt && !allowedExt.includes(path.extname(abs).toLowerCase())) {
        rejected.push({ path: p, reason: `不支持的格式（需要 ${allowedExt.join(' / ')}）` });
        continue;
      }
      ok.push(abs);
    } catch (err) {
      rejected.push({ path: p, reason: err.message });
    }
  }

  return { files: [...new Set(ok)], rejected };
}

module.exports = { readClipboardFiles, filterPaths };
