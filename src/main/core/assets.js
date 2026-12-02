'use strict';

const path = require('node:path');

const MIME_BY_EXT = {
  '.avif': 'image/avif',
  '.bmp': 'image/bmp',
  '.gif': 'image/gif',
  '.jpeg': 'image/jpeg',
  '.jpg': 'image/jpeg',
  '.png': 'image/png',
  '.svg': 'image/svg+xml',
  '.webp': 'image/webp'
};

const EMPTY_IMAGE = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVQIHWP4z8DwHwAFgAI/ScL7jQAAAABJRU5ErkJggg==';

function normaliseRef(value) {
  let ref = String(value || '').trim();
  try {
    ref = decodeURIComponent(ref);
  } catch {

  }
  ref = path.posix.normalize(ref.replace(/\\/g, '/')).replace(/^\.\//, '').toLowerCase();
  return ref;
}

function mimeFor(name) {
  const ext = path.extname(String(name || '')).toLowerCase();
  return MIME_BY_EXT[ext] || 'application/octet-stream';
}

function toDataUri(data, name, mime) {
  if (typeof data === 'string' && /^data:/i.test(data)) return data;
  const buf = Buffer.isBuffer(data) ? data : Buffer.from(data || '');
  return `data:${mime || mimeFor(name)};base64,${buf.toString('base64')}`;
}

function buildAssetIndex(images = []) {
  const byRef = new Map();
  const byName = new Map();
  const setUnique = (map, key, cell) => {
    if (!key) return;
    const previous = map.get(key);

    if (previous && previous !== cell) map.set(key, null);
    else if (!map.has(key)) map.set(key, cell);
  };
  for (const image of Array.isArray(images) ? images : []) {
    if (!image || !image.name || image.data == null) continue;

    const cell = {
      _uri: null,
      layout: image.layout,
      get uri() {
        if (!this._uri) {
          this._uri = toDataUri(image.data, image.name, image.mime);
        }
        return this._uri;
      }
    };
    const refs = new Set([image.name, ...(Array.isArray(image.refs) ? image.refs : [])]);
    for (const rawRef of refs) {
      const ref = normaliseRef(rawRef);
      setUnique(byRef, ref, cell);
      setUnique(byName, path.posix.basename(ref), cell);
    }
  }
  return { byRef, byName };
}

function resolveAsset(ref, index) {
  const source = String(ref || '').trim();
  if (/^data:/i.test(source)) return source;
  const key = normaliseRef(source);

  const item = index.byRef.has(key)
    ? index.byRef.get(key)
    : (index.byName.get(path.posix.basename(key)) || null);
  if (!item) return null;
  return typeof item === 'string' ? item : item.uri;
}

function inlineMarkdownImages(markdown, images = [], options = {}) {
  const index = buildAssetIndex(images);
  const missing = [];
  const noteMissing = (src) => {
    const s = String(src || '');
    if (s && !missing.includes(s)) missing.push(s);
    console.warn(`[assets] 缺图，已用占位图代替：${s}`);
  };
  let output = Array.isArray(images) && images.some(image => image?.layout) ? orderFigurePanels(markdown, index) : String(markdown || '');
  const definitions = new Map();
  const definitionLines = new Map();
  const usedDefinitions = new Set();

  output = output.replace(
    /^\s{0,3}\[([^\]]+)\]:\s*(?:<([^>]+)>|(\S+))(?:\s+(?:&quot;|\"|')([^\"']*)(?:&quot;|\"|'))?\s*$/gim,
    (full, label, bracketed, bare) => {
      definitions.set(normaliseRef(label), bracketed || bare);
      definitionLines.set(normaliseRef(label), full);
      return `\uE100${label}\uE101`;
    }
  );
  output = output.replace(
    /!\[([^\]]*)\]\[([^\]]*)\]/g,
    (_full, alt, label) => {
      const key = normaliseRef(label || alt);
      const src = definitions.get(key);
      if (!src) {
        noteMissing(`[${label || alt}]`);
        usedDefinitions.add(key);
        return `![${alt}](${EMPTY_IMAGE})`;
      }
      usedDefinitions.add(key);
      if (/^https?:/i.test(src)) {
        if (options.allowExternalImages) return `![${alt}](${src})`;
        noteMissing(`外部图片已阻断：${src}`);
        return `![${alt}](${EMPTY_IMAGE})`;
      }
      const uri = resolveAsset(src, index);
      if (!uri) {
        noteMissing(src);
        return `![${alt}](${EMPTY_IMAGE})`;
      }
      return `![${alt}](${uri})`;
    }
  );
  output = output.replace(
    /!\[([^\]]*)\]\(\s*([^\s)]+)(?:\s+(?:&quot;|\")([^\"]*)(?:&quot;|\"))?\s*\)/g,
    (_full, alt, src, title) => {
      if (/^https?:/i.test(src)) {
        if (options.allowExternalImages) return _full;
        noteMissing(`外部图片已阻断：${src}`);
        return `![${alt}](${EMPTY_IMAGE})`;
      }
      if (/^data:/i.test(src)) return _full;
      const uri = resolveAsset(src, index);
      if (!uri) {
        noteMissing(src);
        const titlePart = title ? ` "${String(title).replace(/"/g, '&quot;')}"` : '';
        return `![${alt}](${EMPTY_IMAGE}${titlePart})`;
      }
      const titlePart = title ? ` "${String(title).replace(/"/g, '&quot;')}"` : '';
      return `![${alt}](${uri}${titlePart})`;
    }
  );
  output = output.replace(/\uE100([^\uE101]+)\uE101/g, (full, label) =>
    usedDefinitions.has(normaliseRef(label)) ? '' : definitionLines.get(normaliseRef(label)) || full
  );

  output = output.replace(
    /(<img\b[^>]*\bsrc\s*=\s*)(["'])([^"']+)\2/gi,
    (_full, prefix, quote, src) => {
      if (/^data:/i.test(src)) return _full;
      if (/^https?:/i.test(src)) {
        if (options.allowExternalImages) return _full;
        noteMissing(`外部图片已阻断：${src}`);
        return `${prefix}${quote}${EMPTY_IMAGE}${quote}`;
      }
      const uri = resolveAsset(src, index);
      if (!uri) {
        noteMissing(src);
        return `${prefix}${quote}${EMPTY_IMAGE}${quote}`;
      }
      return `${prefix}${quote}${uri}${quote}`;
    }
  );

  const boxed = new String(output);
  boxed.missing = missing;
  return boxed;
}

function orderFigurePanels(markdown, index) {
  const { bondFiguresAndCaptions, isolateBlockElements, isFigureCaption, escapeHtml } = require('./markdown');
  const original = String(markdown || '');
  const blocks = bondFiguresAndCaptions(isolateBlockElements(original)).split(/\n\s*\n/);
  let changed = false;
  for (let i = 0; i < blocks.length - 1; i++) {
    if (!isFigureCaption(blocks[i + 1])) continue;
    const matches = [...blocks[i].matchAll(/!\[([^\]]*)\]\(([^)\s]+)(?:\s+"[^"]*")?\)|<img\b[^>]*\bsrc="([^"]+)"[^>]*>/gi)];
    if (matches.length < 2 || blocks[i].replace(/!\[[^\]]*\]\([^)]*\)|<img\b[^>]*>/gi, '').trim()) continue;
    const panels = matches.map(match => {
      const ref = normaliseRef(match[2] || match[3]);
      const item = index.byRef.has(ref) ? index.byRef.get(ref) : index.byName.get(path.posix.basename(ref));
      return { match, layout: item?.layout };
    });
    if (panels.some(panel => !Number.isInteger(panel.layout?.page) || !Array.isArray(panel.layout?.bbox) || panel.layout.bbox.length !== 4 || !panel.layout.bbox.every(Number.isFinite))) continue;
    if (new Set(panels.map(panel => JSON.stringify(panel.layout))).size !== panels.length) continue;
    const rows = [];
    for (const panel of panels.sort((a, b) => a.layout.page - b.layout.page || a.layout.bbox[1] - b.layout.bbox[1])) {
      const { page, bbox } = panel.layout;
      let row = rows.find(row => row.page === page && Math.abs(row.top - bbox[1]) <= Math.min(row.height, bbox[3] - bbox[1]) * .2);
      if (!row) rows.push(row = { page, top: bbox[1], height: bbox[3] - bbox[1], panels: [] });
      row.panels.push(panel);
    }
    const columns = Math.max(...rows.map(row => row.panels.length));
    if (columns < 2 || columns > 6) continue;
    const ordered = rows.flatMap(row => row.panels.sort((a, b) => a.layout.bbox[0] - b.layout.bbox[0]));
    blocks[i] = ordered.map(({ match }) => `<img src="${escapeHtml(match[2] || match[3])}" alt="${escapeHtml(match[1] || '')}" data-pptor-columns="${columns}">`).join('\n');
    changed = true;
  }
  return changed ? blocks.join('\n\n') : original;
}

function dataUriToBuffer(uri) {
  if (String(uri || '').length > 44 * 1024 * 1024) return null;
  const m = String(uri || '').match(/^data:([^;,]+)?(?:;charset=[^;,]+)?;base64,([\s\S]*)$/i);
  if (!m) return null;
  try {
    return { mime: m[1] || 'application/octet-stream', data: Buffer.from(m[2], 'base64') };
  } catch {
    return null;
  }
}

module.exports = {
  EMPTY_IMAGE,
  buildAssetIndex,
  dataUriToBuffer,
  inlineMarkdownImages,
  mimeFor,
  normaliseRef,
  resolveAsset,
  toDataUri
};
