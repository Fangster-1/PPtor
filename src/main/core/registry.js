'use strict';

const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');

const { dataFile } = require('../paths');
const { writeJsonAtomic } = require('./fsx');
const bundles = require('./bundles');
const { normalizeFormat } = bundles;

const REGISTRY_VERSION = 2;
const MAX_ENTRIES = 2000;

const SUPPORTED_EXTS = ['.pdf', '.docx', '.md', '.html'];
const EXT_TO_FORMAT = {
  '.pdf': 'pdf',
  '.docx': 'docx',
  '.md': 'md',
  '.html': 'html'
};

let entries = null;
let loadPromise = null;
let writeQueue = Promise.resolve();

function registryPath() {
  return dataFile('translated.json');
}

async function fingerprint(filePath) {
  const stat = await fs.promises.stat(filePath);
  const fh = await fs.promises.open(filePath, 'r');
  try {
    const hash = crypto.createHash('sha1').update(`${stat.size}`);
    let read = 0;
    for await (const chunk of fh.createReadStream({ autoClose: false })) { hash.update(chunk); read += chunk.length; }
    if (read !== stat.size) throw new Error('文件在读取期间发生变化');
    return { key: hash.digest('hex'), size: stat.size };
  } finally {
    await fh.close();
  }
}

function fingerprintSync(filePath) {
  const stat = fs.statSync(filePath);
  const fd = fs.openSync(filePath, 'r');
  try {
    const { key } = readFingerprintSync(fd, stat.size);
    return { key, size: stat.size };
  } finally {
    fs.closeSync(fd);
  }
}

function readFingerprintSync(fd, size) {
  const hash = crypto.createHash('sha1').update(`${size}`);
  const buffer = Buffer.alloc(Math.min(size, 1024 * 1024));
  for (let offset = 0; offset < size;) {
    const read = fs.readSync(fd, buffer, 0, Math.min(buffer.length, size - offset), offset);
    if (!read) throw new Error('文件在读取期间发生变化');
    hash.update(buffer.subarray(0, read));
    offset += read;
  }
  return { key: hash.digest('hex') };
}

async function load() {
  if (entries) return entries;
  loadPromise ||= (async () => {
    const loaded = new Map();
    try {
      const raw = JSON.parse(await fs.promises.readFile(registryPath(), 'utf8'));
      for (const entry of raw.entries || []) if (typeof entry.key === 'string') loaded.set(entry.key, entry);
    } catch (error) {
      if (error.code !== 'ENOENT') console.warn('[registry] 读取失败：', error.message);
    }
    entries = loaded;
    return entries;
  })();
  return loadPromise;
}

function persist() {
  const pending = writeQueue.catch(() => {}).then(async () => {
    if (entries.size > MAX_ENTRIES) {
      const sorted = [...entries.values()].sort((a, b) => (a.at || 0) - (b.at || 0));
      for (const entry of sorted.slice(0, entries.size - MAX_ENTRIES)) entries.delete(entry.key);
    }
    await writeJsonAtomic(registryPath(), { version: REGISTRY_VERSION, entries: [...entries.values()] });
  });
  writeQueue = pending;
  return pending;
}

function inspectRecordOutputs(record) {
  if (!record) {
    return { hasAny: false, existingFiles: [], existingFormats: [] };
  }

  const existingFiles = [];
  const existingFormatsSet = new Set();

  if (Array.isArray(record.files) && record.files.length > 0) {
    for (const f of record.files) {
      const p = typeof f === 'string' ? f : (f.path || (record.outDir && path.join(record.outDir, f.name)));
      if (!p) continue;
      try {
        if (fs.existsSync(p) && fs.statSync(p).isFile() && fs.statSync(p).size > 0) {
          const ext = path.extname(p).toLowerCase();
          const format = normalizeFormat(f.format || EXT_TO_FORMAT[ext] || ext.slice(1));
          existingFiles.push({
            path: p,
            name: path.basename(p),
            format
          });
          if (format) existingFormatsSet.add(format);
        }
      } catch {

      }
    }
  } else if (record.outDir && fs.existsSync(record.outDir)) {

    const baseNames = [
      record.baseName,
      record.title
    ].filter(Boolean);

    for (const base of baseNames) {
      for (const ext of SUPPORTED_EXTS) {
        const target = path.join(record.outDir, `${base}${ext}`);
        if (fs.existsSync(target)) {
          try {
            if (fs.statSync(target).size > 0) {
              const format = EXT_TO_FORMAT[ext];
              if (!existingFiles.some((item) => item.path === target)) {
                existingFiles.push({
                  path: target,
                  name: path.basename(target),
                  format
                });
              }
              if (format) existingFormatsSet.add(format);
            }
          } catch {

          }
        }
      }
    }
  }

  const existingFormats = [...existingFormatsSet];
  return {
    hasAny: existingFiles.length > 0,
    existingFiles,
    existingFormats
  };
}

function hasExistingOutputs(record) {
  return inspectRecordOutputs(record).hasAny;
}

async function lookup(filePath, { targetFormats = [] } = {}) {
  const { key } = await fingerprint(filePath);
  const store = await load();
  let record = store.get(key) || null;
  const bundleStat = bundles.inspectBundleFile(key);

  if (!record && !bundleStat.exists) {
    return {
      translated: false,
      key,
      record: null,
      existingFormats: [],
      missingFormats: [],
      hasBundle: false,
      outputsDeleted: false
    };
  }

  if (!record && bundleStat.exists) {
    const bundleData = await bundles.getBundle(key);
    if (bundleData) {
      record = {
        key,
        at: bundleData.at || bundleStat.mtime || Date.now(),
        file: path.basename(filePath),
        title: bundleData.title || '',
        baseName: bundleData.baseName || '',
        outDir: bundleData.outDir || '',
        formats: bundleData.formats || [],
        files: bundleData.files || [],
        ...bundles.translationMeta(bundleData),
        content: bundleData.content || 'mono',
        renderMath: bundleData.renderMath !== false
      };
      store.set(key, record);
      await persist();
    }
  }

  if (!record) {
    return {
      translated: false,
      key,
      record: null,
      existingFormats: [],
      missingFormats: [],
      hasBundle: false,
      outputsDeleted: false
    };
  }

  const inspected = inspectRecordOutputs(record);
  const hasOutputs = inspected.hasAny;
  let hasBundle = bundleStat.exists;

  if (!hasOutputs && !hasBundle) {
    store.delete(key);
    await persist();
    return {
      translated: false,
      key,
      record: null,
      outputsDeleted: true,
      existingFormats: [],
      missingFormats: [],
      hasBundle: false
    };
  }

  if (hasOutputs && !hasBundle) {
    const replenished = await bundles.replenishBundle(key, record, inspected);
    if (replenished) {
      hasBundle = true;
    }
  }

  if (!hasOutputs && hasBundle) {
    record.outputsDeleted = true;
    record.hasBundle = true;
    record.bundlePath = bundleStat.path;
    record.bundleSize = bundleStat.size;
    record.bundleMtime = bundleStat.mtime;
    record.files = [];
    record.formats = [];
    await persist();

    const normalizedTargets = targetFormats
      .map(normalizeFormat)
      .filter((f) => SUPPORTED_EXTS.map((e) => e.slice(1)).includes(f));
    const missingFormats = normalizedTargets.length > 0 ? normalizedTargets : (record.formats?.length ? record.formats : ['pdf']);

    return {
      translated: true,
      key,
      record,
      outputsDeleted: true,
      existingFormats: [],
      missingFormats,
      hasBundle: true
    };
  }

  record.outputsDeleted = false;
  const currentBundle = bundles.inspectBundleFile(key);
  record.hasBundle = hasBundle;
  record.bundlePath = currentBundle.path;
  record.bundleSize = currentBundle.size;
  record.bundleMtime = currentBundle.mtime;
  record.files = inspected.existingFiles;
  record.formats = inspected.existingFormats;
  await persist();

  const normalizedTargets = targetFormats
    .map(normalizeFormat)
    .filter((f) => SUPPORTED_EXTS.map((e) => e.slice(1)).includes(f));
  const missingFormats = normalizedTargets.filter((fmt) => !inspected.existingFormats.includes(fmt));

  return {
    translated: true,
    key,
    record,
    outputsDeleted: false,
    existingFormats: inspected.existingFormats,
    missingFormats,
    hasBundle
  };
}

async function markDone(filePath, info = {}) {
  const { key, size } = await fingerprint(filePath);
  const rawFiles = Array.isArray(info.files) ? info.files : [];
  const normalizedFiles = rawFiles
    .filter((f) => f && f.path)
    .map((f) => {
      const ext = path.extname(f.path).toLowerCase();
      return {
        path: f.path,
        name: f.name || path.basename(f.path),
        format: normalizeFormat(f.format || EXT_TO_FORMAT[ext] || ext.slice(1))
      };
    });

  const formats = Array.isArray(info.formats)
    ? info.formats.map(normalizeFormat)
    : [...new Set(normalizedFiles.map((f) => f.format).filter(Boolean))];

  const bStat = bundles.inspectBundleFile(key);
  const record = {
    key,
    at: Date.now(),
    file: path.basename(filePath),
    size,
    ...info,
    formats,
    files: normalizedFiles,
    outputsDeleted: false,
    hasBundle: bStat.exists,
    bundlePath: bStat.path,
    bundleSize: bStat.size,
    bundleMtime: bStat.mtime
  };

  (await load()).set(key, record);
  await persist();
}

async function updateOutputs(key, { files = [], formats = [], outDir, content, renderMath } = {}) {
  const store = await load();
  const record = store.get(key);
  if (!record) return false;

  const currentFiles = Array.isArray(record.files) ? [...record.files] : [];
  for (const f of files) {
    if (!f || !f.path) continue;
    const ext = path.extname(f.path).toLowerCase();
    const item = {
      path: f.path,
      name: f.name || path.basename(f.path),
      format: normalizeFormat(f.format || EXT_TO_FORMAT[ext] || ext.slice(1))
    };
    const idx = currentFiles.findIndex((cf) => cf.path === item.path || cf.name === item.name);
    if (idx >= 0) {
      currentFiles[idx] = item;
    } else {
      currentFiles.push(item);
    }
  }

  const currentFormats = new Set(Array.isArray(record.formats) ? record.formats.map(normalizeFormat) : []);
  for (const fmt of formats) currentFormats.add(normalizeFormat(fmt));
  for (const f of currentFiles) if (f.format) currentFormats.add(normalizeFormat(f.format));

  const bStat = bundles.inspectBundleFile(key);
  record.files = currentFiles;
  record.formats = [...currentFormats];
  record.outputsDeleted = false;
  record.hasBundle = bStat.exists;
  record.bundlePath = bStat.path;
  record.bundleSize = bStat.size;
  record.bundleMtime = bStat.mtime;
  if (outDir) record.outDir = outDir;
  if (content) record.content = content;
  if (typeof renderMath === 'boolean') record.renderMath = renderMath;
  record.at = Date.now();

  await persist();
  return true;
}

async function forget(filePath) {
  const { key } = await fingerprint(filePath);
  (await load()).delete(key);
  await persist();

  try {
    const p = bundles.bundleFilePath(key);
    if (fs.existsSync(p)) await fs.promises.unlink(p);
  } catch {

  }
}

async function list() {
  const store = await load();
  let changed = false;
  const result = [];

  for (const [key, record] of store.entries()) {
    const bundleStat = bundles.inspectBundleFile(key);
    const inspected = inspectRecordOutputs(record);
    const hasOutputs = inspected.hasAny;
    const hasBundle = bundleStat.exists;

    if (!hasOutputs && !hasBundle) {
      store.delete(key);
      changed = true;
      continue;
    }

    if (hasOutputs && !hasBundle) {
      const replenished = await bundles.replenishBundle(key, record, inspected);
      if (replenished) {
        const newStat = bundles.inspectBundleFile(key);
        record.hasBundle = true;
        record.bundlePath = newStat.path;
        record.bundleSize = newStat.size;
        record.bundleMtime = newStat.mtime;
        changed = true;
      }
    }

    if (!hasOutputs && hasBundle) {
      if (!record.outputsDeleted || (record.files && record.files.length > 0)) {
        record.outputsDeleted = true;
        record.files = [];
        record.formats = [];
        changed = true;
      }
    } else if (hasOutputs) {
      if (record.outputsDeleted || (record.files || []).length !== inspected.existingFiles.length) {
        record.outputsDeleted = false;
        record.files = inspected.existingFiles;
        record.formats = inspected.existingFormats;
        changed = true;
      }
    }

    const finalStat = bundles.inspectBundleFile(key);
    record.hasBundle = finalStat.exists;
    record.bundlePath = finalStat.path;
    record.bundleSize = finalStat.size;
    record.bundleMtime = finalStat.mtime;

    result.push(record);
  }

  if (changed) {
    await persist();
  }

  return result.sort((a, b) => (b.at || 0) - (a.at || 0));
}

function translationModeMatches(record, translate = {}) {
  const multimodal = translate.multimodal === true;
  if ((record?.multimodal === true) !== multimodal) return false;
  if (!multimodal) return true;
  return record?.model === translate.model && record?.modelEndpoint === String(translate.baseUrl || '').replace(/\/+$/, '');
}

module.exports = {
  translationModeMatches,
  lookup,
  markDone,
  updateOutputs,
  forget,
  list,
  fingerprint,
  fingerprintSync,
  inspectRecordOutputs,
  hasExistingOutputs,
  normalizeFormat,

  inspectBundleFile: bundles.inspectBundleFile,
  replenishBundle: bundles.replenishBundle,
  extractMarkdownFromDocx: require('./extract').extractMarkdownFromDocx,
  saveBundle: bundles.saveBundle,
  getBundle: bundles.getBundle,
  updateBundle: bundles.updateBundle,
  normalizeOutputProfile: bundles.normalizeOutputProfile,
  bundleOutputProfile: bundles.bundleOutputProfile,
  outputProfileChanged: bundles.outputProfileChanged,
  selectBundleMarkdown: bundles.selectBundleMarkdown
};
