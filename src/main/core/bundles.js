'use strict';

const fs = require('node:fs');
const path = require('node:path');
const zlib = require('node:zlib');
const { promisify } = require('node:util');
const gzip = promisify(zlib.gzip);
const gunzip = promisify(zlib.gunzip);

const { cacheDir } = require('../paths');
const {
  extractMarkdownFromHtml,
  extractMarkdownFromDocx
} = require('./extract');

const MAX_BUNDLES = 200;
const MAX_BUNDLE_BYTES = 256 * 1024 * 1024;
let writeSequence = 0;

function translationMeta(data = {}) {
  return {
    model: data.model || '',
    multimodal: data.multimodal === true,
    modelEndpoint: String(data.modelEndpoint || '').replace(/\/+$/, ''),
    targetLang: data.targetLang || 'zh',
    failedSegments: Number.isInteger(data.failedSegments) && data.failedSegments >= 0 ? data.failedSegments : 0,
    parserWarnings: Array.isArray(data.parserWarnings) ? data.parserWarnings : []
  };
}

function bundleDir() {
  const dir = path.join(cacheDir(), 'translations');
  if (!fs.existsSync(dir)) {
    try {
      fs.mkdirSync(dir, { recursive: true });
    } catch {

    }
  }
  return dir;
}

function bundleFilePath(key) {
  return path.join(bundleDir(), `${key}.bundle.gz`);
}

function inspectBundleFile(key) {
  if (!key) return { exists: false, path: '', size: 0, mtime: 0 };
  const filePath = bundleFilePath(key);
  try {
    if (fs.existsSync(filePath)) {
      const st = fs.statSync(filePath);
      if (st.isFile() && st.size > 0) {
        return { exists: true, path: filePath, size: st.size, mtime: st.mtimeMs };
      }
    }
  } catch {

  }
  return { exists: false, path: filePath, size: 0, mtime: 0 };
}

function normalizeFormat(format) {
  const f = String(format || '').toLowerCase().trim();
  if (f === 'markdown') return 'md';
  if (f === 'word') return 'docx';
  return f;
}

function normalizeOutputProfile(output = {}) {
  return {
    content: output.content === 'bilingual' ? 'bilingual' : 'mono',
    renderMath: output.renderMath !== false
  };
}

function bundleOutputProfile(bundle = {}) {
  const inferredContent = bundle.content || (/^> \*\*\[译\]\*\*/m.test(String(bundle.embeddedMarkdown || '')) ? 'bilingual' : 'mono');
  return normalizeOutputProfile({
    content: inferredContent,
    renderMath: bundle.renderMath
  });
}

function outputProfileChanged(bundle, output) {
  if (!bundle) return false;
  const previous = bundleOutputProfile(bundle);
  const next = normalizeOutputProfile(output);
  return previous.content !== next.content || previous.renderMath !== next.renderMath;
}

function selectBundleMarkdown(bundle, content) {
  if (!bundle) return '';
  const desired = content === 'bilingual' ? 'bilingual' : 'mono';
  if (desired === 'bilingual') {
    if (bundle.bilingualEmbeddedMarkdown) return bundle.bilingualEmbeddedMarkdown;
    if (bundleOutputProfile(bundle).content === 'bilingual') return bundle.embeddedMarkdown || '';
    return '';
  }
  return bundle.monoEmbeddedMarkdown || bundle.translatedEmbeddedMarkdown ||
    (bundleOutputProfile(bundle).content === 'mono' ? bundle.embeddedMarkdown : '') || '';
}

async function saveBundle(key, bundle) {
  if (!key || !bundle) return false;
  try {
    const dir = bundleDir();
    const filePath = bundleFilePath(key);
    const tmpPath = path.join(dir, `.${key}.${process.pid}-${++writeSequence}.tmp`);

    const payload = JSON.stringify({
      version: 3,
      key,
      title: bundle.title || '',
      baseName: bundle.baseName || '',
      sourceName: bundle.sourceName || '',
      outDir: bundle.outDir || '',
      embeddedMarkdown: bundle.embeddedMarkdown || '',
      translatedMarkdown: bundle.translatedMarkdown || '',
      monoEmbeddedMarkdown: bundle.monoEmbeddedMarkdown || '',
      bilingualEmbeddedMarkdown: bundle.bilingualEmbeddedMarkdown || '',
      formats: Array.isArray(bundle.formats) ? bundle.formats.map(normalizeFormat) : [],
      files: Array.isArray(bundle.files) ? bundle.files : [],
      ...translationMeta(bundle),
      content: bundle.content === 'bilingual' ? 'bilingual' : 'mono',
      renderMath: bundle.renderMath !== false,
      at: Date.now()
    });

    if (Buffer.byteLength(payload) > MAX_BUNDLE_BYTES) throw new Error('成果包内容超过 256 MB');
    const compressed = await gzip(Buffer.from(payload, 'utf8'), { level: 6 });
    try {
      await fs.promises.writeFile(tmpPath, compressed);
      await fs.promises.rename(tmpPath, filePath);
    } catch (error) {
      await fs.promises.unlink(tmpPath).catch(() => {});
      throw error;
    }

    cleanOldBundles().catch(() => {});
    return true;
  } catch (err) {
    console.warn('[bundles] 成果包压缩保存失败：', err.message);
    return false;
  }
}

async function getBundle(key, record) {
  if (!key) return null;

  const filePath = bundleFilePath(key);
  try {
    if (fs.existsSync(filePath)) {
      if (fs.statSync(filePath).size > MAX_BUNDLE_BYTES) throw new Error('成果包过大');
      const compressed = await fs.promises.readFile(filePath);
      const raw = (await gunzip(compressed, { maxOutputLength: MAX_BUNDLE_BYTES })).toString('utf8');
      const data = JSON.parse(raw);
      if (data && data.embeddedMarkdown) {
        return { ...data, ...translationMeta({ ...record, ...data }) };
      }
    }
  } catch (err) {
    console.warn('[bundles] 读取成果压缩包失败：', err.message);
  }

  if (record && record.outDir && (record.baseName || record.title)) {
    try {
      const base = record.baseName || record.title;
      const mdPath = path.join(record.outDir, `${base}.md`);
      if (fs.existsSync(mdPath)) {
        const mdText = await fs.promises.readFile(mdPath, 'utf8');
        if (mdText && mdText.trim()) {
          return {
            key,
            title: record.title || base,
            baseName: base,
            sourceName: record.file ? path.basename(record.file, path.extname(record.file)) : base,
            outDir: record.outDir,
            embeddedMarkdown: mdText,
            translatedMarkdown: mdText,
            formats: record.formats || ['md'],
            files: record.files || [{ path: mdPath, name: path.basename(mdPath), format: 'md' }],
            ...translationMeta(record),
            at: record.at || Date.now()
          };
        }
      }
    } catch {

    }
  }

  return null;
}

async function updateBundle(key, patch = {}) {
  if (!key) return false;
  const existing = await getBundle(key);
  if (!existing) return false;
  const next = { ...existing, ...patch, at: Date.now() };
  return saveBundle(key, next);
}

async function cleanOldBundles() {
  try {
    const dir = bundleDir();
    const files = await fs.promises.readdir(dir);
    const bundleFiles = files.filter((f) => f.endsWith('.bundle.gz'));
    if (bundleFiles.length <= MAX_BUNDLES) return;

    const stats = await Promise.all(
      bundleFiles.map(async (name) => {
        const p = path.join(dir, name);
        try {
          const st = await fs.promises.stat(p);
          return { name, path: p, mtime: st.mtimeMs };
        } catch {
          return null;
        }
      })
    );
    const valid = stats.filter(Boolean).sort((a, b) => a.mtime - b.mtime);
    const toRemove = valid.slice(0, valid.length - MAX_BUNDLES);
    for (const item of toRemove) {
      await fs.promises.unlink(item.path).catch(() => {});
    }
  } catch {

  }
}

async function replenishBundle(key, record, inspectedOutputs) {
  if (!key || !record) return null;
  const existingFiles = inspectedOutputs?.existingFiles || [];
  if (!existingFiles.length) return null;

  try {
    let extractedText = '';
    const base = record.baseName || record.title || path.basename(record.file || '', path.extname(record.file || ''));

    if (!extractedText) {
      const mdItem = existingFiles.find((f) => f.format === 'md' || (f.path && f.path.endsWith('.md')));
      if (mdItem && fs.existsSync(mdItem.path)) {
        extractedText = await fs.promises.readFile(mdItem.path, 'utf8');
      }
    }

    if (!extractedText) {
      const htmlItem = existingFiles.find((f) => f.format === 'html' || (f.path && f.path.endsWith('.html')));
      if (htmlItem && fs.existsSync(htmlItem.path)) {
        const rawHtml = await fs.promises.readFile(htmlItem.path, 'utf8');
        extractedText = extractMarkdownFromHtml(rawHtml);
      }
    }

    if (!extractedText) {
      const docxItem = existingFiles.find((f) => f.format === 'docx' || (f.path && f.path.endsWith('.docx')));
      if (docxItem && fs.existsSync(docxItem.path)) {
        const docxBuf = await fs.promises.readFile(docxItem.path);
        extractedText = extractMarkdownFromDocx(docxBuf);
      }
    }

    if (!extractedText || !extractedText.trim()) return null;

    const bundleData = {
      title: record.title || base,
      baseName: base,
      sourceName: record.file ? path.basename(record.file, path.extname(record.file)) : base,
      outDir: record.outDir || path.dirname(existingFiles[0].path),
      embeddedMarkdown: extractedText,
      translatedMarkdown: extractedText,
      formats: inspectedOutputs.existingFormats || [],
      files: existingFiles,
      ...translationMeta(record),
      content: record.content,
      renderMath: record.renderMath,
      failedSegments: record.failedSegments,
      parserWarnings: record.parserWarnings || [],
      at: record.at || Date.now()
    };

    const saved = await saveBundle(key, bundleData);
    if (saved) {
      console.log(`[bundles] 已通过本地译文文档 0 Token 成功补全哈希压缩文件：${key}.bundle.gz`);
      return bundleData;
    }
  } catch (err) {
    console.warn('[bundles] 补全哈希压缩文件失败：', err.message);
  }
  return null;
}

module.exports = {
  translationMeta,
  bundleDir,
  bundleFilePath,
  inspectBundleFile,
  normalizeFormat,
  normalizeOutputProfile,
  bundleOutputProfile,
  outputProfileChanged,
  selectBundleMarkdown,
  saveBundle,
  getBundle,
  updateBundle,
  cleanOldBundles,
  replenishBundle
};
