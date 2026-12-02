'use strict';

const CJK_RE = /[\u3400-\u4DBF\u4E00-\u9FFF\uF900-\uFAFF\u3040-\u30FF\uAC00-\uD7AF]/;
const LATIN_RE = /[A-Za-z]/;

function analyze(text) {
  const s = String(text || '');
  let cjk = 0;
  let latin = 0;

  for (const ch of s) {
    if (CJK_RE.test(ch)) cjk += 1;
    else if (LATIN_RE.test(ch)) latin += 1;
  }

  const total = cjk + latin;
  return {
    cjk,
    latin,
    total,
    cjkRatio: total ? cjk / total : 0,
    latinRatio: total ? latin / total : 0
  };
}

function detectEnglishPaper(markdown) {
  const text = String(markdown || '');
  const { cjk, latin, cjkRatio, latinRatio, total } = analyze(text);

  const ja = (text.match(/[\u3040-\u309f\u30a0-\u30ff]/g) || []).length;
  const ko = (text.match(/[\uac00-\ud7af]/g) || []).length;

  if (total < 80) {
    return { isEnglish: true, cjkRatio, latinRatio, reason: '文本过短，按英文处理' };
  }

  if (ko > 50) {
    return { isEnglish: false, cjkRatio, latinRatio, reason: `检测到韩文字符约 ${ko} 个，疑似韩文文献` };
  }
  if (ja > 50) {
    return { isEnglish: false, cjkRatio, latinRatio, reason: `检测到日文假名约 ${ja} 个，疑似日文文献` };
  }

  let votes = 0;
  if (text.length > 20000) {
    const parts = [text.slice(0, 8000), text.slice(Math.floor(text.length / 2) - 4000, Math.floor(text.length / 2) + 4000), text.slice(-8000)];
    for (const p of parts) {
      const a = analyze(p);
      if (a.cjkRatio >= 0.25 || a.cjk > 300) votes++;
    }
    if (votes >= 2) {
      return { isEnglish: false, cjkRatio, latinRatio, reason: `多段抽样均含较多中文（${votes}/3 段），疑似中文文献` };
    }
  }

  if (cjkRatio >= 0.25 || cjk > 800) {
    return {
      isEnglish: false,
      cjkRatio,
      latinRatio,
      reason: `中文字符占比 ${(cjkRatio * 100).toFixed(0)}%，看起来已经是中文文献`
    };
  }

  if (latinRatio >= 0.6) {

    return { isEnglish: true, cjkRatio, latinRatio, reason: '以拉丁字母正文为主（英文或其它欧洲语言），按英文通道处理' };
  }

  return {
    isEnglish: latin > cjk * 2,
    cjkRatio,
    latinRatio,
    reason: '文本构成不明确，按主要字符集判断'
  };
}

const ILLEGAL_FILENAME_RE = /[\\/:*?"<>|\u0000-\u001f]/g;

const RESERVED = new Set([
  'CON', 'PRN', 'AUX', 'NUL',
  'COM1', 'COM2', 'COM3', 'COM4', 'COM5', 'COM6', 'COM7', 'COM8', 'COM9',
  'LPT1', 'LPT2', 'LPT3', 'LPT4', 'LPT5', 'LPT6', 'LPT7', 'LPT8', 'LPT9'
]);

function safeFileName(raw, maxLen = 80) {
  let s = String(raw || '').trim();

  s = s
    .replace(/^#+\s*/, '')
    .replace(/[*_`~]/g, '')
    .replace(/^["'「『]+|["'」』]+$/g, '')
    .trim();

  s = s.replace(ILLEGAL_FILENAME_RE, ' ').replace(/\s+/g, ' ').trim();

  s = s.replace(/[\s.。．，,、；;：:！!？?]+$/g, '').trim();

  if (RESERVED.has(s.toUpperCase())) s = `${s}_`;

  if (s.length > maxLen) s = s.slice(0, maxLen).trim();

  return s;
}

function extractTitle(translatedMarkdown, fallback = '') {
  const text = String(translatedMarkdown || '');

  const headings = [...text.matchAll(/^\s*#\s+(.+)$/gm)];
  for (const h1 of headings) {
    if (headings.length > 1 && /\b(?:international conference|proceedings of)\b|国际会议|会议论文集/i.test(h1[1])) continue;
    const t = safeFileName(h1[1]);
    if (t) return t;
  }

  const anyHeading = text.match(/^\s*#{2,6}\s+(.+)$/m);
  if (anyHeading) {
    const t = safeFileName(anyHeading[1]);
    if (t) return t;
  }

  for (const line of text.split(/\r?\n/)) {
    const t = line.trim();
    if (!t) continue;
    if (/^[-=*>|`]/.test(t)) continue;
    if (/^!\[/.test(t)) continue;

    if (/[。！？.!?]$/.test(t)) break;

    const cleaned = safeFileName(t).slice(0, 60);
    if (cleaned.length >= 4) return cleaned;
    break;
  }

  return safeFileName(fallback) || '未命名论文';
}

function uniqueDirName(dir, name) {
  const fs = require('node:fs');
  const path = require('node:path');

  let candidate = name;
  let i = 2;
  while (fs.existsSync(path.join(dir, candidate))) {
    candidate = `${name} (${i})`;
    i += 1;
    if (i > 999) break;
  }
  return candidate;
}

function uniqueBaseName(dir, name, exts = ['.md', '.html', '.pdf', '.docx']) {
  const fs = require('node:fs');
  const path = require('node:path');

  let candidate = name;
  let i = 2;
  const exists = (base) => fs.existsSync(path.join(dir, base))
    || exts.some((ext) => fs.existsSync(path.join(dir, `${base}${ext}`)));
  while (exists(candidate)) {
    candidate = `${name} (${i})`;
    i += 1;
    if (i > 999) break;
  }
  return candidate;
}

module.exports = { analyze, detectEnglishPaper, safeFileName, extractTitle, uniqueDirName, uniqueBaseName };
