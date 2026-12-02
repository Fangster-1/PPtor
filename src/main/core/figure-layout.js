'use strict';

const crypto = require('node:crypto');
const path = require('node:path');

const FIGURE_ID_RE = '(?:[SA]\\s*\\d+|\\d+|[IVXLCDM]+)';
const FULL_CAPTION_RE = new RegExp(`(?:\\bfig(?:ure)?\\.?\\s*${FIGURE_ID_RE}|图\\s*${FIGURE_ID_RE})`, 'i');
const FIGURE_CAPTION_PREFIX_RE = new RegExp(`^\\s*(?:fig(?:ure)?\\.?\\s*${FIGURE_ID_RE}|图\\s*${FIGURE_ID_RE})(?=$|[\\s.:：)）-])`, 'i');
const FIGURE_CAPTION_LABEL_RE = /^(?:fig(?:ure)?\.?\s*((?:[SA]\s*\d+|\d+|[IVXLCDM]+))|图\s*((?:[SA]\s*\d+|\d+|[IVXLCDM]+)))/i;
const CROSS_PAGE_CAPTION_RE = /\b(?:(?:preceding|previous|prior|following|next)\s+page|continued\s+(?:here|on|from)|continues?\s+(?:here|on|from)|continuation\s+(?:on|from))\b|(?:上一页|前一页|前页|跨页|续页|本页继续)/i;
const PANEL_LABEL_RE = /^\s*\(?\s*[a-z]\s*\)?\s*\.?\s*$/i;
const FLOWCHART_CAPTION_RE = /\bflow\s*chart\b|\bworkflow\b|流程/i;
const IMAGE_REF_RE = /!\[([^\]]*)\]\(\s*(?:<([^>]+)>|([^\s)]+))(?:\s+[^)]*)?\s*\)/g;

function validBbox(value) {
  return Array.isArray(value) && value.length === 4 && value.every(Number.isFinite)
    && value[2] > value[0] && value[3] > value[1]
    ? value.map(Number)
    : null;
}

function normalizePath(value) {
  return String(value || '').trim().replace(/[<>]/g, '').replace(/\\/g, '/').replace(/^\.\//, '');
}

function pathKeys(value) {
  const normalized = normalizePath(value);
  if (!normalized) return [];
  const basename = path.posix.basename(normalized);
  return [...new Set([normalized, basename, `images/${basename}`])];
}

function area(bbox) {
  return bbox ? Math.max(0, bbox[2] - bbox[0]) * Math.max(0, bbox[3] - bbox[1]) : 0;
}

function intersection(a, b) {
  if (!a || !b) return 0;
  return Math.max(0, Math.min(a[2], b[2]) - Math.max(a[0], b[0]))
    * Math.max(0, Math.min(a[3], b[3]) - Math.max(a[1], b[1]));
}

function intersectionOver(a, b) {
  const size = area(b);
  return size ? intersection(a, b) / size : 0;
}

function unionBbox(boxes) {
  const valid = boxes.map(validBbox).filter(Boolean);
  if (!valid.length) return null;
  return [
    Math.min(...valid.map(box => box[0])),
    Math.min(...valid.map(box => box[1])),
    Math.max(...valid.map(box => box[2])),
    Math.max(...valid.map(box => box[3]))
  ];
}

function dataBuffer(value) {
  if (Buffer.isBuffer(value)) return value;
  if (value instanceof Uint8Array) return Buffer.from(value);
  if (typeof value === 'string') return Buffer.from(value, 'utf8');
  return null;
}

function parseLayoutEntries(entries) {
  const layouts = [];
  for (const entry of Array.isArray(entries) ? entries : []) {
    const data = dataBuffer(entry?.data);
    if (!data?.length) continue;
    try {
      const parsed = JSON.parse(data.toString('utf8'));
      if (Array.isArray(parsed?.pdf_info)) layouts.push(parsed);
    } catch {

    }
  }
  return layouts;
}

function hasCaptionLabelSeparator(value) {
  const text = String(value || '');
  const match = text.match(FIGURE_CAPTION_LABEL_RE);
  return !!match && /^[ \t]*[.:：)）-]/.test(text.slice(match[0].length));
}

function nodeOwnText(node) {
  const chunks = [];
  for (const line of Array.isArray(node?.lines) ? node.lines : []) {
    for (const span of Array.isArray(line?.spans) ? line.spans : []) {
      if (typeof span?.content === 'string' && span.content) chunks.push(span.content);
    }
  }
  return chunks.join(' ').replace(/\s+/g, ' ').trim();
}

function imagePaths(node) {
  const found = [];
  const visit = value => {
    if (!value) return;
    if (Array.isArray(value)) {
      for (const item of value) visit(item);
      return;
    }
    if (typeof value !== 'object') return;
    if (typeof value.image_path === 'string' && value.image_path) found.push(value.image_path);
    if (Array.isArray(value.lines)) {
      for (const line of value.lines) {
        for (const span of Array.isArray(line?.spans) ? line.spans : []) {
          if (typeof span?.image_path === 'string' && span.image_path) found.push(span.image_path);
        }
      }
    }
    if (Array.isArray(value.blocks)) visit(value.blocks);
  };
  visit(node);
  return [...new Set(found.map(normalizePath).filter(Boolean))];
}

function collectTextSpans(nodes) {
  const result = [];
  const visit = node => {
    if (!node || typeof node !== 'object') return;
    const type = String(node.type || '');
    const lines = Array.isArray(node.lines) ? node.lines : [];
    for (const line of lines) {
      const lineBox = validBbox(line?.bbox) || validBbox(node.bbox);
      for (const span of Array.isArray(line?.spans) ? line.spans : []) {
        if (typeof span?.content !== 'string' || !span.content.trim()) continue;
        const bbox = validBbox(span.bbox) || lineBox;
        if (!bbox) continue;
        result.push({
          text: span.content,
          bbox,
          nodeBbox: validBbox(node.bbox),
          type: type || String(span.type || '')
        });
      }
    }
    for (const child of Array.isArray(node.blocks) ? node.blocks : []) visit(child);
  };
  for (const node of Array.isArray(nodes) ? nodes : []) visit(node);
  return result;
}

function collectImageRecords(pageObject, page, source) {
  const records = [];
  const blocks = Array.isArray(pageObject?.[source]) ? pageObject[source] : [];
  for (const block of blocks) {
    const type = String(block?.type || '').toLowerCase();
    if (!['image', 'chart', 'figure'].includes(type)) continue;
    const bbox = validBbox(block.bbox);
    if (!bbox) continue;
    const visit = node => {
      const nodeBox = validBbox(node.bbox) || bbox;
      if (typeof node.image_path === 'string' && node.image_path) {
        records.push({ page, type, bbox: nodeBox, path: normalizePath(node.image_path) });
      }
      for (const line of Array.isArray(node.lines) ? node.lines : []) {
        for (const span of Array.isArray(line.spans) ? line.spans : []) {
          if (!span.image_path) continue;
          records.push({ page, type, bbox: validBbox(span.bbox) || validBbox(line.bbox) || nodeBox,
            path: normalizePath(span.image_path) });
        }
      }
      for (const child of Array.isArray(node.blocks) ? node.blocks : []) visit(child);
    };
    visit(block);
  }
  return records;
}

function uniqueRecords(records) {
  const seen = new Set();
  return records.filter(record => {
    const key = `${record.page}|${record.path}|${record.bbox.join(',')}`;
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
}

function collectFigureCaptions(pageObject, page, pageWidth) {
  const captions = [];
  const seen = new Set();
  const visit = (node, parent = null) => {
    if (!node || typeof node !== 'object') return;

    const text = nodeOwnText(node);
    const bbox = validBbox(node.bbox);
    const continuation = FULL_CAPTION_RE.test(text) && /\b(?:continued|continuation|cont\.?\s*\d*)\b/i.test(text);
    const type = String(node.type || '').toLowerCase();
    const typedCaption = /^(?:image|chart|figure|table)_caption$/.test(type);
    const captionLine = FIGURE_CAPTION_PREFIX_RE.test(text);
    const genericCaption = ['text', 'title'].includes(type) && captionLine && text.length >= 35
      && hasCaptionLabelSeparator(text);
    if (bbox && FULL_CAPTION_RE.test(text) && (typedCaption || genericCaption) && (text.length >= 35 || continuation || typedCaption)) {
      const key = `${page}|${bbox.join(',')}|${text}`;
      if (!seen.has(key)) {
        seen.add(key);
        const owner = parent || node;
        captions.push({
          text,
          bbox,
          fullWidth: (bbox[2] - bbox[0]) / pageWidth >= 0.62,
          node,
          continuation,
          ownerType: String(owner.type || '').toLowerCase(),
          ownerBbox: validBbox(owner.bbox),
          ownerPaths: parent ? imagePaths(parent) : []
        });
      }
    }
    for (const child of Array.isArray(node.blocks) ? node.blocks : []) visit(child, node);
  };
  for (const block of Array.isArray(pageObject?.preproc_blocks) ? pageObject.preproc_blocks : []) visit(block);
  return captions.sort((a, b) => a.bbox[1] - b.bbox[1]);
}

function buildAssetMap(images) {
  const map = new Map();
  const ambiguous = new Set();
  const add = (key, image) => {
    for (const value of pathKeys(key)) {
      if (map.has(value) && map.get(value) !== image) {
        map.set(value, null);
        ambiguous.add(value);
      } else if (!ambiguous.has(value)) map.set(value, image);
    }
  };
  for (const image of Array.isArray(images) ? images : []) {
    for (const key of [image?.name, ...(Array.isArray(image?.refs) ? image.refs : [])]) add(key, image);
  }
  return map;
}

function resolveAsset(assetMap, imagePath) {
  for (const key of pathKeys(imagePath)) {
    if (assetMap.has(key)) return assetMap.get(key) || null;
  }
  return null;
}

function markdownImageRefs(markdown) {
  const refs = [];
  IMAGE_REF_RE.lastIndex = 0;
  let match;
  while ((match = IMAGE_REF_RE.exec(markdown))) {
    const target = normalizePath(match[2] || match[3]);
    refs.push({ start: match.index, end: IMAGE_REF_RE.lastIndex, path: target });
  }
  return refs;
}

function refsForPath(refs, target) {
  const keys = new Set(pathKeys(target));
  return refs.filter(ref => pathKeys(ref.path).some(key => keys.has(key)));
}

function escapeRegExp(value) {
  return String(value).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function textPattern(text) {
  const parts = String(text || '').trim().split(/\s+/).filter(Boolean);
  if (!parts.length) return null;
  const markdownEscapes = new Set('\\`*_{}[]()#+-.!|>~');
  const escapeMarkdownLiteral = value => [...value].map(character => {
    const optionalEscape = markdownEscapes.has(character) ? '(?:\\\\)?' : '';
    return `${optionalEscape}${escapeRegExp(character)}`;
  }).join('');
  return new RegExp(parts.map(escapeMarkdownLiteral).join('\\s+'), 'g');
}

function textRanges(markdown, text, start = 0, end = markdown.length) {
  const pattern = textPattern(text);
  if (!pattern) return [];
  const scope = markdown.slice(start, end);
  const ranges = [];
  const mathRanges = [...markdown.matchAll(/(?<!\\)\$\$[\s\S]*?(?<!\\)\$\$|(?<!\\)(?<!\$)\$(?!\$)[^$\n]+(?<!\\)\$(?!\$)/g)]
    .map(match => ({ start: match.index, end: match.index + match[0].length, raw: match[0] }));
  pattern.lastIndex = 0;
  let match;
  while ((match = pattern.exec(scope))) {
    let range = { start: start + match.index, end: start + pattern.lastIndex };
    const math = mathRanges.find(item => range.start < item.end && range.end > item.start
      && (range.start > item.start || range.end < item.end));
    if (math) {
      const first = lineStart(markdown, math.start);
      const next = markdown.indexOf('\n', math.end);
      const last = next < 0 ? markdown.length : next;
      if (markdown.slice(first, last).trim() !== math.raw.trim()) continue;
      range = { start: math.start, end: math.end };
    }
    ranges.push(range);
    if (!match[0].length) pattern.lastIndex++;
  }
  return ranges;
}

function lineStart(markdown, index) {
  const previous = markdown.lastIndexOf('\n', Math.max(0, index - 1));
  return previous < 0 ? 0 : previous + 1;
}

function extendMarkdownHeading(markdown, range) {
  const start = lineStart(markdown, range.start);
  const prefix = markdown.slice(start, range.start);
  if (/^[ \t]*#{1,6}[ \t]*$/.test(prefix)) return { ...range, start };
  return range;
}

function applyRemovals(markdown, ranges, insertion, replacement) {
  const sorted = ranges
    .map(range => ({ start: Math.max(0, range.start), end: Math.min(markdown.length, range.end) }))
    .filter(range => range.end > range.start)
    .sort((a, b) => a.start - b.start || b.end - a.end);
  const merged = [];
  for (const range of sorted) {
    const last = merged[merged.length - 1];
    if (last && range.start <= last.end) last.end = Math.max(last.end, range.end);
    else merged.push({ ...range });
  }
  let adjusted = Math.max(0, Math.min(markdown.length, insertion));
  for (const range of merged) {
    if (range.end <= insertion) adjusted -= range.end - range.start;
    else if (range.start < insertion && insertion < range.end) adjusted = range.start;
  }
  let output = markdown;
  for (const range of merged.slice().reverse()) output = output.slice(0, range.start) + output.slice(range.end);
  adjusted = Math.max(0, Math.min(output.length, adjusted));
  output = output.slice(0, adjusted) + replacement + output.slice(adjusted);
  return output.replace(/\n(?:[ \t]*\n){3,}/g, '\n\n\n');
}

function nearestRefDistance(range, refs) {
  if (!refs.length) return Infinity;
  return Math.min(...refs.map(ref => Math.abs((ref.start + ref.end) / 2 - (range.start + range.end) / 2)));
}

function figureLabel(text) {
  return PANEL_LABEL_RE.test(text);
}

function findDuplicateCropPairs(records) {
  const pairs = [];
  for (const large of records) {
    if (!['image', 'figure'].includes(large.type)) continue;
    const largeArea = area(large.bbox);
    if (largeArea <= 0) continue;
    for (const crop of records) {
      if (large === crop || large.page !== crop.page || large.path === crop.path) continue;
      if (!['chart', 'image', 'figure'].includes(crop.type)) continue;
      const cropArea = area(crop.bbox);
      if (!cropArea || cropArea >= largeArea) continue;
      const coverage = intersectionOver(large.bbox, crop.bbox);
      if (coverage < 0.95 || largeArea / cropArea < 3) continue;
      pairs.push({ large, crop, coverage, areaRatio: largeArea / cropArea });
    }
  }
  return pairs.sort((a, b) => b.coverage - a.coverage || b.areaRatio - a.areaRatio);
}

function markdownRefPair(markdown, fullPath, cropPath) {
  const refs = markdownImageRefs(markdown);
  const fullRefs = refsForPath(refs, fullPath);
  const cropRefs = refsForPath(refs, cropPath);
  let best = null;
  for (const full of fullRefs) for (const crop of cropRefs) {
    const distance = Math.abs((full.start + full.end) / 2 - (crop.start + crop.end) / 2);
    if (!best || distance < best.distance) best = { full, crop, distance };
  }
  return best && best.distance <= 12000 ? best : null;
}

function removeContainedCrop(markdown, pair, pageTexts, warnings) {
  const refs = markdownRefPair(markdown, pair.large.path, pair.crop.path);
  if (!refs) {
    warnings.push(`page ${pair.crop.page + 1}: overlap crop detected but matching Markdown refs were not local; kept both images`);
    return { markdown, changed: false };
  }
  const remove = [{ start: refs.crop.start, end: refs.crop.end }];
  const nearbyTexts = pageTexts.filter(text => {
    if (!text.bbox || text.text.trim().length > 48 || FULL_CAPTION_RE.test(text.text)) return false;
    if (!['image_caption', 'chart_caption', 'figure_caption', 'chart_footnote'].includes(String(text.type || '').toLowerCase())) return false;

    if (intersectionOver(pair.large.bbox, text.bbox) < 0.5) return false;
    const centerX = (text.bbox[0] + text.bbox[2]) / 2;
    const centerY = (text.bbox[1] + text.bbox[3]) / 2;
    return centerX >= pair.large.bbox[0] && centerX <= pair.large.bbox[2]
      && centerY >= pair.large.bbox[1] && centerY <= pair.large.bbox[3];
  });
  for (const item of nearbyTexts) {
    const matches = textRanges(markdown, item.text, Math.max(0, refs.full.start - 500), Math.min(markdown.length, refs.crop.end + 2500));
    if (matches.length) {
      const closest = matches.sort((a, b) => Math.abs(a.start - refs.crop.start) - Math.abs(b.start - refs.crop.start))[0];
      remove.push(extendMarkdownHeading(markdown, closest));
    }
  }
  return { markdown: applyRemovals(markdown, remove, markdown.length, ''), changed: true };
}

function cluster(values, tolerance) {
  const sorted = values.slice().sort((a, b) => a - b);
  const groups = [];
  for (const value of sorted) {
    const group = groups[groups.length - 1];
    if (group && Math.abs(value - group.center) <= tolerance) {
      group.values.push(value);
      group.center = group.values.reduce((sum, item) => sum + item, 0) / group.values.length;
    } else groups.push({ center: value, values: [value] });
  }
  return groups;
}

function geometryStats(records, pageWidth, pageHeight) {
  const widths = records.map(record => record.bbox[2] - record.bbox[0]);
  const heights = records.map(record => record.bbox[3] - record.bbox[1]);
  const median = values => {
    const sorted = values.slice().sort((a, b) => a - b);
    return sorted.length ? sorted[Math.floor(sorted.length / 2)] : 0;
  };
  const medianWidth = median(widths);
  const medianHeight = median(heights);
  const columns = cluster(records.map(record => (record.bbox[0] + record.bbox[2]) / 2), Math.max(14, medianWidth * 0.42));
  const rows = cluster(records.map(record => (record.bbox[1] + record.bbox[3]) / 2), Math.max(14, medianHeight * 0.45));
  const bbox = unionBbox(records.map(record => record.bbox));
  const cells = new Set();
  for (const record of records) {
    const cx = (record.bbox[0] + record.bbox[2]) / 2;
    const cy = (record.bbox[1] + record.bbox[3]) / 2;
    const c = columns.reduce((best, item, index) => Math.abs(item.center - cx) < Math.abs(columns[best].center - cx) ? index : best, 0);
    const r = rows.reduce((best, item, index) => Math.abs(item.center - cy) < Math.abs(rows[best].center - cy) ? index : best, 0);
    cells.add(`${r}:${c}`);
  }
  const coefficient = values => {
    const mean = values.reduce((sum, item) => sum + item, 0) / Math.max(1, values.length);
    if (!mean) return Infinity;
    const variance = values.reduce((sum, item) => sum + ((item - mean) ** 2), 0) / Math.max(1, values.length);
    return Math.sqrt(variance) / mean;
  };
  return {
    bbox,
    rows: rows.length,
    columns: columns.length,
    occupancy: cells.size / Math.max(1, rows.length * columns.length),
    widthCv: coefficient(widths),
    heightCv: coefficient(heights),
    coverageWidth: bbox ? (bbox[2] - bbox[0]) / pageWidth : 0,
    coverageHeight: bbox ? (bbox[3] - bbox[1]) / pageHeight : 0
  };
}

function isWithin(box, bounds, margin = 0) {
  return !!(box && bounds && box[0] >= bounds[0] - margin && box[1] >= bounds[1] - margin
    && box[2] <= bounds[2] + margin && box[3] <= bounds[3] + margin);
}

function captionHasPanelPair(caption, texts, bounds, records) {
  const labels = new Set([...String(caption.text || '').matchAll(/\(([a-z])\)/gi)].map(match => match[1].toLowerCase()));
  for (const node of texts) {
    if (!['chart_caption', 'image_caption'].includes(node.type) || !figureLabel(node.text)) continue;
    if (node.bbox && (intersection(bounds, node.bbox) > 0
      || (records?.length && isLocalFigureLabel(node, records) && isPanelTextNearRecords(node, records)))) {
      labels.add(node.text.replace(/[^a-z]/gi, '').toLowerCase());
    }
  }
  return labels.size >= 2;
}

function captionPanelLabels(text) {
  const labels = new Set([...String(text || '').matchAll(/\(([a-z])\)/gi)].map(match => match[1].toLowerCase()));
  for (const match of String(text || '').matchAll(/\(([a-z])\)\s*(?:-|–|to)\s*\(([a-z])\)/gi)) {
    const first = match[1].toLowerCase().charCodeAt(0);
    const last = match[2].toLowerCase().charCodeAt(0);
    if (Math.abs(last - first) > 5) continue;
    const step = first <= last ? 1 : -1;
    for (let code = first; ; code += step) {
      labels.add(String.fromCharCode(code));
      if (code === last) break;
    }
  }
  return labels;
}

function panelLabelToken(text) {
  const match = String(text || '').trim().match(/^\(?\s*([a-z])\s*\)?\.?$/i);
  return match ? match[1].toLowerCase() : null;
}

function hasMixedSpanPanelLabels(caption, texts, records, bounds) {
  const required = ['a', 'b', 'c', 'd'];
  const captionLabels = captionPanelLabels(caption.text);
  if (!required.every(label => captionLabels.has(label))) return false;
  const layoutLabels = new Set();
  for (const node of texts) {
    if (!['chart_caption', 'image_caption'].includes(node.type) || !node.bbox || !isPanelTextNearRecords(node, records)) continue;
    const label = panelLabelToken(node.text);
    if (label && intersection(bounds, node.bbox) > 0) layoutLabels.add(label);
  }
  return required.every(label => layoutLabels.has(label));
}

function hasBodyTextInsideFigureEnvelope(texts, records, caption) {
  const imageBounds = unionBbox(records.map(record => record.bbox));
  if (!imageBounds || !caption?.bbox) return true;
  const region = [imageBounds[0] - 8, imageBounds[1] - 6, imageBounds[2] + 8, caption.bbox[1] + 2];
  return texts.some(node => ['text', 'title'].includes(node.type) && node.bbox
    && !FULL_CAPTION_RE.test(node.text) && intersection(region, node.bbox) > 0);
}

function classifyMixedSpanPanelGrid(records, caption, texts, pageWidth, pageHeight, stats, pageObject) {
  if (records.length !== 3 || !caption?.bbox || pageHasTable(pageObject)) return null;
  if (caption.bbox[1] - stats.bbox[3] < -6 || caption.bbox[1] - stats.bbox[3] > 36) return null;
  const imageBounds = stats.bbox;
  const edgeAllowance = Math.max(14, pageWidth * 0.04);
  if (Math.abs(caption.bbox[0] - imageBounds[0]) > edgeAllowance
    || Math.abs(caption.bbox[2] - imageBounds[2]) > edgeAllowance
    || (caption.bbox[2] - caption.bbox[0]) / pageWidth < 0.55) return null;
  if (!hasMixedSpanPanelLabels(caption, texts, records, imageBounds)
    || hasBodyTextInsideFigureEnvelope(texts, records, caption)
    || bodyTextBarriers(texts, records, pageWidth).length) return null;

  const sortedByHeight = records.slice().sort((a, b) =>
    (b.bbox[3] - b.bbox[1]) - (a.bbox[3] - a.bbox[1]));
  const tall = sortedByHeight[0];
  const shorts = sortedByHeight.slice(1).sort((a, b) => a.bbox[1] - b.bbox[1]);
  const tallWidth = tall.bbox[2] - tall.bbox[0];
  const tallHeight = tall.bbox[3] - tall.bbox[1];
  const shortHeights = shorts.map(record => record.bbox[3] - record.bbox[1]);
  const shortWidths = shorts.map(record => record.bbox[2] - record.bbox[0]);
  const shortHeight = shortHeights.reduce((sum, value) => sum + value, 0) / shortHeights.length;
  const shortWidth = shortWidths.reduce((sum, value) => sum + value, 0) / shortWidths.length;
  if (shortHeight <= 0 || shortWidth <= 0 || tallWidth <= 0) return null;
  if (tallHeight / shortHeight < 1.7 || tallHeight / shortHeight > 2.3) return null;
  if (Math.min(...shortHeights) / Math.max(...shortHeights) < 0.8
    || Math.min(...shortWidths) / Math.max(...shortWidths) < 0.82
    || tallWidth / shortWidth < 0.82 || tallWidth / shortWidth > 1.22
    || stats.coverageWidth < 0.55 || stats.coverageHeight < 0.35
    || stats.widthCv > 0.2) return null;

  const [top, bottom] = shorts;
  const topHeight = top.bbox[3] - top.bbox[1];
  const shortColumnCenter = (top.bbox[0] + top.bbox[2] + bottom.bbox[0] + bottom.bbox[2]) / 4;
  const tallColumnCenter = (tall.bbox[0] + tall.bbox[2]) / 2;
  const shortCenterDelta = Math.abs((top.bbox[0] + top.bbox[2] - bottom.bbox[0] - bottom.bbox[2]) / 2);
  const shortHorizontalOverlap = Math.max(0, Math.min(top.bbox[2], bottom.bbox[2]) - Math.max(top.bbox[0], bottom.bbox[0]));
  const shortVerticalGap = bottom.bbox[1] - top.bbox[3];
  const columnGap = Math.max(0, top.bbox[0] - tall.bbox[2], tall.bbox[0] - top.bbox[2]);
  const tallShortHorizontalOverlap = Math.max(0,
    Math.min(tall.bbox[2], top.bbox[2]) - Math.max(tall.bbox[0], top.bbox[0]));
  if (shortCenterDelta > shortWidth * 0.16
    || shortHorizontalOverlap / shortWidth < 0.82
    || shortVerticalGap < -topHeight * 0.08 || shortVerticalGap > topHeight * 0.22
    || tall.bbox[1] > top.bbox[1] + topHeight * 0.15
    || tall.bbox[3] < bottom.bbox[3] - topHeight * 0.15
    || Math.abs(tallColumnCenter - shortColumnCenter) < shortWidth * 0.72
    || tallShortHorizontalOverlap / Math.min(tallWidth, shortWidth) > 0.12
    || columnGap > pageWidth * 0.1) return null;

  return { mode: 'mixed-span-panel-grid', stats, bounds: imageBounds, rows: 2, columns: 2 };
}

function isTwoPanelPair(records, caption, texts, pageWidth, pageHeight, stats) {
  if (records.length !== 2 || !caption.fullWidth || !caption.ownerPaths.length) return false;
  const gap = caption.bbox[1] - stats.bbox[3];
  if (gap < -6 || gap > 40 || !captionHasPanelPair(caption, texts, stats.bbox, records)) return false;
  const [a, b] = records.map(record => record.bbox);
  const verticalOverlap = Math.max(0, Math.min(a[3], b[3]) - Math.max(a[1], b[1])) / Math.min(a[3] - a[1], b[3] - b[1]);
  const horizontalOverlap = Math.max(0, Math.min(a[2], b[2]) - Math.max(a[0], b[0])) / Math.min(a[2] - a[0], b[2] - b[0]);
  const sideBySide = verticalOverlap >= 0.55 && Math.abs(a[1] - b[1]) <= pageHeight * 0.08;
  const stacked = horizontalOverlap >= 0.55 && Math.abs(a[0] - b[0]) <= pageWidth * 0.08;
  return (sideBySide || stacked) && stats.coverageWidth >= 0.48 && stats.coverageHeight >= 0.14
    && stats.widthCv <= 0.48 && stats.heightCv <= 0.48;
}

function classifyGroup(records, caption, texts, pageWidth, pageHeight, stats, pageObject) {
  const mixedSpan = classifyMixedSpanPanelGrid(records, caption, texts, pageWidth, pageHeight, stats, pageObject);
  if (mixedSpan) return mixedSpan;
  const gap = caption.bbox[1] - stats.bbox[3];
  const fullCaption = caption.fullWidth && gap >= -6 && gap <= 40;
  const twoPanel = isTwoPanelPair(records, caption, texts, pageWidth, pageHeight, stats);
  const labelledSmallGrid = records.length >= 3 && records.length <= 5 && fullCaption
    && captionPanelLabels(caption.text).size === records.length
    && stats.rows * stats.columns >= records.length && stats.occupancy >= 0.8
    && stats.widthCv <= 0.35 && stats.heightCv <= 0.35
    && stats.coverageWidth >= 0.48 && stats.coverageHeight >= 0.14
    && !hasBodyTextInsideFigureEnvelope(texts, records, caption)
    && !hasTableInsideFigure(pageObject, stats.bbox);
  const grid = records.length >= 6 && stats.rows >= 2 && stats.columns >= 2
    && stats.occupancy >= 0.62 && stats.widthCv <= 0.48 && stats.heightCv <= 0.48
    && stats.coverageWidth >= 0.5 && stats.coverageHeight >= 0.42 && fullCaption;
  const top = Math.max(0, stats.bbox[1] - 30);
  const region = [caption.bbox[0], top, caption.bbox[2], caption.bbox[1]];
  const denseText = texts.filter(item => {
    const width = item.bbox ? item.bbox[2] - item.bbox[0] : Infinity;
    const height = item.bbox ? item.bbox[3] - item.bbox[1] : Infinity;
    return item.bbox && !FULL_CAPTION_RE.test(item.text)
      && isWithin(item.bbox, region, 1)
      && width <= pageWidth * 0.62 && height <= 80
      && item.text.trim().length >= 10
      && !['image_caption', 'chart_caption'].includes(item.type);
  });
  const denseRows = new Set(denseText.map(item => Math.round(((item.bbox[1] + item.bbox[3]) / 2) / 18))).size;
  const dense = records.length >= 8 && stats.rows >= 4 && stats.columns >= 2
    && stats.coverageWidth >= 0.58 && stats.coverageHeight >= 0.55 && fullCaption
    && denseText.length >= 8 && denseRows >= 4;
  if (!grid && !dense && !twoPanel && !labelledSmallGrid) return null;

  const mode = dense ? 'dense-text-grid' : (grid || labelledSmallGrid) ? 'multi-panel-grid' : 'two-panel-figure';
  const bounds = unionBbox([stats.bbox, ...denseText.map(item => item.bbox)]);
  return { mode, stats, bounds };
}

function hasTableInsideFigure(pageObject, bounds) {
  const visit = node => {
    if (/^table(?:_body)?$/i.test(String(node?.type || '')) && validBbox(node.bbox)
      && intersection(node.bbox, bounds) > 0) return true;
    return (Array.isArray(node?.blocks) ? node.blocks : []).some(visit);
  };
  return (Array.isArray(pageObject?.preproc_blocks) ? pageObject.preproc_blocks : []).some(visit);
}

function classifyContinuationGroup(records, caption, texts, pageWidth, stats) {
  const gap = caption.bbox[1] - stats.bbox[3];
  const panelCaptions = texts.filter(item => ['chart_caption', 'image_caption'].includes(item.type)
    && !FULL_CAPTION_RE.test(item.text) && isPurePanelCaption(item.text) && isPanelTextNearRecords(item, records));
  const regular = records.length >= 3 && records.length <= 6 && gap >= -6 && gap <= 28
    && new Set(records.map(record => record.type)).size === 1
    && stats.rows >= 2 && stats.columns >= 2 && stats.occupancy >= 0.55
    && stats.widthCv <= 0.4 && stats.heightCv <= 0.4
    && stats.coverageWidth >= 0.5 && stats.coverageHeight >= 0.24
    && panelCaptions.length >= 1;
  if (!regular) return null;
  return { mode: 'continued-panel-grid', stats, bounds: unionBbox([stats.bbox, ...panelCaptions.map(item => item.bbox)]) };
}

function escapeXml(text) {
  return String(text).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;').replace(/'/g, '&apos;');
}

function imageMime(imagePath, asset) {
  if (typeof asset?.mime === 'string' && asset.mime.startsWith('image/')) return asset.mime;
  const ext = path.extname(normalizePath(imagePath)).toLowerCase();
  if (ext === '.jpg' || ext === '.jpeg') return 'image/jpeg';
  if (ext === '.webp') return 'image/webp';
  if (ext === '.gif') return 'image/gif';
  if (ext === '.svg') return 'image/svg+xml';
  return 'image/png';
}

function dataUri(imagePath, asset) {
  const bytes = dataBuffer(asset?.data);
  if (!bytes?.length) return null;
  return `data:${imageMime(imagePath, asset)};base64,${bytes.toString('base64')}`;
}

function overlapRatio(boxA, boxB) {
  const size = area(boxA);
  return size ? intersection(boxA, boxB) / size : 0;
}

function textSvg(node) {
  const bbox = node.bbox;
  const text = String(node.text || '').replace(/\s+/g, ' ').trim();
  if (!bbox || !text) return '';
  const height = bbox[3] - bbox[1];
  const fontSize = Math.max(5, Math.min(24, height * 0.78));
  const x = bbox[0];
  const y = bbox[3] - Math.max(1, height * 0.08);
  const weight = node.type === 'title' ? '700' : '400';
  const plain = text.replace(/<\/?(?:sup|sub)>/gi, '');
  return `<text x="${x}" y="${y}" font-family="Arial, sans-serif" font-size="${fontSize}" font-weight="${weight}" fill="#111">${escapeXml(plain)}</text>`;
}

function isPanelTextNearRecords(item, records) {
  if (!item?.bbox) return false;
  return records.some(record => {
    const [x0, y0, x1, y1] = record.bbox;
    const [tx0, ty0, tx1, ty1] = item.bbox;
    const horizontalGap = Math.max(0, x0 - tx1, tx0 - x1);
    const verticalGap = Math.max(0, y0 - ty1, ty0 - y1);
    return horizontalGap <= 16 && verticalGap <= 18;
  });
}

function svgForGroup(records, textNodes, bounds, assetMap) {
  const width = Math.max(1, bounds[2] - bounds[0]);
  const height = Math.max(1, bounds[3] - bounds[1]);
  const scale = 3;
  const elements = [`<rect x="${bounds[0]}" y="${bounds[1]}" width="${width}" height="${height}" fill="#fff"/>`];
  for (const record of records.slice().sort((a, b) => a.bbox[1] - b.bbox[1] || a.bbox[0] - b.bbox[0])) {
    const asset = resolveAsset(assetMap, record.path);
    const uri = dataUri(record.path, asset);
    if (!uri) return { error: `missing image bytes for ${record.path}` };
    const [x0, y0, x1, y1] = record.bbox;
    elements.push(`<image x="${x0}" y="${y0}" width="${x1 - x0}" height="${y1 - y0}" preserveAspectRatio="none" href="${uri}"/>`);
  }
  const overlay = [];
  const texts = [];
  for (const node of textNodes) {
    if (!node.bbox || !node.text.trim()) continue;
    const containedByImage = records.some(record => overlapRatio(node.bbox, record.bbox) >= 0.88);
    if (containedByImage) continue;
    const partialImageOverlap = records.some(record => overlapRatio(node.bbox, record.bbox) > 0.08);
    if (partialImageOverlap) {
      const [x0, y0, x1, y1] = node.bbox;
      overlay.push(`<rect x="${x0}" y="${y0}" width="${x1 - x0}" height="${y1 - y0}" fill="#fff"/>`);
    }
    texts.push(textSvg(node));
  }
  const content = elements.concat(overlay, texts).join('');
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${Math.ceil(width * scale)}" height="${Math.ceil(height * scale)}" viewBox="${bounds[0]} ${bounds[1]} ${width} ${height}"><style>text{dominant-baseline:alphabetic}</style>${content}</svg>`;
  return { uri: `data:image/svg+xml;base64,${Buffer.from(svg, 'utf8').toString('base64')}`, svg, bounds };
}

function captionEndAfter(markdown, start) {
  const blank = markdown.indexOf('\n\n', start);
  return blank >= 0 ? blank : markdown.length;
}

function captionFigureNumber(text) {
  const match = String(text || '').match(FIGURE_CAPTION_LABEL_RE);
  const number = match?.[1] || match?.[2];
  return number ? number.replace(/\s+/g, '').toUpperCase() : null;
}

function findIndependentCaptionLine(markdown, caption, after) {
  const number = captionFigureNumber(caption?.text);
  if (!number) return null;
  const escapedNumber = escapeRegExp(number);
  const linePattern = new RegExp(
    `^[ \\t]*(?:#{1,6}[ \\t]+)?(?:Fig(?:ure)?\\.?[ \\t]*${escapedNumber}|图[ \\t]*${escapedNumber})(?=[ \\t.:：)）\\-]|$)[^\\r\\n]*`,
    'gim'
  );
  let match;
  while ((match = linePattern.exec(markdown))) {
    if (match.index < Math.max(0, after - 100)) continue;
    const labelMatch = match[0].match(FIGURE_CAPTION_LABEL_RE);
    const remainder = labelMatch ? match[0].slice(labelMatch.index + labelMatch[0].length).trim() : '';
    if (remainder.length < 8) continue;
    const start = match.index;
    const end = captionEndAfter(markdown, start);
    return { start, end, raw: markdown.slice(start, end) };
  }
  return null;
}

function findCaptionOccurrence(markdown, caption, after) {
  const captionTextNodes = collectTextSpans([caption.node])
    .map(item => item.text.trim()).filter(text => text && FULL_CAPTION_RE.test(text));
  const phrases = captionTextNodes.length ? captionTextNodes : [caption.text];
  for (const phrase of phrases) {
    const chunk = phrase.slice(0, Math.min(phrase.length, 70));
    const matches = textRanges(markdown, chunk, Math.max(0, after - 100));
    if (matches.length) {
      const match = matches.find(item => item.start >= after - 100) || matches[0];
      const start = match.start;
      return { start, end: captionEndAfter(markdown, start), raw: markdown.slice(start, captionEndAfter(markdown, start)) };
    }
  }
  return findIndependentCaptionLine(markdown, caption, after);
}

function findCaptionOccurrenceForRecords(markdown, caption, records) {
  const captionTextNodes = collectTextSpans([caption.node])
    .map(item => item.text.trim()).filter(text => text && FULL_CAPTION_RE.test(text));
  const phrases = captionTextNodes.length ? captionTextNodes : [caption.text];
  const occurrences = new Map();
  for (const phrase of phrases) {
    const chunk = phrase.slice(0, Math.min(phrase.length, 70));
    for (const range of textRanges(markdown, chunk)) {
      if (!occurrences.has(range.start)) {
        const end = captionEndAfter(markdown, range.start);
        occurrences.set(range.start, { start: range.start, end, raw: markdown.slice(range.start, end) });
      }
    }
  }
  if (!occurrences.size) {
    const fallback = findCaptionOccurrence(markdown, caption, 0);
    return fallback ? { caption: fallback, refs: markdownOccurrencesForRecords(markdown, records, fallback.start) } : null;
  }

  const scored = [...occurrences.values()].map(match => {
    const refs = markdownOccurrencesForRecords(markdown, records, match.start);
    const lastRefEnd = refs.refs.length ? Math.max(...refs.refs.map(ref => ref.end)) : -Infinity;
    const firstRefStart = refs.refs.length ? Math.min(...refs.refs.map(ref => ref.start)) : Infinity;
    return {
      caption: match,
      refs,
      missingCount: refs.missing.length,
      refGap: Number.isFinite(lastRefEnd) ? Math.max(0, match.start - lastRefEnd) : Infinity,
      refSpan: Number.isFinite(firstRefStart) ? match.start - firstRefStart : Infinity
    };
  });
  scored.sort((a, b) => a.missingCount - b.missingCount || a.refGap - b.refGap || a.refSpan - b.refSpan);
  return scored[0];
}

function findOccurrenceForText(markdown, textNode, start, end, refs, claimed = new Set()) {
  const rawText = String(textNode.text || '').trim();
  if (!rawText) return null;
  const matches = textRanges(markdown, rawText, start, end);
  if (!matches.length) return null;
  const filtered = matches.filter(match => {
    if (claimed.has(`${match.start}:${match.end}`)) return false;
    if (rawText.length > 3) return true;
    const line = markdown.slice(lineStart(markdown, match.start), markdown.indexOf('\n', match.end) < 0 ? match.end : markdown.indexOf('\n', match.end)).trim();
    return line.replace(/^#{1,6}\s*/, '').trim() === rawText;
  });
  if (!filtered.length) return null;
  return filtered.sort((a, b) => nearestRefDistance(a, refs) - nearestRefDistance(b, refs))[0];
}

function bodyInsertionOffset(markdown, textNodes, groupTop, captionStart, refs) {
  const firstRef = Math.min(...refs.map(ref => ref.start));
  const preceding = textNodes.filter(node => node.bbox && node.bbox[3] <= groupTop + 1
    && ['text', 'title'].includes(node.type) && !FULL_CAPTION_RE.test(node.text));
  const matches = preceding.map(node => findOccurrenceForText(markdown, node, 0, captionStart, refs)).filter(Boolean);
  const latest = matches.sort((a, b) => b.end - a.end)[0];
  if (!latest || !refs.some(ref => ref.start < latest.start)) return firstRef;
  const paragraphEnd = markdown.indexOf('\n\n', latest.end);
  return paragraphEnd >= 0 && paragraphEnd < captionStart ? paragraphEnd : latest.end;
}

function isInsideTable(markdown, range) {
  const lower = markdown.toLowerCase();
  const open = lower.lastIndexOf('<table', range.start);
  const close = lower.lastIndexOf('</table>', range.start);
  if (open > close && lower.indexOf('</table>', range.end) >= 0) return true;
  const start = lineStart(markdown, range.start);
  const next = markdown.indexOf('\n', range.end);
  const line = markdown.slice(start, next < 0 ? markdown.length : next).trim();
  return /^\|.*\|$/.test(line);
}

function standalonePanelLabelRanges(markdown, textNodes, imageRefRanges, captionStart, records, allowMixedSpanStart = null) {
  const result = [];
  const seen = new Set();
  for (const node of textNodes) {
    const text = String(node.text || '').replace(/\s+/g, ' ').trim();
    if (!['image_caption', 'chart_caption'].includes(node.type)
      || !PANEL_LABEL_RE.test(text)
      || !isLocalFigureLabel(node, records)
      || !isPanelTextNearRecords(node, records)) continue;
    for (const range of textRanges(markdown, text, 0, captionStart)) {
      const line = markdown.slice(lineStart(markdown, range.start), markdown.indexOf('\n', range.end) < 0
        ? markdown.length : markdown.indexOf('\n', range.end)).trim();
      if (line !== text || isInsideTable(markdown, range)) continue;
      const withinValidatedMixedSpan = Number.isFinite(allowMixedSpanStart)
        && range.start >= allowMixedSpanStart && range.end <= captionStart;
      const adjacentToGroupImage = withinValidatedMixedSpan || imageRefRanges.some(ref => {
        if (range.end <= ref.start) {
          const between = markdown.slice(range.end, ref.start);
          return between.length <= 128 && /^\s*$/.test(between);
        }
        if (ref.end <= range.start) {
          const between = markdown.slice(ref.end, range.start);
          return between.length <= 128 && /^\s*$/.test(between);
        }
        return false;
      });
      const key = `${range.start}:${range.end}`;
      if (adjacentToGroupImage && !seen.has(key)) {
        seen.add(key);
        result.push(range);
      }
    }
  }
  return result;
}

function applyGroup(markdown, imageRefRanges, textNodes, captionBlock, insertAt, newPath, records, options = {}) {
  const scopeStart = Math.max(0, Math.min(insertAt, ...imageRefRanges.map(range => range.start)) - 1200);
  const groupStart = Math.min(...imageRefRanges.map(range => range.start));
  const scopeEnd = captionBlock.start;
  const removals = [...imageRefRanges, captionBlock];
  const standalonePanelLabels = standalonePanelLabelRanges(markdown, textNodes, imageRefRanges, scopeEnd, records,
    options.allowMixedSpanPanelLabels ? options.mixedSpanStart : null);
  removals.push(...standalonePanelLabels.map(range => extendMarkdownHeading(markdown, range)));
  const standalonePanelLabelValues = new Set(textNodes.filter(node =>
    ['image_caption', 'chart_caption'].includes(node.type)
      && PANEL_LABEL_RE.test(String(node.text || '').replace(/\s+/g, ' ').trim())
      && isLocalFigureLabel(node, records)
      && isPanelTextNearRecords(node, records)
  ).map(node => String(node.text || '').replace(/\s+/g, ' ').trim()));
  const textByValue = new Map();
  for (const node of textNodes) {
    const text = String(node.text || '').trim();
    if (!text || standalonePanelLabelValues.has(text.replace(/\s+/g, ' ').trim())) continue;
    if (!textByValue.has(text)) textByValue.set(text, []);
    textByValue.get(text).push(node);
  }
  for (const [text, nodes] of textByValue) {

    const matches = textRanges(markdown, text, groupStart, scopeEnd)
      .filter(range => !isInsideTable(markdown, range));
    if (matches.length) {
      removals.push(...matches.map(range => extendMarkdownHeading(markdown, range)));
      continue;
    }

    const claimed = new Set();
    for (const node of nodes) {
      const range = findOccurrenceForText(markdown, node, scopeStart, groupStart, imageRefRanges, claimed);
      if (!range) continue;
      claimed.add(`${range.start}:${range.end}`);
      removals.push(extendMarkdownHeading(markdown, range));
    }
  }
  const separator = insertAt > 0 && !/[\r\n]/.test(markdown[insertAt - 1]) ? '\n\n' : '';
  const replacement = `${separator}![](${newPath})\n\n${captionBlock.raw.trim()}\n\n`;
  return applyRemovals(markdown, removals, insertAt, replacement);
}

function markdownOccurrencesForRecords(markdown, records, captionStart) {
  const refs = markdownImageRefs(markdown);
  const result = [];
  const missing = [];
  const counts = new Map();
  for (const record of records) counts.set(record.path, (counts.get(record.path) || 0) + 1);
  for (const [imagePath, count] of counts) {
    const matches = refsForPath(refs, imagePath).filter(ref => ref.end <= captionStart);
    const selected = matches.slice(-count);
    if (selected.length < count || (selected.length && captionStart - selected[0].start > 20000)) {
      missing.push(imagePath);
    } else {
      result.push(...selected);
    }
  }
  const unique = new Map();
  for (const ref of result) unique.set(`${ref.start}:${ref.end}`, ref);
  return { refs: [...unique.values()].sort((a, b) => a.start - b.start), missing };
}

function mixedSpanMarkdownCleanStart(markdown, records, refs, textNodes, captionStart) {
  if (refs.length !== records.length) return null;
  const firstRef = Math.min(...refs.map(ref => ref.start));
  let start = firstRef;
  if (!Number.isFinite(firstRef) || firstRef >= captionStart) return null;

  const preRefLabels = [];
  for (const node of textNodes) {
    if (!['chart_caption', 'image_caption'].includes(node.type)) continue;
    const normalized = String(node.text || '').replace(/\s+/g, ' ').trim();
    if (!PANEL_LABEL_RE.test(normalized)) continue;
    for (const range of textRanges(markdown, node.text, Math.max(0, firstRef - 512), firstRef)) {
      const lineStartIndex = lineStart(markdown, range.start);
      const newline = markdown.indexOf('\n', range.end);
      const line = markdown.slice(lineStartIndex, newline < 0 ? markdown.length : newline).trim().replace(/\s+/g, ' ');
      if (line === normalized && !isInsideTable(markdown, range)) preRefLabels.push(range);
    }
  }
  if (preRefLabels.length) {
    const earliest = Math.min(...preRefLabels.map(range => range.start));
    let precedingResidue = markdown.slice(earliest, firstRef);
    for (const range of preRefLabels.slice().sort((a, b) => a.start - b.start).reverse()) {
      const localStart = range.start - earliest;
      const localEnd = range.end - earliest;
      precedingResidue = precedingResidue.slice(0, localStart) + precedingResidue.slice(localEnd);
    }
    if (/[\p{L}\p{N}]/u.test(precedingResidue)) return null;
    start = earliest;
  }

  if (markdownTableRanges(markdown).some(range => range.start < captionStart && range.end > start)) return null;

  const removals = refs.filter(ref => ref.start >= start && ref.end <= captionStart).slice();
  for (const node of textNodes) {
    if (!['chart_caption', 'image_caption', 'chart_footnote'].includes(node.type) || !String(node.text || '').trim()) continue;
    const normalized = String(node.text).replace(/\s+/g, ' ').trim();
    for (const range of textRanges(markdown, node.text, start, captionStart)) {
      if (isInsideTable(markdown, range)) continue;
      const lineStartIndex = lineStart(markdown, range.start);
      const newline = markdown.indexOf('\n', range.end);
      const line = markdown.slice(lineStartIndex, newline < 0 ? markdown.length : newline).trim().replace(/\s+/g, ' ');
      if (line === normalized) removals.push(range);
    }
  }

  const merged = removals.sort((a, b) => a.start - b.start || a.end - b.end).filter((range, index, all) =>
    !index || range.start >= all[index - 1].end);
  let residue = markdown.slice(start, captionStart);
  for (const range of merged.slice().reverse()) {
    const localStart = range.start - start;
    const localEnd = range.end - start;
    residue = residue.slice(0, localStart) + residue.slice(localEnd);
  }
  return /[\p{L}\p{N}]/u.test(residue) ? null : start;
}

function internalTextForGroup(textNodes, candidate, pageWidth) {
  const [x0, y0, x1, y1] = candidate.bounds;
  const panelCaptions = textNodes.filter(node => ['chart_caption', 'image_caption'].includes(node.type)
    && !FULL_CAPTION_RE.test(node.text)
    && (isPurePanelCaption(node.text) || isLocalFigureLabel(node, candidate.records || []))
    && !(candidate.caption?.bbox && overlapRatio(node.bbox, candidate.caption.bbox) >= 0.8)
    && isPanelTextNearRecords(node, candidate.records || []));
  if (candidate.mode === 'mixed-span-panel-grid') {
    const panelFootnotes = textNodes.filter(node => node.type === 'chart_footnote' && node.bbox
      && isPanelTextNearRecords(node, candidate.records || []));
    return [...panelCaptions, ...panelFootnotes];
  }
  if (candidate.mode === 'dense-text-grid') {
    return [...panelCaptions, ...textNodes.filter(node => node.bbox && !FULL_CAPTION_RE.test(node.text)
      && ['text', 'title'].includes(node.type)
      && node.text.trim().length >= 1
      && isWithin(node.bbox, [x0 - 8, y0 - 30, x1 + 8, y1 + 2], 2)
      && (isWithin(node.bbox, candidate.stats?.bbox, 12)
        || (isPanelTextNearRecords(node, candidate.records || [])
          && (node.bbox[2] - node.bbox[0]) <= pageWidth * 0.65
          && (node.bbox[3] - node.bbox[1]) <= 80))
      && (node.bbox[2] - node.bbox[0]) <= pageWidth * 0.65)];
  }
  return panelCaptions;
}

function bodyTextBarriers(texts, records, pageWidth) {
  return texts.filter(item => {
    const box = item.bbox;
    if (!box || !['text', 'title'].includes(item.type) || item.text.trim().length < 40) return false;
    if (box[2] - box[0] < pageWidth * 0.72 || box[3] - box[1] > 130) return false;
    return records.some(record => record.bbox[3] <= box[1] + 2)
      && records.some(record => record.bbox[1] >= box[3] - 2);
  }).sort((a, b) => a.bbox[1] - b.bbox[1]);
}

function figureCaptionKey(page, caption) {
  return `${page}|${caption.bbox.join(',')}|${caption.text}`;
}

function isIndependentCaption(caption) {
  const type = String(caption?.node?.type || '').toLowerCase();
  if (['image_caption', 'chart_caption', 'table_caption'].includes(type)) return true;
  return ['text', 'title'].includes(type)
    && FIGURE_CAPTION_PREFIX_RE.test(String(caption?.text || ''))
    && hasCaptionLabelSeparator(caption?.text);
}

function hasLayoutType(nodes, targetTypes) {
  const wanted = new Set(targetTypes);
  const visit = node => {
    if (!node || typeof node !== 'object') return false;
    if (wanted.has(String(node.type || '').toLowerCase())) return true;
    return (Array.isArray(node.blocks) ? node.blocks : []).some(visit);
  };
  return (Array.isArray(nodes) ? nodes : []).some(visit);
}

function pageHasTable(pageObject) {
  return ['preproc_blocks', 'para_blocks'].some(source =>
    hasLayoutType(pageObject?.[source], ['table', 'table_body', 'table_caption']));
}

function flowchartPageTextBlocks(pageObject) {
  const result = [];
  const visit = node => {
    if (!node || typeof node !== 'object') return;
    const type = String(node.type || '').toLowerCase();
    const text = nodeOwnText(node);
    const bbox = validBbox(node.bbox);
    if (text && bbox && ['text', 'title'].includes(type)) result.push({ text, bbox, type });
    for (const child of Array.isArray(node.blocks) ? node.blocks : []) visit(child);
  };
  for (const block of Array.isArray(pageObject?.preproc_blocks) ? pageObject.preproc_blocks : []) visit(block);
  return result;
}

function clampBbox(box, pageWidth, pageHeight) {
  const valid = validBbox(box);
  if (!valid || !Number.isFinite(pageWidth) || !Number.isFinite(pageHeight)) return null;
  const clamped = [
    Math.max(0, valid[0]), Math.max(0, valid[1]),
    Math.min(pageWidth, valid[2]), Math.min(pageHeight, valid[3])
  ];
  return validBbox(clamped);
}

function bboxDistance(a, b) {
  const dx = Math.max(0, a[0] - b[2], b[0] - a[2]);
  const dy = Math.max(0, a[1] - b[3], b[1] - a[3]);
  return Math.hypot(dx, dy);
}

function markdownRefsNearTextNode(node, records, refs) {
  if (!node?.bbox || !records.length) return refs;
  const distances = records.map(record => ({ record, distance: bboxDistance(node.bbox, record.bbox) }));
  const nearest = Math.min(...distances.map(item => item.distance));
  if (nearest > 60) return refs;
  const tolerance = Math.max(8, nearest * 0.2);
  const nearbyPaths = new Set(distances.filter(item => item.distance <= nearest + tolerance)
    .map(item => item.record.path));
  const nearbyRefs = refs.filter(ref => [...nearbyPaths].some(imagePath => pathsMatch(imagePath, ref.path)));
  return nearbyRefs.length ? nearbyRefs : refs;
}

function flowchartBounds(records, texts, pageWidth, pageHeight) {
  const contentBounds = unionBbox([
    ...records.map(record => record.bbox),
    ...texts.map(item => item.nodeBbox || item.bbox)
  ]);
  if (!contentBounds) return null;
  const padding = 6;
  const bounds = clampBbox(paddedBbox(contentBounds, padding), pageWidth, pageHeight);
  if (!bounds) return null;
  bounds[0] = Math.floor(bounds[0]);
  bounds[1] = Math.floor(bounds[1]);
  bounds[2] = Math.ceil(bounds[2]);
  bounds[3] = Math.ceil(bounds[3]);
  const widthRatio = (bounds[2] - bounds[0]) / pageWidth;
  const heightRatio = (bounds[3] - bounds[1]) / pageHeight;
  const areaRatio = area(bounds) / (pageWidth * pageHeight);
  if (widthRatio < 0.65 || heightRatio < 0.68 || areaRatio < 0.5) return null;

  if (bounds[1] < pageHeight * 0.05 || bounds[3] > pageHeight * 0.95) return null;
  return bounds;
}

function crossPageFlowchartMarkdownMatch(markdown, records, textNodes, caption) {
  const captionRanges = textRanges(markdown, caption.text);
  if (captionRanges.length !== 1) return { reason: 'its figure caption is not unique in Markdown' };
  const captionRange = captionRanges[0];
  const imageMatches = markdownOccurrencesForRecords(markdown, records, captionRange.start);
  if (imageMatches.missing.length) return { reason: 'one or more source image references are missing or too far from the caption' };
  const refs = imageMatches.refs;
  if (!refs.length) return { reason: 'no local image references were found' };
  const firstRef = Math.min(...refs.map(ref => ref.start));
  if (captionRange.start - firstRef > 10000) return { reason: 'the image references are too far from the caption' };

  const selectedRefKeys = new Set(refs.map(ref => `${ref.start}:${ref.end}`));

  const claimed = new Set();
  const mappedTextRanges = [];
  const textSearchStart = Math.max(0, captionRange.start - 12000);
  for (const node of textNodes) {
    if (!node.text.trim() || node.text.trim().length > 160) return { reason: 'a text block is too long to treat as a workflow label' };
    const localRefs = markdownRefsNearTextNode(node, records, refs);
    const range = findOccurrenceForText(markdown, node, textSearchStart, captionRange.start, localRefs, claimed);
    if (!range) return { reason: 'one or more short labels could not be mapped uniquely to nearby Markdown' };
    if (range.start < firstRef - 800) return { reason: 'a text label occurs too far before the workflow image references' };
    claimed.add(`${range.start}:${range.end}`);
    mappedTextRanges.push(range);
  }

  const segmentStart = Math.min(firstRef, ...mappedTextRanges.map(range => range.start));
  if (captionRange.start - segmentStart > 10000) return { reason: 'workflow text and image references do not form one nearby Markdown segment' };
  const intervalImageRefs = markdownImageRefs(markdown).filter(ref => ref.start >= segmentStart && ref.end <= captionRange.start);
  if (intervalImageRefs.some(ref => !selectedRefKeys.has(`${ref.start}:${ref.end}`))) {
    return { reason: 'an unrelated image reference is interleaved with the workflow' };
  }
  const removalRanges = [...refs, ...mappedTextRanges.map(range => extendMarkdownHeading(markdown, range))];
  const ordered = removalRanges.slice().sort((a, b) => a.start - b.start || b.end - a.end);
  let cursor = segmentStart;
  let residue = '';
  for (const range of ordered) {
    if (range.end <= segmentStart || range.start >= captionRange.start) continue;
    const start = Math.max(segmentStart, range.start);
    const end = Math.min(captionRange.start, range.end);
    if (start > cursor) residue += markdown.slice(cursor, start);
    cursor = Math.max(cursor, end);
  }
  if (cursor < captionRange.start) residue += markdown.slice(cursor, captionRange.start);
  residue = residue.replace(/<!--[^]*?-->/g, '').replace(/<[^>]*>/g, '').replace(/[#*_`~>|•●\-]/g, '');
  if (/[\p{L}\p{N}]/u.test(residue)) return { reason: 'ordinary text remains between the workflow references and caption' };

  return {
    captionRange,
    refs,
    textRanges: mappedTextRanges,
    segmentStart
  };
}

function findCrossPageFlowcharts(layouts, markdown) {
  const candidates = [];
  const warnings = [];
  const pagesByIndex = new Map();
  for (const layout of layouts) {
    const pages = Array.isArray(layout.pdf_info) ? layout.pdf_info : [];
    pages.forEach((pageObject, arrayIndex) => {
      const page = Number.isInteger(pageObject.page_idx) ? pageObject.page_idx : arrayIndex;
      if (!pagesByIndex.has(page)) pagesByIndex.set(page, { pageObject, page });
    });
  }
  const pages = [...pagesByIndex.values()].sort((a, b) => a.page - b.page);
  const captionCounts = new Map();
  const captionsByPage = new Map();
  for (const item of pages) {
    const pageWidth = Array.isArray(item.pageObject.page_size) ? item.pageObject.page_size[0] : 0;
    const captions = collectFigureCaptions(item.pageObject, item.page, pageWidth);
    captionsByPage.set(item.page, captions);
    for (const caption of captions) {
      const number = captionFigureNumber(caption.text);
      if (number && !caption.continuation && isIndependentCaption(caption)) {
        captionCounts.set(number, (captionCounts.get(number) || 0) + 1);
      }
    }
  }

  for (const nextPage of pages) {
    const pageObject = nextPage.pageObject;
    const [pageWidth, pageHeight] = Array.isArray(pageObject.page_size) ? pageObject.page_size : [];
    if (!Number.isFinite(pageWidth) || !Number.isFinite(pageHeight)) continue;
    const captions = (captionsByPage.get(nextPage.page) || []).filter(isIndependentCaption);
    const caption = captions[0];
    if (!caption || caption.continuation || !FLOWCHART_CAPTION_RE.test(caption.text)
      || caption.bbox[1] > pageHeight * 0.1) continue;
    const previous = pagesByIndex.get(nextPage.page - 1);
    if (!previous) continue;

    const previousObject = previous.pageObject;
    const [previousWidth, previousHeight] = Array.isArray(previousObject.page_size) ? previousObject.page_size : [];
    const records = uniqueRecords(collectImageRecords(previousObject, previous.page, 'preproc_blocks'));
    const texts = collectTextSpans(previousObject.preproc_blocks).filter(item => item.text.trim());
    const textBlocks = flowchartPageTextBlocks(previousObject);
    const fail = reason => {
      if (records.length >= 4 || texts.length >= 8) {
        warnings.push(`page ${nextPage.page + 1}: cross-page flowchart was left in its original blocks because ${reason}; original blocks were kept`);
      }
    };

    if (CROSS_PAGE_CAPTION_RE.test(caption.text)) {
      fail('the caption explicitly marks a multi-page continuation');
      continue;
    }

    if (records.length < 8) { fail('the preceding page has fewer than eight image fragments'); continue; }
    if (texts.length < 12) { fail('the preceding page does not contain enough short text labels'); continue; }
    if (textBlocks.some(item => item.text.length > 160 || (item.text.length >= 80
      && item.bbox[2] - item.bbox[0] >= previousWidth * 0.72))) {
      fail('the preceding page contains a long or full-width body text block');
      continue;
    }
    if (pageHasTable(previousObject)) { fail('the preceding page contains a table'); continue; }
    if ((captionsByPage.get(previous.page) || []).some(isIndependentCaption)) {
      fail('the preceding page contains another independent figure caption');
      continue;
    }
    if (bodyTextBarriers(texts, records, previousWidth).length) { fail('the preceding page contains a body-text barrier'); continue; }
    if (records.some(record => record.type !== 'image' || area(record.bbox) > previousWidth * previousHeight * 0.08)) {
      fail('the preceding page contains a separately laid out figure rather than only fragmented image pieces');
      continue;
    }
    const bounds = flowchartBounds(records, texts, previousWidth, previousHeight);
    if (!bounds) { fail('the image and label geometry does not form a dominant page-spanning visual envelope'); continue; }

    const number = captionFigureNumber(caption.text);
    if (!number || captionCounts.get(number) !== 1) { fail('the next-page flowchart caption number is not unique'); continue; }
    if (caption.ownerPaths.some(ownerPath => records.some(record => pathsMatch(ownerPath, record.path)))) {
      fail('the next-page caption is already owned by a preceding-page image');
      continue;
    }
    const match = crossPageFlowchartMarkdownMatch(markdown, records, texts, caption);
    if (match.reason) { fail(match.reason); continue; }
    candidates.push({
      page: previous.page,
      pageSize: [previousWidth, previousHeight],
      nextPage: nextPage.page,
      caption,
      captionKey: figureCaptionKey(nextPage.page, caption),
      records,
      texts,
      bounds,
      ...match
    });
  }
  return { candidates: candidates.sort((a, b) => b.segmentStart - a.segmentStart), warnings };
}

async function restoreCrossPageFlowcharts(markdown, layouts, options, result) {
  const found = findCrossPageFlowcharts(layouts, markdown);
  result.warnings.push(...found.warnings);
  const consumedCaptions = new Set();
  let current = markdown;
  for (const candidate of found.candidates) {
    consumedCaptions.add(candidate.captionKey);
    const beforeRenderError = cancellationError(options.signal);
    if (beforeRenderError) throw beforeRenderError;
    if (typeof options.renderPdfRegion !== 'function') {
      result.warnings.push(`page ${candidate.nextPage + 1}: cross-page flowchart could not be restored because the original PDF-region renderer is unavailable; original blocks were kept`);
      continue;
    }
    let rendered;
    try {
      rendered = await options.renderPdfRegion({
        pageIndex: candidate.page,
        bbox: candidate.bounds.slice(),
        pageSize: candidate.pageSize.slice()
      });
    } catch (error) {
      const cancelled = cancellationError(options.signal, error);
      if (cancelled) throw cancelled;
      result.warnings.push(`page ${candidate.nextPage + 1}: cross-page flowchart PDF-region rendering failed (${error?.message || error}); original blocks were kept`);
      continue;
    }
    const afterRenderError = cancellationError(options.signal);
    if (afterRenderError) throw afterRenderError;
    const bytes = dataBuffer(Buffer.isBuffer(rendered) || rendered instanceof Uint8Array ? rendered : rendered?.data);
    const mime = String(rendered?.mime || 'image/png');
    if (!bytes?.length || !mime.startsWith('image/')) {
      result.warnings.push(`page ${candidate.nextPage + 1}: cross-page flowchart PDF-region renderer returned no image bytes; original blocks were kept`);
      continue;
    }

    const signature = crypto.createHash('sha256')
      .update(`${candidate.page}|${candidate.bounds.join(',')}|${candidate.records.map(record => `${record.path}:${record.bbox.join(',')}`).join('|')}`)
      .digest('hex').slice(0, 16);
    const name = `images/pptor-flowchart-${signature}.png`;
    const asset = { name, refs: [name], data: bytes, mime, layout: { page: candidate.page, bbox: candidate.bounds } };
    const removals = [
      ...candidate.refs,
      ...candidate.textRanges.map(range => extendMarkdownHeading(current, range))
    ];
    const nextMarkdown = applyRemovals(current, removals, candidate.segmentStart, `![](${name})\n\n`);
    if (!nextMarkdown || nextMarkdown === current) {
      result.warnings.push(`page ${candidate.nextPage + 1}: cross-page flowchart text and image references could not be replaced safely; original blocks were kept`);
      continue;
    }
    current = nextMarkdown;
    result.images.push(asset);
    result.repairedGroups.push({
      kind: 'cross-page-flowchart',
      page: candidate.page,
      caption: candidate.caption.text.slice(0, 160),
      fragments: candidate.records.length,
      bounds: candidate.bounds,
      asset: name,
      renderMethod: 'pdf-region'
    });
  }
  return { markdown: current, consumedCaptions };
}

function pathsMatch(a, b) {
  const keys = new Set(pathKeys(a));
  return pathKeys(b).some(key => keys.has(key));
}

function recordKey(record) {
  return `${record.page}|${normalizePath(record.path)}|${record.bbox.join(',')}`;
}

function cancellationError(signal, error) {
  if (signal?.cancelled || signal?.aborted || error?.cancelled || error?.name === 'AbortError'
    || error?.code === 'ERR_CANCELED') return error || signal?.reason || new Error('Figure rendering cancelled');
  return null;
}

function isPurePanelCaption(value) {
  const text = String(value || '').replace(/\s+/g, ' ').trim();
  if (!text) return false;
  if (PANEL_LABEL_RE.test(text)) return true;
  return text.length <= 100
    && (/^\(?[a-f]\)?(?:\s*[.:)-]\s*|\s+(?:n\s*=|sample(?:s| size)?\b|mean\b|median\b|p\s*[<=>]))/i.test(text)
      || /^LCZ\s+[A-G]\s*[:.-]\s*\S/i.test(text));
}

function isLocalFigureLabel(node, records) {
  if (!node || !['chart_caption', 'image_caption'].includes(node.type)
    || FULL_CAPTION_RE.test(node.text) || String(node.text || '').trim().length > 40 || !node.bbox
    || node.bbox[3] - node.bbox[1] > 20) return false;
  const centerX = (node.bbox[0] + node.bbox[2]) / 2;
  return records.some(record => {
    const [x0, y0, x1, y1] = record.bbox;
    const verticalGap = Math.max(0, y0 - node.bbox[3], node.bbox[1] - y1);
    return centerX >= x0 && centerX <= x1 && verticalGap <= 16;
  });
}

function paddedBbox(box, padding = 2) {
  const valid = validBbox(box);
  if (!valid) return null;
  return [valid[0] - padding, valid[1] - padding, valid[2] + padding, valid[3] + padding];
}

function figureRenderBounds(candidate, records = candidate.records) {
  const imageBounds = unionBbox(records.map(record => record.bbox));
  if (!imageBounds) return null;
  const labelBounds = [];
  for (const node of candidate.textNodes || []) {
    if (!node.bbox) continue;
    if (candidate.mode === 'dense-text-grid'
      && (isWithin(node.bbox, imageBounds, 12) || isPanelTextNearRecords(node, records))) {
      labelBounds.push(paddedBbox(node.bbox));
    } else if (candidate.mode === 'mixed-span-panel-grid' && node.type === 'chart_footnote'
      && isPanelTextNearRecords(node, records)) {
      labelBounds.push(paddedBbox(node.bbox));
    } else if ((isPurePanelCaption(node.text) || isLocalFigureLabel(node, records)) && isPanelTextNearRecords(node, records)) {
      labelBounds.push(paddedBbox(isPurePanelCaption(node.text) ? node.nodeBbox || node.bbox : node.bbox));
    }
  }
  const bounds = unionBbox([imageBounds, ...labelBounds]);
  if (!bounds || candidate.mode !== 'dense-text-grid' || !candidate.caption?.fullWidth) return bounds;
  const pageWidth = candidate.pageSize?.[0] || 0;
  const edgeAllowance = Math.max(20, pageWidth * 0.04);
  const captionBox = candidate.caption.bbox;
  if (!captionBox || Math.abs(captionBox[0] - bounds[0]) > edgeAllowance
    || Math.abs(captionBox[2] - bounds[2]) > edgeAllowance) return bounds;
  return [Math.min(bounds[0], captionBox[0]), bounds[1], Math.max(bounds[2], captionBox[2]), bounds[3]];
}

function groupCandidates(layouts, consumedCaptions = new Set()) {
  const candidates = [];
  const warnings = [];
  for (const layout of layouts) {
    const pages = Array.isArray(layout.pdf_info) ? layout.pdf_info : [];
    pages.forEach((pageObject, arrayIndex) => {
      const page = Number.isInteger(pageObject.page_idx) ? pageObject.page_idx : arrayIndex;
      const [pageWidth, pageHeight] = Array.isArray(pageObject.page_size) ? pageObject.page_size : [];
      if (!Number.isFinite(pageWidth) || !Number.isFinite(pageHeight)) return;
      const captions = collectFigureCaptions(pageObject, page, pageWidth)
        .filter(caption => !consumedCaptions.has(figureCaptionKey(page, caption)));
      if (!captions.length) return;
      const images = collectImageRecords(pageObject, page, 'preproc_blocks');
      const texts = collectTextSpans(pageObject.preproc_blocks);
      for (const caption of captions) {
        const previousPageEntry = pages.find((item, index) =>
          (Number.isInteger(item.page_idx) ? item.page_idx : index) === page - 1);
        const previousImages = previousPageEntry
          ? uniqueRecords(collectImageRecords(previousPageEntry, page - 1, 'preproc_blocks'))
          : [];
        const expectedPanels = captionPanelLabels(caption.text);
        const localPanels = new Set(texts
          .filter(item => ['chart_caption', 'image_caption'].includes(item.type)
            && figureLabel(item.text) && isLocalFigureLabel(item, images) && isPanelTextNearRecords(item, images))
          .map(item => panelLabelToken(item.text)).filter(Boolean));
        const captionListsPanelsBeyondPage = expectedPanels.size >= 3 && localPanels.size >= 2
          && expectedPanels.size > localPanels.size;
        if ((CROSS_PAGE_CAPTION_RE.test(caption.text) || captionListsPanelsBeyondPage)
          && previousImages.length && caption.bbox[1] <= pageHeight * 0.55) {
          warnings.push(`page ${page + 1}: caption indicates a cross-page figure or lists panels missing from this page; all original image blocks were kept because a complete group could not be confirmed`);
          continue;
        }
        const preceding = captions.filter(item => item.bbox[1] < caption.bbox[1]);
        const lower = preceding.filter(item => !item.continuation)
          .reduce((bottom, item) => Math.max(bottom, item.bbox[3]), 0);
        const allRecords = uniqueRecords(images.filter(record => record.bbox[1] >= lower - 4
          && record.bbox[3] <= caption.bbox[1] + 8));
        if (caption.continuation) {
          const ownerMatches = caption.ownerPaths.length && allRecords.some(record => caption.ownerPaths.some(ownerPath => pathsMatch(ownerPath, record.path)));
          if (!ownerMatches || allRecords.length < 3) continue;
          const stats = geometryStats(allRecords, pageWidth, pageHeight);
          const classification = classifyContinuationGroup(allRecords, caption, texts, pageWidth, stats);
          if (!classification) {
            warnings.push(`page ${page + 1}: continued figure panels were left in their original blocks because the continuation group was not regular enough to assemble`);
            continue;
          }
          candidates.push({
            page,
            pageSize: [pageWidth, pageHeight],
            caption,
            records: allRecords,
            stats,
            mode: classification.mode,
            bounds: classification.bounds,
            textNodes: internalTextForGroup(texts, { ...classification, records: allRecords, caption }, pageWidth),
            textNodesAll: texts
          });
          continue;
        }
        const markers = preceding.filter(item => item.continuation);
        const continuationBottom = markers.reduce((bottom, item) => Math.max(bottom, item.bbox[3]), 0);
        const barriers = bodyTextBarriers(texts, allRecords, pageWidth);
        const barrierBottom = barriers.reduce((bottom, item) => Math.max(bottom, item.bbox[3]), 0);
        const boundary = Math.max(continuationBottom, barrierBottom);
        const unique = boundary
          ? allRecords.filter(record => record.bbox[1] >= boundary - 2)
          : allRecords;
        if (unique.length < allRecords.length && allRecords.length >= 4) {
          const excluded = allRecords.filter(record => !unique.some(item => recordKey(item) === recordKey(record)));
          const alreadyGrouped = excluded.every(record => candidates.some(candidate => candidate.page === page
            && candidate.records.some(item => recordKey(item) === recordKey(record))));
          if (!alreadyGrouped) {
            const reason = [
              markers.length ? 'a continued-figure caption' : '',
              barriers.length ? 'full-width body text' : ''
            ].filter(Boolean).join(' and ');
            warnings.push(`page ${page + 1}: continuation panels were excluded from the following caption-owned group because ${reason} marks a boundary; no earlier figure group successfully assembled all excluded panels`);
          }
        }
        if (unique.length < 2) continue;
        const stats = geometryStats(unique, pageWidth, pageHeight);
        const classification = classifyGroup(unique, caption, texts, pageWidth, pageHeight, stats, pageObject);
        if (!classification) continue;
        if (caption.ownerPaths.length && !unique.some(record => caption.ownerPaths.some(ownerPath => pathsMatch(ownerPath, record.path)))) {
          warnings.push(`page ${page + 1}: figure group not assembled because its caption container has no matching image in the candidate group; original blocks were kept`);
          continue;
        }
        const panelText = internalTextForGroup(texts, { ...classification, records: unique, caption }, pageWidth);
        const labelBoxes = panelText.map(item => item.bbox).filter(Boolean);
        const bounds = unionBbox([classification.bounds, ...labelBoxes]);
        candidates.push({
          page,
          pageSize: [pageWidth, pageHeight],
          caption,
          records: unique,
          stats,
          mode: classification.mode,
            rows: classification.rows || stats.rows,
            columns: classification.columns || stats.columns,
          bounds: bounds || classification.bounds,
          textNodes: panelText,
          textNodesAll: texts
        });
      }
    });
  }
  return { candidates, warnings };
}

function figureTableBodyDetails(body) {
  const html = new Set();
  const imagePath = new Set();
  const visit = node => {
    if (!node || typeof node !== 'object') return;
    if (typeof node.html === 'string' && /<table\b[\s\S]*<\/table\s*>/i.test(node.html)) html.add(node.html.trim());
    if (typeof node.image_path === 'string' && node.image_path) imagePath.add(normalizePath(node.image_path));
    for (const line of Array.isArray(node.lines) ? node.lines : []) {
      for (const span of Array.isArray(line?.spans) ? line.spans : []) visit(span);
    }
    for (const block of Array.isArray(node.blocks) ? node.blocks : []) visit(block);
  };
  visit(body);
  return {
    html: html.size === 1 ? [...html][0] : null,
    imagePath: imagePath.size === 1 ? [...imagePath][0] : null,
    ambiguousHtml: html.size > 1,
    ambiguousImage: imagePath.size > 1
  };
}

function exactStringRanges(value, text) {
  if (!text) return [];
  const ranges = [];
  let start = 0;
  while (start <= value.length) {
    const index = value.indexOf(text, start);
    if (index < 0) break;
    ranges.push({ start: index, end: index + text.length });
    start = index + 1;
  }
  return ranges;
}

function markdownTableRanges(markdown) {
  const ranges = [];
  const token = /<\/?table\b[^>]*>/gi;
  let depth = 0;
  let tableStart = -1;
  let match;
  while ((match = token.exec(markdown))) {
    const closing = /^<\s*\//.test(match[0]);
    const selfClosing = /\/\s*>$/.test(match[0]);
    if (closing) {
      if (!depth) continue;
      depth -= 1;
      if (!depth) ranges.push({ start: tableStart, end: token.lastIndex });
    } else if (!selfClosing) {
      if (!depth) tableStart = match.index;
      depth += 1;
    }
  }
  return ranges;
}

function decodeFigureTableEntities(value) {
  const named = {
    amp: '&',
    apos: "'",
    gt: '>',
    lt: '<',
    nbsp: ' ',
    quot: '"'
  };
  return String(value).replace(/&(#(?:x[\da-f]+|\d+)|amp|apos|gt|lt|nbsp|quot);/gi, (entity, key) => {
    if (key[0] !== '#') return named[key.toLowerCase()] ?? entity;
    const hexadecimal = /^#x/i.test(key);
    const codePoint = Number.parseInt(key.slice(hexadecimal ? 2 : 1), hexadecimal ? 16 : 10);
    if (!Number.isInteger(codePoint) || codePoint < 0 || codePoint > 0x10ffff) return entity;
    try { return String.fromCodePoint(codePoint); } catch { return entity; }
  });
}

function normalizeFigureTableTag(tag) {
  const match = tag.match(/^<\s*(\/?)\s*([a-z][\w:-]*)([\s\S]*?)\s*(\/?)>$/i);
  if (!match) return tag.replace(/\s+/g, ' ').trim().toLowerCase();
  const [, closing, rawName, rawAttributes, selfClosing] = match;
  const name = rawName.toLowerCase();
  if (closing) return `</${name}>`;
  const attributes = [];
  const attributePattern = /([^\s=/>]+)(?:\s*=\s*("[^"]*"|'[^']*'|[^\s>]+))?/g;
  let attribute;
  while ((attribute = attributePattern.exec(rawAttributes))) {
    const key = attribute[1].toLowerCase();
    const rawValue = attribute[2];
    if (!rawValue) {
      attributes.push([key, null]);
      continue;
    }
    const value = decodeFigureTableEntities(rawValue.replace(/^(?:"([\s\S]*)"|'([\s\S]*)')$/, '$1$2'))
      .replace(/\s+/g, ' ').trim();
    attributes.push([key, value]);
  }
  attributes.sort((a, b) => a[0].localeCompare(b[0]));
  const serializedAttributes = attributes.map(([key, value]) => value === null
    ? ` ${key}`
    : ` ${key}="${value.replace(/&/g, '&amp;').replace(/"/g, '&quot;')}"`).join('');
  return `<${name}${serializedAttributes}${selfClosing ? '/' : ''}>`;
}

function normalizeFigureTableHtml(value) {
  const source = String(value || '').replace(/<eq\b[^>]*>([\s\S]*?)<\/eq\s*>/gi, (_whole, math) => {
    return `$${decodeFigureTableEntities(math).replace(/\s+/g, ' ').trim()}$`;
  });
  const tokens = source.match(/<!--[\s\S]*?-->|<[^>]+>|[^<]+/g) || [];
  const normalized = tokens.map(token => {
    if (token.startsWith('<!--')) return '';
    if (token.startsWith('<')) return normalizeFigureTableTag(token);
    const decoded = decodeFigureTableEntities(token);
    const normalized = decoded.replace(/\s+/g, ' ');
    if (!normalized.trim()) return ' ';
    const leadingSpace = /^\s/.test(normalized);
    const trailingSpace = /\s$/.test(normalized);
    return `${leadingSpace ? ' ' : ''}${normalized.trim()}${trailingSpace ? ' ' : ''}`;
  }).join('')
    .replace(/(<(?:td|th)\b[^>]*>)\s+/gi, '$1')
    .replace(/\s+(<\/(?:td|th)\s*>)/gi, '$1')
    .replace(/(>)[ \t\r\n]+(?=<\/?(?:table|thead|tbody|tfoot|tr|td|th)\b)/gi, '$1')
    .replace(/([\p{L}\p{N}])\s+(?=\$_\{)/gu, '$1')
    .replace(/^\s+|\s+$/g, '');
  return normalized;
}

function matchFigureTableMarkdown(markdown, candidate) {
  const html = String(candidate.html || '').trim();
  if (!/^<table\b/i.test(html) || !/<\/table\s*>$/i.test(html)) return null;
  let tableRanges = exactStringRanges(markdown, html);
  if (!tableRanges.length) {
    const normalizedHtml = normalizeFigureTableHtml(html);
    tableRanges = markdownTableRanges(markdown).filter(range =>
      normalizeFigureTableHtml(markdown.slice(range.start, range.end)) === normalizedHtml);
  }
  if (!tableRanges.length) return null;
  const captionNodes = collectTextSpans([candidate.captionNode]);
  const captionText = captionNodes.map(item => item.text.trim()).filter(Boolean).join(' ').replace(/\s+/g, ' ').trim()
    || nodeOwnText(candidate.captionNode);
  if (!FIGURE_CAPTION_PREFIX_RE.test(captionText) || !captionFigureNumber(captionText)) return null;
  const captionRanges = textRanges(markdown, captionText);
  if (!captionRanges.length) return null;
  const captionBox = candidate.captionBox;
  const bodyBox = candidate.bbox;
  const captionAfter = captionBox[1] >= bodyBox[3] - 1;
  const captionBefore = captionBox[3] <= bodyBox[1] + 1;
  if (!captionAfter && !captionBefore) return null;
  const pairs = [];
  for (const table of tableRanges) for (const caption of captionRanges) {
    const ordered = captionAfter ? table.end <= caption.start : caption.end <= table.start;
    if (!ordered) continue;
    const gap = captionAfter ? markdown.slice(table.end, caption.start) : markdown.slice(caption.end, table.start);
    if (gap.length <= 256 && /^\s*$/.test(gap)) {
      pairs.push({ table, caption, gap: gap.length });
    }
  }
  if (!pairs.length) return null;
  pairs.sort((a, b) => a.gap - b.gap);
  if (pairs.length > 1 && pairs[0].gap === pairs[1].gap) return null;
  return { ...pairs[0], captionText };
}

function collectFigureTableCandidates(layouts) {
  const result = [];
  const seen = new Set();
  for (const layout of layouts) {
    const pages = Array.isArray(layout.pdf_info) ? layout.pdf_info : [];
    pages.forEach((pageObject, arrayIndex) => {
      const page = Number.isInteger(pageObject.page_idx) ? pageObject.page_idx : arrayIndex;
      const pageSize = Array.isArray(pageObject.page_size) ? pageObject.page_size.map(Number) : null;
      for (const source of ['preproc_blocks', 'para_blocks']) {
        const visit = node => {
          if (!node || typeof node !== 'object') return;
          if (String(node.type || '').toLowerCase() === 'table') {
            const blocks = Array.isArray(node.blocks) ? node.blocks : [];
            const body = blocks.find(block => String(block?.type || '').toLowerCase() === 'table_body');
            const captionNode = blocks.find(block => String(block?.type || '').toLowerCase() === 'table_caption');
            if (body && captionNode) {
              const bbox = validBbox(body.bbox);
              const captionBox = validBbox(captionNode.bbox);
              const captionText = collectTextSpans([captionNode]).map(item => item.text.trim()).filter(Boolean).join(' ').replace(/\s+/g, ' ').trim();
              if (bbox && captionBox && FIGURE_CAPTION_PREFIX_RE.test(captionText) && captionFigureNumber(captionText)) {
                const details = figureTableBodyDetails(body);
                const key = `${page}|${bbox.join(',')}|${details.imagePath || ''}|${details.html || ''}|${captionText}`;
                if (!seen.has(key)) {
                  seen.add(key);
                  result.push({ page, pageSize, bbox, captionBox, captionNode, captionText, ...details });
                }
              }
            }
          }
          for (const block of Array.isArray(node.blocks) ? node.blocks : []) visit(block);
        };
        for (const block of Array.isArray(pageObject?.[source]) ? pageObject[source] : []) visit(block);
      }
    });
  }
  return result;
}

async function restoreFigureTables(markdown, candidates, options, result) {
  for (const candidate of candidates) {
    const pageLabel = candidate.page + 1;
    if (candidate.ambiguousHtml || candidate.ambiguousImage || !candidate.html || !validBbox(candidate.bbox)) {
      result.warnings.push(`page ${pageLabel}: figure-captioned table could not be matched safely to Markdown; original table was kept`);
      continue;
    }
    const match = matchFigureTableMarkdown(markdown, candidate);
    if (!match) {
      result.warnings.push(`page ${pageLabel}: figure-captioned table could not be matched safely to Markdown; original table was kept`);
      continue;
    }
    if (typeof options.renderPdfRegion !== 'function') {
      result.warnings.push(`page ${pageLabel}: figure-captioned table crop has no PDF-region renderer; original table was kept`);
      continue;
    }
    const captionAfter = candidate.captionBox[1] >= candidate.bbox[3] - 1;
    const captionBefore = candidate.captionBox[3] <= candidate.bbox[1] + 1;
    if ((!captionAfter && !captionBefore) || (captionAfter && match.table.end > match.caption.start)
      || (captionBefore && match.caption.end > match.table.start)) {
      result.warnings.push(`page ${pageLabel}: figure-captioned table crop overlaps or reverses its caption; original table was kept`);
      continue;
    }
    const beforeRenderError = cancellationError(options.signal);
    if (beforeRenderError) throw beforeRenderError;
    let bytes = null;
    let mime = 'image/png';
    try {
      const rendered = await options.renderPdfRegion({
        pageIndex: candidate.page,
        bbox: candidate.bbox.slice(),
        pageSize: candidate.pageSize?.slice() || null
      });
      const afterRenderError = cancellationError(options.signal);
      if (afterRenderError) throw afterRenderError;
      bytes = dataBuffer(Buffer.isBuffer(rendered) || rendered instanceof Uint8Array ? rendered : rendered?.data);
      mime = String(rendered?.mime || mime);
      if (!bytes?.length || !mime.startsWith('image/')) {
        bytes = null;
        throw new Error('PDF-region renderer returned no image bytes');
      }
    } catch (error) {
      const cancelled = cancellationError(options.signal, error);
      if (cancelled) throw cancelled;
      result.warnings.push(`page ${pageLabel}: figure-captioned table crop failed (${error?.message || error}); original table was kept`);
      continue;
    }
    const signature = crypto.createHash('sha256')
      .update(`${candidate.page}|${candidate.bbox.join(',')}|${candidate.imagePath || ''}|${candidate.html}`)
      .digest('hex').slice(0, 16);
    const extension = mime === 'image/jpeg' ? 'jpg' : mime === 'image/webp' ? 'webp' : 'png';
    const name = `images/pptor-figure-table-${signature}.${extension}`;
    const asset = { name, refs: [name], data: bytes, mime, layout: { page: candidate.page, bbox: candidate.bbox.slice() } };
    markdown = `${markdown.slice(0, match.table.start)}![](${name})${markdown.slice(match.table.end)}`;
    result.images.push(asset);
    result.repairedGroups.push({
      kind: 'figure-table-restored',
      page: candidate.page,
      caption: match.captionText.slice(0, 160),
      panels: 1,
      bounds: candidate.bbox.slice(),
      asset: name,
      renderMethod: 'pdf-region',
      sourceTableImagePath: candidate.imagePath || null
    });
  }
  return markdown;
}

// 根据原始坐标恢复组图；归属不明确时保留原图。
async function recoverFigureLayout(parsed, entries, options = {}) {
  const sourceMarkdown = String(parsed?.markdown || '');
  const sourceImages = Array.isArray(parsed?.images) ? parsed.images : [];
  const result = {
    markdown: sourceMarkdown,
    images: sourceImages.slice(),
    warnings: [],
    repairedGroups: []
  };
  const layouts = parseLayoutEntries(entries);
  if (!layouts.length) {
    result.warnings.push('MinerU layout.json is unavailable; figure layout was left unchanged');
    return result;
  }
  if (!sourceMarkdown || !sourceImages.length) {
    result.warnings.push('Parsed Markdown or image assets are unavailable; figure layout was left unchanged');
    return result;
  }
  const assetMap = buildAssetMap(sourceImages);
  let markdown = await restoreFigureTables(sourceMarkdown, collectFigureTableCandidates(layouts), options, result);
  const removedCropKeys = new Set();

  const overlapRecords = [];
  for (const layout of layouts) {
    layout.pdf_info.forEach((pageObject, arrayIndex) => {
      const page = Number.isInteger(pageObject.page_idx) ? pageObject.page_idx : arrayIndex;
      overlapRecords.push(...collectImageRecords(pageObject, page, 'preproc_blocks'));
      overlapRecords.push(...collectImageRecords(pageObject, page, 'para_blocks'));
    });
  }
  const duplicatePairs = findDuplicateCropPairs(uniqueRecords(overlapRecords));
  const duplicateCrops = new Map();
  for (const pair of duplicatePairs) {
    const key = `${pair.crop.page}|${pair.crop.path}`;
    if (!duplicateCrops.has(key)) duplicateCrops.set(key, []);
    duplicateCrops.get(key).push(pair);
  }
  for (const pairs of duplicateCrops.values()) {
    const pair = pairs.find(item => markdownRefPair(markdown, item.large.path, item.crop.path));
    if (!pair) {
      const crop = pairs[0].crop;
      result.warnings.push(`page ${crop.page + 1}: overlap crop detected but no matching Markdown refs were found; kept all images`);
      continue;
    }
    const layout = layouts.find(item => item.pdf_info.some((page, index) => (Number.isInteger(page.page_idx) ? page.page_idx : index) === pair.crop.page));
    const pageObject = layout?.pdf_info.find((page, index) => (Number.isInteger(page.page_idx) ? page.page_idx : index) === pair.crop.page);
    const pageTexts = [
      ...collectTextSpans(pageObject?.preproc_blocks),
      ...collectTextSpans(pageObject?.para_blocks)
    ];
    const removed = removeContainedCrop(markdown, pair, pageTexts, result.warnings);
    if (removed.changed) {
      markdown = removed.markdown;
      removedCropKeys.add(`${pair.crop.page}|${normalizePath(pair.crop.path)}`);
      result.repairedGroups.push({
        kind: 'contained-crop-deduplicated',
        page: pair.crop.page,
        fullImage: pair.large.path,
        removedCrop: pair.crop.path,
        coverage: pair.coverage,
        areaRatio: pair.areaRatio
      });
    }
  }

  const crossPageFlowcharts = await restoreCrossPageFlowcharts(markdown, layouts, options, result);
  markdown = crossPageFlowcharts.markdown;
  const renderSvg = options.renderSvg;
  const renderPdfRegion = options.renderPdfRegion;
  const grouped = groupCandidates(layouts, crossPageFlowcharts.consumedCaptions);
  const candidates = grouped.candidates;
  result.warnings.push(...grouped.warnings);
  if (candidates.length && typeof renderPdfRegion !== 'function' && typeof renderSvg !== 'function') {
    result.warnings.push(`${candidates.length} confident figure group(s) found but no PDF-region or SVG renderer was provided`);
  }
  for (const originalCandidate of candidates) {
    const beforeRenderError = cancellationError(options.signal);
    if (beforeRenderError) throw beforeRenderError;
    const records = originalCandidate.records.filter(record => !removedCropKeys.has(`${record.page}|${normalizePath(record.path)}`));
    if (records.length < 2) continue;
    const candidate = {
      ...originalCandidate,
      records,
      textNodes: originalCandidate.textNodes.filter(node => {
        if (originalCandidate.mode === 'mixed-span-panel-grid' && node.type === 'chart_footnote') {
          return !!node.bbox && isPanelTextNearRecords(node, records);
        }
        if (originalCandidate.mode === 'dense-text-grid') {
          const box = node.bbox;
          return !!box && (isWithin(box, originalCandidate.stats.bbox, 12)
            || (isPanelTextNearRecords(node, records)
              && (box[2] - box[0]) <= (originalCandidate.pageSize?.[0] || 600) * 0.65
              && (box[3] - box[1]) <= 80));
        }
        return (isPurePanelCaption(node.text) || isLocalFigureLabel(node, records)) && isPanelTextNearRecords(node, records);
      })
    };
    const captionMapping = findCaptionOccurrenceForRecords(markdown, candidate.caption, candidate.records);
    if (!captionMapping) {
      result.warnings.push(`page ${candidate.page + 1}: figure group not assembled because its caption could not be mapped to Markdown`);
      continue;
    }
    const { caption, refs } = captionMapping;
    if (refs.missing.length) {
      result.warnings.push(`page ${candidate.page + 1}: figure group not assembled because Markdown references are missing for ${refs.missing.length} layout image(s)`);
      continue;
    }
    const mixedSpanStart = candidate.mode === 'mixed-span-panel-grid'
      ? mixedSpanMarkdownCleanStart(markdown, candidate.records, refs.refs, candidate.textNodes, caption.start) : null;
    if (candidate.mode === 'mixed-span-panel-grid' && mixedSpanStart === null) {
      result.warnings.push(`page ${candidate.page + 1}: mixed-span figure group was left in its original blocks because the Markdown image-to-caption span contains unmatched text or a table`);
      continue;
    }
    const imageAssetMissing = candidate.records.find(record => !resolveAsset(assetMap, record.path)?.data);
    if (imageAssetMissing) {
      result.warnings.push(`page ${candidate.page + 1}: figure group not assembled because image bytes are missing for ${imageAssetMissing.path}`);
      continue;
    }
    const bounds = figureRenderBounds(candidate);
    if (!bounds) {
      result.warnings.push(`page ${candidate.page + 1}: figure group has no reliable image bounds; original blocks were kept`);
      continue;
    }

    let bytes = null;
    let mime = null;
    let renderMethod = null;
    let pdfRegionFallbackReason = null;
    if (typeof renderPdfRegion !== 'function' && typeof renderSvg === 'function') {
      pdfRegionFallbackReason = 'PDF-region renderer was not provided';
    }
    if (typeof renderPdfRegion === 'function') {
      try {
        const pdfBytes = await renderPdfRegion({
          pageIndex: candidate.page,
          bbox: bounds.slice(),
          pageSize: candidate.pageSize?.slice() || null
        });
        const afterPdfRenderError = cancellationError(options.signal);
        if (afterPdfRenderError) throw afterPdfRenderError;
        bytes = dataBuffer(Buffer.isBuffer(pdfBytes) || pdfBytes instanceof Uint8Array ? pdfBytes : pdfBytes?.data);
        mime = String(pdfBytes?.mime || 'image/png');
        if (bytes?.length && mime.startsWith('image/')) renderMethod = 'pdf-region';
        else {
          bytes = null;
          pdfRegionFallbackReason = 'PDF-region renderer returned no image bytes';
        }
      } catch (error) {
        const cancelled = cancellationError(options.signal, error);
        if (cancelled) throw cancelled;
        pdfRegionFallbackReason = `PDF-region render failed (${error?.message || error})`;
      }
    }

    if (!bytes && typeof renderSvg === 'function') {
      const svg = svgForGroup(candidate.records, candidate.textNodes, bounds, assetMap);
      if (svg.error) {
        result.warnings.push(`page ${candidate.page + 1}: ${svg.error}; original figure blocks were kept`);
        continue;
      }
      try {
        const rendered = await renderSvg(svg.uri, options.signal);
        const afterSvgRenderError = cancellationError(options.signal);
        if (afterSvgRenderError) throw afterSvgRenderError;
        const svgBytes = dataBuffer(rendered?.data);
        const svgMime = String(rendered?.mime || 'image/png');
        if (svgBytes?.length && svgMime.startsWith('image/')) {
          bytes = svgBytes;
          mime = svgMime;
          renderMethod = pdfRegionFallbackReason ? 'svg-fallback' : 'svg';
          if (pdfRegionFallbackReason) {
            result.warnings.push(`page ${candidate.page + 1}: PDF-region rendering failed; SVG fallback was used (${pdfRegionFallbackReason})`);
          }
        }
      } catch (error) {
        const cancelled = cancellationError(options.signal, error);
        if (cancelled) throw cancelled;
        result.warnings.push(`page ${candidate.page + 1}: SVG fallback failed (${error?.message || error}); original figure blocks were kept`);
        continue;
      }
    }
    if (!bytes?.length || !String(mime || '').startsWith('image/')) {
      const cause = pdfRegionFallbackReason ? ` (${pdfRegionFallbackReason})` : '';
      result.warnings.push(`page ${candidate.page + 1}: no figure renderer returned image bytes${cause}; original figure blocks were kept`);
      continue;
    }
    const signatureSource = `${candidate.page}|${bounds.join(',')}|${candidate.records.map(record => `${record.path}:${record.bbox.join(',')}`).join('|')}`;
    const signature = crypto.createHash('sha256').update(signatureSource).digest('hex').slice(0, 16);
    const name = `images/pptor-figure-${signature}.png`;
    const asset = { name, refs: [name], data: bytes, mime: mime || 'image/png', layout: { page: candidate.page, bbox: bounds } };
    const groupRefs = refs.refs;
    const insertion = bodyInsertionOffset(markdown, candidate.textNodesAll, candidate.stats.bbox[1], caption.start, groupRefs);
    const nextMarkdown = applyGroup(markdown, groupRefs, candidate.textNodes, caption, insertion, name, candidate.records, {
      allowMixedSpanPanelLabels: candidate.mode === 'mixed-span-panel-grid',
      mixedSpanStart
    });
    if (!nextMarkdown || nextMarkdown === markdown) {
      result.warnings.push(`page ${candidate.page + 1}: figure text and image references could not be replaced safely; original blocks were kept`);
      continue;
    }
    markdown = nextMarkdown;
    result.images.push(asset);
    result.repairedGroups.push({
      kind: candidate.mode,
      page: candidate.page,
      caption: candidate.caption.text.slice(0, 160),
      panels: candidate.records.length,
      bounds,
      asset: name,
      renderMethod,
      pdfRegionFallbackReason: renderMethod === 'svg-fallback' ? pdfRegionFallbackReason : null,
      rows: candidate.rows || candidate.stats.rows,
      columns: candidate.columns || candidate.stats.columns,
      occupancy: candidate.stats.occupancy
    });
  }
  result.markdown = markdown;
  return result;
}

module.exports = { recoverFigureLayout };
