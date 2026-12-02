'use strict';

const { isReferencesHeading, endsReferences } = require('./paper-sections');
const { isTableRow, isTableStart, splitMarkdownTableRow } = require('./markdown-table');
const { openingFence, closesFence } = require('./code-fence');

const { randomBytes } = require('node:crypto');

let katex = null;
let katexCss = '';
let katexLoaded = false;
let katexError = null;

function loadKatex() {
  if (katexLoaded) return katex;
  katexLoaded = true;
  try {
    const fs = require('node:fs');
    const path = require('node:path');
    katex = require('katex');
    const cssPath = require.resolve('katex/dist/katex.min.css');
    const fontsDir = path.join(path.dirname(cssPath), 'fonts');
    katexCss = fs
      .readFileSync(cssPath, 'utf8')

      .replace(/,url\(fonts\/[^)]+\.(?:woff|ttf)\) format\("[^"]+"\)/g, '')
      .replace(/url\(fonts\/([^.)]+\.woff2)\)/g, (_m, name) => {
        const fontPath = path.join(fontsDir, name);
        if (!fs.existsSync(fontPath)) throw new Error(`KaTeX 字体缺失：${name}`);
        const font = fs.readFileSync(fontPath);
        return `url(data:font/woff2;base64,${font.toString('base64')})`;
      });
  } catch (err) {

    katex = null;
    katexCss = '';
    katexError = err;
  }
  return katex;
}

const DOC_CSS = `
:root { --ink:#000000; --muted:#000000; --line:#000000; --bg:#ffffff; }
* { box-sizing: border-box; }
body {
  margin: 0; padding: 48px 24px 96px; background: #ffffff; color: var(--ink);
  font-family: "Times New Roman", SimSun, "宋体", "Songti SC", serif;
  font-size: 16px; line-height: 1.85;
}
.paper {
  max-width: 820px; margin: 0 auto; background: var(--bg); padding: 56px 64px;
  border-radius: 0; box-shadow: none; border: none;
}
h1,h2,h3,h4,h5,h6 { line-height: 1.35; margin: 1.6em 0 .6em; font-weight: bold; color: #000000; }
h1 { font-size: 1.9em; border-bottom: 1px solid #000000; padding-bottom: .3em; }
h2 { font-size: 1.5em; border-bottom: 1px solid #000000; padding-bottom: .25em; }
h3 { font-size: 1.22em; }
h4 { font-size: 1.08em; }
p { margin: .85em 0; text-indent: 2em; line-height: 1.85; color: #000000; orphans: 3; widows: 3; overflow-wrap: anywhere; }
blockquote p { text-indent: 0; }
li, li p { text-indent: 0 !important; }
.caption, h3.caption, h4.caption { text-align: center; text-indent: 0 !important; font-weight: bold; color: #000000; margin: .6em auto 1.2em; display: block; break-inside: avoid; break-after: avoid; page-break-after: avoid; }
.caption + .table-container { break-before: avoid; page-break-before: avoid; }
.figure { margin: 0; break-inside: avoid; page-break-inside: avoid; }
.img-container { text-align: center; text-indent: 0 !important; margin: 1.2em auto .4em; break-inside: avoid; }
.img-container img { display: inline-block; margin: 0 auto; }
.refs p, p.ref-item { text-indent: 0 !important; padding-left: 2em; text-indent: -2em; font-size: .93em; margin: .4em 0; }
.refs { margin-top: 1em; }
.img-broken { color: #000; background: #fff; border: 1px dashed #000; padding: .1em .4em; font-size: .9em; }
sup, sub { font-size: 75%; line-height: 0; position: relative; vertical-align: baseline; }
sup { top: -0.5em; }
sub { bottom: -0.25em; }
a { color: #000000; text-decoration: underline; }
a:hover { text-decoration: underline; }
code {
  font-family: "SFMono-Regular", Consolas, "Liberation Mono", monospace;
  font-size: .88em; background: #ffffff; color: #000000; padding: .15em .38em; border: 1px solid #000000; border-radius: 2px;
  overflow-wrap: anywhere; word-break: break-word;
}
pre {
  background: #ffffff; border: 1px solid #000000; border-radius: 4px;
  padding: 14px 16px; overflow-x: auto; line-height: 1.6; color: #000000;
  white-space: pre-wrap; overflow-wrap: anywhere; word-break: break-word;
}
pre code { background: none; padding: 0; font-size: .86em; border: none; white-space: inherit; }
blockquote {
  margin: .9em 0; padding: .1em 1em; color: #000000;
  border-left: 3px solid #000000; background: #ffffff;
}
.table-container { width: 100%; overflow-x: auto; margin: 1.2em auto; text-align: center; }
.pptor-table-block { display: flow-root; margin: 0; }
.pptor-table-block.pptor-keep-together,
.pptor-table-block.pptor-keep-together table { break-inside: avoid; page-break-inside: avoid; }
table { border-collapse: collapse; margin: 1.2em auto; max-width: 100%; font-size: .95em; text-align: left; border: 1px solid #000000; }
th, td { border: 1px solid #000000; padding: 8px 12px; vertical-align: top; word-break: normal; overflow-wrap: anywhere; color: #000000; }
table.table-two-column:not(.table-compact) th:first-child, table.table-two-column:not(.table-compact) td:first-child { min-width: 7.5em; }
.table-compact { width: 100%; max-width: 100%; table-layout: auto; font-size: 9pt; }
.table-compact th, .table-compact td { padding: 3px 4px; overflow-wrap: anywhere; }
.table-wide { width: 100%; max-width: none; }
.wide-table-page { width: 265mm; max-width: 265mm; margin-left: auto; margin-right: auto; }
.wide-table-page > .table-container { width: 265mm; max-width: 265mm; margin-left: 0; margin-right: 0; }
.wide-table-page > .pptor-table-block { width: 265mm; max-width: 265mm; }
.wide-table-page > .pptor-table-block > .table-container { width: 265mm; max-width: 265mm; margin-left: 0; margin-right: 0; }
.table-dense { width: 100%; font-size: .9em; line-height: 1.45; }
.table-dense th, .table-dense td { padding: 4px 6px; }
td.numeric, th.numeric { white-space: nowrap; }
td.table-code { white-space: nowrap; }
td.long-url, th.long-url { overflow-wrap: anywhere; }
th { background: #ffffff; font-weight: bold; text-align: center; }
img { max-width: 100%; height: auto; display: block; margin: 1.2em auto; }
.figure-row { display: grid; gap: 8px; align-items: end; justify-items: center; text-align: center; }
.figure-row img { width: 100%; max-width: 100%; height: auto; margin: 0; display: block; }
.figure-five { align-items: start; }
.figure-five img { grid-column: span 2; }
.figure-five img:nth-last-child(-n+2) { grid-column: span 3; }
hr { border: none; border-top: 1px solid #000000; margin: 2em 0; }
ul, ol { padding-left: 1.6em; margin: .8em 0; color: #000000; }
li { margin: .3em 0; }
.math-block { display: block; box-sizing: border-box; width: 100%; text-align: center; margin: 1.1em 0; overflow-x: auto; white-space: normal; }
.math-inline, .math-block { font-family: "Cambria Math", "STIX Two Math", "Times New Roman", serif; }
.math-inline { display: inline-block; max-width: 100%; white-space: normal; overflow-wrap: anywhere; vertical-align: middle; }
.math-inline .katex, .math-inline .katex-html, .math-inline .katex-html > .katex-base { white-space: normal; overflow-wrap: anywhere; word-break: break-word; }
.math-inline .katex-html > .katex-base { display: inline; }
.math-source { white-space: normal; overflow-wrap: anywhere; word-break: break-word; }
.table-math-text { font-family: inherit; white-space: normal; overflow-wrap: anywhere; word-break: break-word; }
.math-block > .katex-display { margin: 0; overflow: visible; }
.wide-math-page { box-sizing: border-box; }
@media screen {
  .paper > .math-block { width: calc(100% + 128px); max-width: calc(100vw - 48px); margin-left: -64px; margin-right: -64px; }
  .table-container .math-block, blockquote .math-block { width: 100%; max-width: 100%; margin-left: 0; margin-right: 0; }
  .wide-math-page { width: 100%; max-width: 100%; overflow-x: auto; }
}
@media print {
  body { background: #fff; padding: 0; font-size: 12pt; color: #000; }
  .paper { box-shadow: none; border-radius: 0; max-width: none; padding: 0; }
  h1, h2, h3, h4, h5, h6 { page-break-after: avoid; break-after: avoid; }
  pre, img, blockquote, .caption, .img-container, .math-block, li { page-break-inside: avoid; break-inside: avoid; }
  .figure-row { page-break-inside: avoid; break-inside: avoid; }
  .math-block { width: 100%; max-width: 100%; margin-left: 0; margin-right: 0; overflow: visible; }
  .wide-math-page { page: wide-math; width: 265mm; max-width: none; margin: 0; padding: 0; break-before: page; break-after: page; page-break-before: always; page-break-after: always; }
  .wide-math-page > .math-block { width: 100%; max-width: none; margin: 0; overflow: visible; }
  .figure { display: inline-block; width: 100%; }
  .img-container img { max-height: 230mm; object-fit: contain; }
  .wide-table-page .img-container img { max-height: 145mm; }
  .figure-row img { max-height: calc(160mm / var(--figure-rows, 1)); object-fit: contain; }
  .table-container { overflow-x: visible; }
  .wide-table-page { page: wide-table; }
  .wide-table-page .table-wide { width: 100%; max-width: 100%; }
  .wide-table-page .table-ultra-compact { font-size: 8pt; line-height: 1.25; }
  .wide-table-page .table-ultra-compact th, .wide-table-page .table-ultra-compact td { padding: 1.5pt 2pt; }
  table { page-break-inside: auto; margin: 1em auto; }
  tr { page-break-inside: avoid; page-break-after: auto; }
  tr.pptor-splittable-row { page-break-inside: auto !important; break-inside: auto !important; }
  thead { display: table-header-group; break-after: avoid; page-break-after: avoid; break-inside: avoid; page-break-inside: avoid; }
  @page { size: A4; margin: 18mm 16mm; }
  @page wide-table { size: A4 landscape; margin: 18mm 16mm; }
  @page wide-math { size: A4 landscape; margin: 18mm 16mm; }
}
`;

const MATH_LAYOUT_SCRIPT = `
(() => {
  const minimumFontSize = 10.67; // 对应 8 pt，限制公式缩小幅度。
  const epsilon = 1;
  const visibleBases = (wrapper) => [...wrapper.querySelectorAll('.katex-html > .katex-base')]
    .filter((node) => node.closest('.math-block, .math-inline') === wrapper);
  const fit = (wrapper, availableWidth, availableHeight) => {
    const display = wrapper.querySelector('.katex-display > .katex, .katex');
    if (!display) return { fits: true, scale: 1 };
    if (!display.hasAttribute('data-pptor-original-font-size')) {
      display.dataset.pptorOriginalFontSize = getComputedStyle(display).fontSize;
    }
    const original = Number.parseFloat(display.dataset.pptorOriginalFontSize) || 16;
    const minimumScale = Math.min(1, minimumFontSize / original);
    const measure = () => {
      const bounds = wrapper.getBoundingClientRect();
      const rects = visibleBases(wrapper).map((node) => node.getBoundingClientRect());
      const contentLeft = bounds.left;
      const contentRight = contentLeft + availableWidth;
      const left = rects.length ? Math.min(...rects.map((rect) => rect.left)) : bounds.left;
      const right = rects.length ? Math.max(...rects.map((rect) => rect.right)) : bounds.right;
      const height = Math.max(bounds.height, ...rects.map((rect) => rect.height));
      return {
        fits: left >= contentLeft - epsilon && right <= contentRight + epsilon && height <= availableHeight + epsilon,
        left, right, contentLeft, contentRight, height, availableHeight
      };
    };
    display.style.fontSize = display.dataset.pptorOriginalFontSize;
    if (measure().fits) return { fits: true, scale: 1 };
    let low = minimumScale;
    let high = 1;
    display.style.fontSize = String(original * low) + 'px';
    if (!measure().fits) return { fits: false, scale: low, ...measure() };
    for (let attempt = 0; attempt < 12; attempt++) {
      const middle = (low + high) / 2;
      display.style.fontSize = String(original * middle) + 'px';
      if (measure().fits) low = middle;
      else high = middle;
    }
    display.style.fontSize = String(original * low) + 'px';
    wrapper.dataset.pptorPrintMathScale = low.toFixed(3);
    return { fits: true, scale: low, ...measure() };
  };
  const prepare = () => {
    const report = { examined: 0, adjusted: [], widePages: [], unresolved: [] };
    for (const wrapper of document.querySelectorAll('.math-block, .math-inline')) {
      if (wrapper.closest('table')) continue;
      report.examined++;
      const existingWidePage = wrapper.closest('.wide-math-page, .wide-table-page');
      const pageWidth = existingWidePage ? existingWidePage.getBoundingClientRect().width :
        (document.querySelector('.paper')?.getBoundingClientRect().width || 673);
      const pageHeight = (existingWidePage ? 174 : 261) * 96 / 25.4;
      let result = fit(wrapper, pageWidth, pageHeight);
      let usedWidePage = !!existingWidePage;
      if (!result.fits && wrapper.classList.contains('math-block') && !existingWidePage && wrapper.parentNode) {
        const widePage = document.createElement('div');
        widePage.className = 'wide-math-page';
        wrapper.parentNode.insertBefore(widePage, wrapper);
        widePage.appendChild(wrapper);
        usedWidePage = true;
        result = fit(wrapper, widePage.getBoundingClientRect().width, 174 * 96 / 25.4);
      }
      const item = { kind: wrapper.classList.contains('math-block') ? 'display' : 'inline', tex: wrapper.querySelector('annotation[encoding="application/x-tex"]')?.textContent || '', ...result };
      if (!result.fits) report.unresolved.push(item);
      else if (result.scale < 0.999) (usedWidePage ? report.widePages : report.adjusted).push(item);
    }
    document.documentElement.dataset.pptorMathLayout = report.unresolved.length ? 'unresolved' : 'ok';
    window.__pptorMathLayoutReport = report;
    return report;
  };
  window.__pptorPrepareMathLayoutForPrint = prepare;
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', prepare, { once: true });
  else prepare();
  if (document.fonts?.ready) document.fonts.ready.then(prepare);
  window.addEventListener('beforeprint', prepare);
})();
`;

const TABLE_LAYOUT_SCRIPT = `
(() => {
  const isTableCaption = (node) => !!node && node.matches('.caption') &&
    /^(?:表格?|table|tab\.?)\s*(?:[Ss]\s*)?[\d一二三四五六七八九十IVXLCDMivxlcdm]+/i.test(node.textContent.trim());
  const outerHeight = (node) => {
    if (!node) return 0;
    const rect = node.getBoundingClientRect();
    const style = getComputedStyle(node);
    return rect.height + (Number.parseFloat(style.marginTop) || 0) + (Number.parseFloat(style.marginBottom) || 0);
  };
  const prepare = () => {
    const report = { examined: 0, kept: 0, released: 0 };
    for (const container of document.querySelectorAll('.table-container')) {
      const table = container.querySelector('table');
      if (!table) continue;
      report.examined++;
      const page = container.closest('.wide-table-page, .wide-math-page');
      const pageHeight = (page ? 174 : 261) * 96 / 25.4;
      const existingBlock = container.parentElement?.matches('.pptor-table-block') ? container.parentElement : null;
      const previous = container.previousElementSibling;
      const caption = isTableCaption(previous) ? previous : null;
      const blockHeight = existingBlock ? outerHeight(existingBlock) : outerHeight(container) + outerHeight(caption);
      const keepTogether = blockHeight <= pageHeight / 3;
      if (keepTogether) {
        let block = existingBlock;
        if (!block) {
          block = document.createElement('div');
          block.className = 'pptor-table-block';
          const insertionPoint = caption || container;
          insertionPoint.parentNode.insertBefore(block, insertionPoint);
          if (caption) block.appendChild(caption);
          block.appendChild(container);
        }
        block.classList.add('pptor-keep-together');
        report.kept++;
      } else {
        if (existingBlock) {
          existingBlock.classList.remove('pptor-keep-together');
          while (existingBlock.firstChild) existingBlock.parentNode.insertBefore(existingBlock.firstChild, existingBlock);
          existingBlock.remove();
        }
        report.released++;
      }
    }
    document.documentElement.dataset.pptorTableLayout = 'ready';
    window.__pptorTableLayoutReport = report;
    return report;
  };
  window.__pptorPrepareTableBlocksForPrint = prepare;
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', prepare, { once: true });
  else prepare();
  if (document.fonts?.ready) document.fonts.ready.then(prepare);
  window.addEventListener('beforeprint', prepare);
  window.addEventListener('resize', prepare, { passive: true });
})();
`;

const MATH_TAG_FIT_SCRIPT = `
(() => {
  const minScale = 0.8;
  const gap = 8;
  const epsilon = 0.5;

  const fitTaggedMath = () => {
    const report = { examined: 0, adjusted: [], widePages: [], unresolved: [] };
    const printMedia = window.matchMedia && window.matchMedia('print').matches;
    if (!printMedia) {
      for (const page of document.querySelectorAll('.wide-math-page[data-pptor-math-tag]')) {
        const wrapper = [...page.children].find((node) => node.classList.contains('math-block-tagged'));
        if (!wrapper || !page.parentNode) continue;
        page.parentNode.insertBefore(wrapper, page);
        page.remove();
      }
    }
    const measure = (wrapper, tag, bases) => {
      const bounds = wrapper.getBoundingClientRect();
      const tagRect = tag.getBoundingClientRect();
      const baseRects = bases.map((base) => base.getBoundingClientRect());
      const overlapsTag = baseRects.some((rect) =>
        rect.bottom > tagRect.top + epsilon && rect.top < tagRect.bottom - epsilon &&
        rect.right + gap > tagRect.left && rect.left < tagRect.right - epsilon
      );
      const bodyOverflow = baseRects.some((rect) =>
        rect.left < bounds.left - epsilon || rect.right > bounds.right + epsilon
      );
      const tagOverflow = tagRect.left < bounds.left - epsilon || tagRect.right > bounds.right + epsilon;
      return {
        fits: !overlapsTag && !bodyOverflow && !tagOverflow,
        overlapsTag,
        bodyOverflow,
        tagOverflow,
        bodyLeft: Math.min(...baseRects.map((rect) => rect.left)),
        bodyRight: Math.max(...baseRects.map((rect) => rect.right)),
        tagLeft: tagRect.left,
        tagRight: tagRect.right,
        wrapperLeft: bounds.left,
        wrapperRight: bounds.right
      };
    };

    for (const wrapper of document.querySelectorAll('.math-block-tagged')) {
      const display = [...wrapper.querySelectorAll('.katex-display')]
        .find((node) => node.closest('.math-block-tagged') === wrapper);
      const html = display && display.querySelector('.katex-html');
      const tag = html && [...html.children].find((node) => node.classList.contains('tag'));
      const bases = html && [...html.children].filter((node) => node.classList.contains('base'));
      if (!display || !tag || !bases || !bases.length) continue;
      report.examined++;

      if (!display.hasAttribute('data-pptor-original-inline-font-size')) {
        display.dataset.pptorOriginalInlineFontSize = display.style.fontSize;
      }
      display.style.fontSize = display.dataset.pptorOriginalInlineFontSize;
      const originalSize = Number.parseFloat(getComputedStyle(display).fontSize) || 16;
      wrapper.removeAttribute('data-pptor-print-tag-scale');
      if (measure(wrapper, tag, bases).fits) continue;

      let low = minScale;
      let high = 1;
      display.style.fontSize = String(originalSize * minScale) + 'px';
      let atMinimum = measure(wrapper, tag, bases);
      let usesWidePage = false;
      if (!atMinimum.fits && window.matchMedia && window.matchMedia('print').matches &&
          !wrapper.closest('table') && !wrapper.closest('.wide-math-page') && wrapper.parentNode) {
        const widePage = document.createElement('div');
        widePage.className = 'wide-math-page wide-table-page';
        widePage.dataset.pptorMathTag = tag.textContent.trim();
        wrapper.parentNode.insertBefore(widePage, wrapper);
        widePage.appendChild(wrapper);
        usesWidePage = true;
        atMinimum = measure(wrapper, tag, bases);
      }
      if (!atMinimum.fits) {
        report.unresolved.push({ tag: tag.textContent.trim(), scale: minScale, ...atMinimum });
        continue;
      }

      for (let attempt = 0; attempt < 10; attempt++) {
        const middle = (low + high) / 2;
        display.style.fontSize = String(originalSize * middle) + 'px';
        if (measure(wrapper, tag, bases).fits) low = middle;
        else high = middle;
      }
      display.style.fontSize = String(originalSize * low) + 'px';
      wrapper.dataset.pptorPrintTagScale = low.toFixed(3);
      const fit = { tag: tag.textContent.trim(), scale: low, ...measure(wrapper, tag, bases) };
      if (usesWidePage) report.widePages.push(fit);
      else report.adjusted.push(fit);
    }

    document.documentElement.dataset.pptorMathTagFit = report.unresolved.length ? 'unresolved' : 'ok';
    window.__pptorMathTagFitReport = report;
    return report;
  };

  window.__pptorFitMathTagsForPrint = fitTaggedMath;
  const schedule = () => window.requestAnimationFrame ? window.requestAnimationFrame(fitTaggedMath) : setTimeout(fitTaggedMath, 0);
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', schedule, { once: true });
  else schedule();
  if (document.fonts && document.fonts.ready) document.fonts.ready.then(schedule);
  window.addEventListener('resize', schedule, { passive: true });
  window.addEventListener('beforeprint', fitTaggedMath);
  window.addEventListener('afterprint', schedule);
  const printMedia = window.matchMedia('print');
  if (printMedia.addEventListener) {
    printMedia.addEventListener('change', (event) => event.matches ? fitTaggedMath() : schedule());
  } else if (printMedia.addListener) {
    printMedia.addListener((event) => event.matches ? fitTaggedMath() : schedule());
  }
})();
`;

function normalizeTexForKatex(tex) {
  let s = String(tex || '');
  s = s
    .replace(/<sup\b[^>]*>([^<>]*)<\/sup>/gi, '^{$1}')
    .replace(/<sub\b[^>]*>([^<>]*)<\/sub>/gi, '_{$1}');

  for (let i = 0; i < 4; i++) {
    const merged = s
      .replace(/\}\s*\^\s*\{([^{}]*)\}\s*\^\s*\{([^{}]*)\}/g, '}^{$1$2}')
      .replace(/\}\s*_\s*\{([^{}]*)\}\s*_\s*\{([^{}]*)\}/g, '}_{$1$2}');
    if (merged === s) break;
    s = merged;
  }
  s = normalizeBoldMathcal(s);
  return s

    .replace(/\\texteuro\b/g, '\\text{\\char"20AC}')

    .replace(/\\textup\s*\{\s*\\texttt\s*\{\s*\\textbf\s*\{\s*\\\^\s*\{\s*([A-Za-z])\s*\}\s*\}\s*\}\s*\}/g,
      '\\mathtt{\\mathbf{\\hat{$1}}}')
    .replace(/\\leqslant\b/g, '\\leq')
    .replace(/\\geqslant\b/g, '\\geq')
    .replace(/\\(?:nonumber|notag)\b/g, '')
    .replace(/\\label\s*\{[^{}]*\}/g, '');
}

function normalizeBoldMathcal(source) {
  const input = String(source || '');
  const command = /\\mathbfcal\b/g;
  let output = '';
  let cursor = 0;
  let match;
  while ((match = command.exec(input))) {
    output += input.slice(cursor, match.index);
    const commandEnd = match.index + match[0].length;
    if (match.index > 0 && input[match.index - 1] === '\\') {
      output += match[0];
      cursor = commandEnd;
      continue;
    }
    let argumentStart = commandEnd;
    while (/\s/.test(input[argumentStart] || '')) argumentStart++;
    const argument = input[argumentStart] === '{' ? readTexGroup(input, argumentStart) : null;
    if (!argument) {
      output += match[0];
      cursor = commandEnd;
      continue;
    }
    output += `\\boldsymbol{\\mathcal{${argument.content}}}`;
    cursor = argument.nextIndex;
    command.lastIndex = cursor;
  }
  return output + input.slice(cursor);
}

function renderMath(tex, display, enabled = true) {
  let input = String(tex || '').trim();
  if (!display && enabled) {
    const singleCell = input.match(/^\\begin\s*\{\s*array\s*\}\s*\{\s*[lcr]\s*\}([\s\S]*?)\\end\s*\{\s*array\s*\}$/);
    if (singleCell && !/&|\\\\|\\(?:begin|end|hline|cline|multicolumn|multirow)\b/.test(singleCell[1])) {
      let body = singleCell[1].trim();
      while (body.startsWith('{')) {
        const group = readTexGroup(body, 0);
        if (!group || group.nextIndex !== body.length) break;
        body = group.content.trim();
      }
      input = body || input;
    }
  }
  const source = normalizeTexForKatex(input);
  if (!enabled || !source) return `<span class="math-source">${escapeHtml(source)}</span>`;
  const renderer = loadKatex();
  if (renderer) {
    try {
      return renderer.renderToString(source, {
        displayMode: !!display,
        throwOnError: true,
        output: 'htmlAndMathml'
      });
    } catch {

    }
  }
  return `<span class="math-source">${escapeHtml(source)}</span>`;
}

function renderDisplayMath(tex, options = {}) {
  const rendered = renderMath(tex, true, options.renderMath !== false);
  const className = /class="katex-tag"/.test(rendered) ? 'math-block math-block-tagged' : 'math-block';
  return `<div class="${className}">${rendered}</div>`;
}

function readTexGroup(source, start) {
  if (source[start] !== '{') return null;
  let depth = 0;
  for (let i = start; i < source.length; i++) {
    if (source[i] === '\\') {
      i++;
      continue;
    }
    if (source[i] === '{') depth++;
    else if (source[i] === '}' && --depth === 0) {
      return { content: source.slice(start + 1, i), nextIndex: i + 1 };
    }
  }
  return null;
}

function isLongExplanatoryMathText(text) {
  const value = String(text || '').trim();
  const words = value.match(/[A-Za-z][A-Za-z0-9'-]*/g) || [];
  return value.length >= 80 && words.length >= 12 &&
    /\b(?:is|are|was|were|refers|represents|denotes|defined|calculated|normalized|number|per)\b/i.test(value) &&
    !/[\\{}^_]/.test(value);
}

function splitLongTextMath(latex) {
  const source = String(latex || '');
  const parts = [];
  let segmentStart = 0;
  let braceDepth = 0;
  let split = false;
  for (let i = 0; i < source.length;) {
    if (source[i] === '\\') {
      if (braceDepth === 0) {
        const command = source.slice(i).match(/^\\text\s*\{/);
        if (command) {
          const groupStart = i + command[0].lastIndexOf('{');
          const group = readTexGroup(source, groupStart);
          if (group) {
            const variable = group.content.match(/^([A-Za-z][A-Za-z0-9]*)/);
            const tail = variable ? group.content.slice(variable[0].length) : '';
            const prefix = source.slice(segmentStart, i);
            const hasEquationOperator = /(?:[=+\-−*/×·]|\\(?:cdot|times))\s*$/.test(prefix);
            if (variable && /^[,;:]\s/.test(tail) && isLongExplanatoryMathText(group.content) && hasEquationOperator) {
              parts.push({ type: 'math', latex: prefix + `\\text{${variable[1]}}` });
              parts.push({ type: 'text', text: tail });
              segmentStart = group.nextIndex;
              split = true;
            }
            i = group.nextIndex;
            continue;
          }
        }
      }
      i++;
      while (i < source.length && /[A-Za-z]/.test(source[i])) i++;
      continue;
    }
    if (source[i] === '{') braceDepth++;
    else if (source[i] === '}') braceDepth = Math.max(0, braceDepth - 1);
    i++;
  }
  if (!split) return null;
  const remainder = source.slice(segmentStart);
  if (remainder) parts.push({ type: 'math', latex: remainder });
  return parts;
}

function escapeHtml(s) {
  return String(s)

    .replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f]/g, '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

function renderInline(text, options = {}) {
  const stash = [];
  const hold = (html) => {
    stash.push(html);

    return `\uE000${stash.length - 1}\uE001`;
  };

  let source = String(text || '').replace(/<img\b[^>]*>/gi, tag => hold(sanitizeImage(tag)));

  source = source.replace(/`([^`]+)`/g, (_, code) => hold(`<code>${escapeHtml(code)}</code>`));

  const mathHold = [];
  source = source.replace(/(?<!\\)\$\$([\s\S]+?)(?<!\\)\$\$/g, (_, tex) => {
    mathHold.push(tex);
    return `\uE004${mathHold.length - 1}\uE005`;
  });
  source = source.replace(/(?<!\\)\$((?:\\\$|[^$\r\n])+(?:\r?\n(?:\\\$|[^$\r\n])+)*?)(?<!\\)\$/g, (_, tex) => {
    mathHold.push(tex);
    return `\uE006${mathHold.length - 1}\uE007`;
  });

  source = source.replace(/<(sup|sub)\b[^>]*>([\s\S]*?)<\/\1>/gi, (_, tag, inner) => {
    const cleanInner = escapeHtml(inner.replace(/\\([*_,^~[\]])/g, '$1'));
    return hold(`<${tag.toLowerCase()}>${cleanInner}</${tag.toLowerCase()}>`);
  });

  source = source.replace(/\\([*_,^~[\]$])/g, (_, ch) => hold(escapeHtml(ch)));
  let s = escapeHtml(source);

  const renderInlineMath = (tex, display) => {
    const split = options.tableCellMath ? splitLongTextMath(tex) : null;
    const renderPart = (latex, isDisplay) => isDisplay
      ? renderDisplayMath(latex, options)
      : `<span class="math-inline">${renderMath(latex, false, options.renderMath !== false)}</span>`;
    if (!split) return renderPart(tex, display);
    return split.map((part) => part.type === 'math'
      ? renderPart(part.latex, display)
      : `<span class="table-math-text">${escapeHtml(part.text)}</span>`).join('');
  };
  s = s.replace(/\uE004(\d+)\uE005/g, (_, i) => hold(renderInlineMath(mathHold[Number(i)], true)));
  s = s.replace(/\uE006(\d+)\uE007/g, (_, i) => hold(renderInlineMath(mathHold[Number(i)], false)));

  s = s.replace(/!\[([^\]]*)\]\(([^)\s]+)(?:\s+&quot;[^&]*&quot;)?\)/g, (_, alt, src) => {
    if (!isSafeImgSrc(src)) return hold(`<span class="img-broken">[图片：${escapeHtml(alt || src)}]</span>`);
    return hold(`<img src="${src}" alt="${alt}" loading="lazy">`);
  });
  s = s.replace(/\[([^\]]+)\]\(([^)\s]+)(?:\s+&quot;[^&]*&quot;)?\)/g, (_, label, href) => {
    if (!isSafeHref(href)) return hold(`${label}`);
    return hold(`<a href="${href}" target="_blank" rel="noopener">${label}</a>`);
  });

  s = s.replace(/\*\*([^*]+)\*\*/g, '<strong>$1</strong>');
  s = s.replace(/__([^_]+)__/g, '<strong>$1</strong>');
  s = s.replace(/(^|[^*\w])\*([^*\n]+)\*/g, '$1<em>$2</em>');
  s = s.replace(/~~([^~]+)~~/g, '<del>$1</del>');
  s = s.replace(/\^([^^]+)\^/g, '<sup>$1</sup>');

  return s.replace(/\uE000(\d+)\uE001/g, (_, i) => stash[Number(i)]);
}

function isBlockStarter(t, next) {
  if (!t) return true;
  if (/^(```|~~~)/.test(t)) return true;
  if (/^\$\$/.test(t)) return true;
  if (/^#{1,6}\s/.test(t)) return true;
  if (/^(-{3,}|\*{3,}|_{3,})$/.test(t)) return true;
  if (isTableStart(t, next)) return true;
  if (t.startsWith('>')) return true;
  if (/^([-*+]|\d+\.)\s+/.test(t)) return true;
  return false;
}

function isSafeHref(href) {
  const h = String(href || '').trim();
  if (!h) return false;
  if (/^(?:https?:|mailto:|#)/i.test(h)) return true;
  if (/^data:image\//i.test(h)) return true;

  if (!/:/.test(h)) return true;
  return false;
}

function isSafeImgSrc(src) {
  const s = String(src || '').trim();
  if (!s) return false;
  if (/^data:image\/(?:png|jpe?g|gif|webp|bmp|svg\+xml|avif);base64,[a-z0-9+/=\s]+$/i.test(s)) return true;
  if (/^data:/i.test(s)) return false;

  if (/^https?:/i.test(s)) return false;

  if (!/:/.test(s)) return true;
  return false;
}

function decodeHtmlEntities(text) {
  const fromCode = code => Number.isInteger(code) && code > 0 && code <= 0x10ffff && (code < 0xd800 || code > 0xdfff)
    ? String.fromCodePoint(code) : '\uFFFD';
  const once = (s) => String(s || '')
    .replace(/&#x([0-9a-f]+);/gi, (_, hex) => {
      const code = parseInt(hex, 16);
      return fromCode(code);
    })
    .replace(/&#(\d+);/g, (_, dec) => {
      const code = parseInt(dec, 10);
      return fromCode(code);
    })
    .replace(/&nbsp;/gi, ' ')
    .replace(/&lt;/gi, '<')
    .replace(/&gt;/gi, '>')
    .replace(/&quot;/gi, '"')
    .replace(/&apos;/gi, "'")
    .replace(/&mdash;/gi, '—')
    .replace(/&ndash;/gi, '–')
    .replace(/&hellip;/gi, '…')
    .replace(/&amp;/gi, '&');
  let out = String(text || '');
  for (let i = 0; i < 3; i++) {
    const next = once(out);
    if (next === out) break;
    out = next;
  }
  return out;
}

function htmlAttributes(tag) {
  const attrs = {};
  const body = tag.replace(/^<\/?[a-z][a-z0-9-]*/i, '');
  for (const match of body.matchAll(/([a-z][a-z0-9-]*)\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>]+))/gi)) {
    const key = match[1].toLowerCase();
    if (!(key in attrs)) attrs[key] = decodeHtmlEntities(match[2] ?? match[3] ?? match[4]);
  }
  return attrs;
}

function sanitizeImage(tag) {
  const attrs = htmlAttributes(tag);
  if (!isSafeImgSrc(attrs.src)) return '<span class="img-broken">[图片不可用]</span>';
  let result = '<img src="' + escapeHtml(attrs.src) + '" alt="' + escapeHtml(attrs.alt || '') + '" loading="lazy"';
  const classes = String(attrs.class || '').split(/\s+/).filter(value => ['math-fallback', 'math-fallback-wide'].includes(value));
  if (classes.length) result += ' class="' + classes.join(' ') + '"';
  for (const key of ['width', 'height', 'data-pptor-columns']) {
    const value = Number(attrs[key]);
    const max = key === 'data-pptor-columns' ? 6 : 10000;
    if (value > 0 && value <= max) result += ' ' + key + '="' + value + '"';
  }
  return result + '>';
}

function sanitizeTableHtml(html) {
  const allowed = new Set(['table', 'thead', 'tbody', 'tfoot', 'tr', 'td', 'th', 'caption', 'colgroup', 'col',
    'img', 'sup', 'sub', 'br', 'strong', 'em', 'b', 'i', 'code', 'a']);
  return String(html || '')
    .replace(/<(script|style|iframe|object)\b[^>]*>[\s\S]*?<\/\1\s*>/gi, '')
    .replace(/<[^>]*>/g, tag => {
      const name = tag.match(/^<\/?([a-z][a-z0-9-]*)/i)?.[1].toLowerCase();
      if (!allowed.has(name)) return '';
      if (/^<\//.test(tag)) return '</' + name + '>';
      if (name === 'img') return sanitizeImage(tag);
      const attrs = htmlAttributes(tag);
      let result = '<' + name;
      for (const key of ['rowspan', 'colspan']) {
        const value = Number(attrs[key]);
        if (Number.isInteger(value) && value > 0 && value <= 1000) result += ' ' + key + '="' + value + '"';
      }
      if (name === 'a' && isSafeHref(attrs.href)) result += ' href="' + escapeHtml(attrs.href) + '" rel="noopener"';
      return result + '>';
    });
}

function parseHtmlTableRowCells(rowHtml) {
  return [...String(rowHtml || '').matchAll(/<(td|th)\b([^>]*)>([\s\S]*?)<\/\1\s*>/gi)].map((match) => {
    const attributes = match[2] || '';
    const classMatch = attributes.match(/\bclass\s*=\s*(["'])(.*?)\1/i);
    const classNames = classMatch ? classMatch[2].split(/\s+/).filter(Boolean) : [];
    const span = (name) => {
      const value = attributes.match(new RegExp(`\\b${name}\\s*=\\s*["']?(\\d+)`, 'i'));
      return value ? Math.max(1, Number(value[1])) : 1;
    };
    const intrinsicText = decodeHtmlEntities(match[3]
      .replace(/<br\s*\/?>/gi, ' ')
      .replace(/<[^>]+>/g, '')).replace(/\s+/g, ' ').trim();
    const text = decodeHtmlEntities(match[3].replace(/<[^>]+>/g, ' ')).replace(/\s+/g, ' ').trim();
    const style = attributes.match(/\bstyle\s*=\s*(["'])(.*?)\1/i)?.[2] || '';
    const noWrap = /\bnowrap\b/i.test(attributes) || /white-space\s*:\s*nowrap/i.test(style) ||
      classNames.some((name) => name === 'numeric' || name === 'table-code');
    return { tag: match[1].toLowerCase(), text, intrinsicText, classNames, noWrap, rowSpan: span('rowspan'), colSpan: span('colspan') };
  });
}

const PORTRAIT_CONTENT_WIDTH_MM = 178;

function tableRowsForSizing(table) {
  if (Array.isArray(table)) {
    return table.map((row) => (Array.isArray(row) ? row : [row]).map((cell) => ({
      text: decodeHtmlEntities(String(cell == null ? '' : cell)
        .replace(/<br\s*\/?>/gi, ' ').replace(/<[^>]+>/g, '')).replace(/\s+/g, ' ').trim(),
      intrinsicText: decodeHtmlEntities(String(cell == null ? '' : cell)
        .replace(/<br\s*\/?>/gi, ' ').replace(/<[^>]+>/g, '')).replace(/\s+/g, ' ').trim(),
      noWrap: false,
      colSpan: 1
    })));
  }
  return [...String(table || '').matchAll(/<tr\b[^>]*>[\s\S]*?<\/tr\s*>/gi)]
    .map((match) => parseHtmlTableRowCells(match[0]));
}

function estimatedGlyphWidthMm(char) {
  if (/[\u2e80-\u9fff\uf900-\ufaff]/.test(char)) return 3.4;
  if (/[A-Z]/.test(char)) return 2.25;
  if (/[a-z]/.test(char)) return 1.95;
  if (/[0-9]/.test(char)) return 1.85;
  if (/\s/.test(char)) return 1.05;
  return 1.15;
}

function estimatedFlatTextWidthMm(text) {
  return [...String(text || '')].reduce((width, char) => width + estimatedGlyphWidthMm(char), 0);
}

function estimatedWordWidthMm(text) {
  const words = String(text || '').match(/[^\s\u200b]+/g) || [];
  return Math.max(0, ...words.map(estimatedFlatTextWidthMm)) + 7;
}

function inlineMathWidthMm(text) {
  const formulas = [...String(text || '').matchAll(/(?<!\\)(?<!\$)\$([^$\n]+)(?<!\\)\$(?!\$)/g)];
  return Math.max(0, ...formulas.map((match) => {
    const visible = match[1]
      .replace(/\\[A-Za-z]+\s*/g, '')
      .replace(/\\[{}$%]/g, '')
      .replace(/[{}_^]/g, '')
      .replace(/\\[,;:! ]/g, '')
      .replace(/\s+/g, '');

    return estimatedFlatTextWidthMm(visible) * 1.2 + 7;
  }));
}

function isNumericMathCell(value) {
  const source = String(value || '').replace(/<[^>]*>/g, '').trim();
  const match = source.match(/^\$([^$]+)\$$/);
  if (!match) return false;
  const visible = match[1]
    .replace(/\\[A-Za-z]+\s*/g, '')
    .replace(/\\[{}$%]/g, '')
    .replace(/[{}_^\s]/g, '');
  const letters = visible.match(/[A-Za-z]/g) || [];
  return /\d/.test(visible) && letters.length <= 6 && letters.every((char) => /[a-d]/i.test(char)) &&
    /^[\da-d.,+\-−–—%*()\[\]±×÷°/]+$/i.test(visible);
}

function isNumericResultCell(value) {
  return isNumericTableCell(value) || isNumericMathCell(value);
}

function estimatedCellMinWidthMm(cell) {
  const text = String(cell.intrinsicText || cell.text || '');
  if (cell.noWrap || isNumericTableCell(text)) return estimatedFlatTextWidthMm(text) + 7;
  return Math.max(estimatedWordWidthMm(text), inlineMathWidthMm(text));
}

function numericResultProfile(table, rows) {
  const headerRows = Array.isArray(table)
    ? 1
    : ((String(table || '').match(/<thead\b[^>]*>[\s\S]*?<\/thead\s*>/i)?.[0].match(/<tr\b/gi) || []).length ||
      inferHtmlTableHeaderRows(table) || 1);
  const resultRows = rows.slice(headerRows).map((row) => row.filter((cell) => String(cell.intrinsicText || cell.text || '').trim()))
    .filter((row) => row.length >= 2 && row.filter((cell) => isNumericResultCell(cell.intrinsicText || cell.text)).length >= Math.max(2, Math.ceil(row.length / 2)));
  const resultCells = resultRows.flat();
  const numericRatio = resultCells.length
    ? resultCells.filter((cell) => isNumericResultCell(cell.intrinsicText || cell.text)).length / resultCells.length
    : 0;
  return { numericRatio, numericRows: resultRows.length };
}

function tableNeedsLandscape(table) {
  const rows = tableRowsForSizing(table);
  if (!rows.length) return false;
  const columnCount = Math.max(0, ...rows.map((row) => row.reduce((sum, cell) => sum + (cell.colSpan || 1), 0)));
  if (columnCount > 8) return true;
  if (columnCount < 5) return false;

  const minWidths = Array(columnCount).fill(6.5);
  for (const row of rows) {
    let column = 0;
    for (const cell of row) {
      const span = Math.max(1, Number(cell.colSpan) || 1);
      const perColumn = Math.max(6.5, estimatedCellMinWidthMm(cell) / span);
      for (let offset = 0; offset < span && column + offset < columnCount; offset++) {
        minWidths[column + offset] = Math.max(minWidths[column + offset], perColumn);
      }
      column += span;
    }
  }
  const estimatedWidth = minWidths.reduce((sum, width) => sum + width, 0);
  const resultProfile = numericResultProfile(table, rows);
  if (columnCount >= 6) {
    if (estimatedWidth > PORTRAIT_CONTENT_WIDTH_MM) return true;

    return resultProfile.numericRatio >= 0.55 && resultProfile.numericRows >= 1 &&
      estimatedWidth >= PORTRAIT_CONTENT_WIDTH_MM * 0.85;
  }

  return resultProfile.numericRatio >= 0.55 && resultProfile.numericRows >= 1 &&
    estimatedWidth >= PORTRAIT_CONTENT_WIDTH_MM * 0.85;
}

function inferHtmlTableHeaderRows(html) {
  const source = String(html || '');
  if (/<thead\b/i.test(source)) return 0;
  const rows = [...source.matchAll(/<tr\b[^>]*>[\s\S]*?<\/tr\s*>/gi)];
  if (!rows.length) return 0;
  const cells = parseHtmlTableRowCells(rows[0][0]);
  if (!cells.length) return 0;
  const labels = /\b(?:map|criteria|layers?|data|goal|cluster|factor|scheme|concentration|estimate|error|effect|section|group|records|category|categories|indicator|indicators|description|calculation|method|weight|weights|source|sources|format|resolution|time|year|unit|mean|median|average|std|standard deviation|count|value|variable|parameter|site|location|class|type|rank|area|province|region|scenario|personnel|occupancy|period|component|part|material|fraction|slope|elevation|impervious|vegetation|building|road|roof|water|soil|bare|tree|grass|canopy|population|compound|basis|residential|nonresidential|cancer|exceedance|congener|isomer)\b|地图|标准|图层|数据|目标|聚类|因子|方案|浓度|估计|误差|效应|部分|组别|分类|记录|类别|指标|描述|计算方法|权重|来源|格式|分辨率|时间|年份|单位|均值|平均值|标准差|数量|数值|变量|参数|站点|地点|类型|等级|面积|省份|区域|情景|人员|占用|时段|期间|部件|材料/i;
  const groupedTopWidth = cells.reduce((sum, cell) => sum + cell.colSpan, 0);
  const colspanOnly = cells.some((cell) => cell.colSpan > 1) && cells.every((cell) => cell.rowSpan === 1);
  if (colspanOnly && rows.length >= 4 && cells.every((cell) => cell.text && !isNumericTableCell(cell.text))) {
    const leaves = parseHtmlTableRowCells(rows[1][0]);
    const leafWidth = leaves.reduce((sum, cell) => sum + cell.colSpan, 0);
    const leafLabels = leaves.filter((cell) => labels.test(cell.text)).length;
    const numericDataRows = rows.slice(2, 7).map((row) => parseHtmlTableRowCells(row[0]))
      .filter((row) => row.reduce((sum, cell) => sum + cell.colSpan, 0) === leafWidth &&
        row.filter((cell) => isNumericTableCell(cell.text)).length >= Math.max(2, Math.ceil(leafWidth / 4)));
    if (leaves.length && groupedTopWidth === leafWidth && leafLabels >= 1 && numericDataRows.length >= 2) return 2;
  }
  const labelCount = cells.filter((cell) => labels.test(cell.text)).length;
  const hasGroupedHeader = cells.some((cell) => cell.colSpan > 1);
  const boundedRowSpan = cells.some(cell => cell.rowSpan > 1) && cells.every(cell => cell.rowSpan <= 4);
  const groupedLabels = hasGroupedHeader && boundedRowSpan && labelCount > 0 &&
    cells.every(cell => cell.text && cell.text.length <= 80 && !isNumericTableCell(cell.text));
  const dataRows = rows.slice(1, 5).map(row => parseHtmlTableRowCells(row[0]));
  const numericColumns = cells.filter((cell, column) => cell.text && !isNumericTableCell(cell.text) &&
    dataRows.filter(row => row.length === cells.length && isNumericTableCell(row[column].text)).length >= 2).length;
  const dataContrast = numericColumns >= Math.min(2, Math.ceil(cells.length / 2)) &&
    cells.every(cell => cell.text && cell.text.length <= 80 && !isNumericTableCell(cell.text));
  const clearlyHeader = cells.some((cell) => cell.tag === 'th') ||
    groupedLabels ||
    dataContrast ||
    (cells.every((cell) => !isNumericTableCell(cell.text)) && labelCount >= Math.max(2, Math.ceil(cells.length / 2)));
  if (!clearlyHeader) return 0;
  const maxHeaderRows = Math.min(rows.length, Math.max(1, ...cells.map((cell) => cell.rowSpan)));
  let headerRows = 1;
  for (let rowIndex = 1; rowIndex < maxHeaderRows; rowIndex++) {
    const subheaderCells = parseHtmlTableRowCells(rows[rowIndex][0]);
    const subheaderLabelCount = subheaderCells.filter((cell) => labels.test(cell.text)).length;
    const expectedColumns = cells.filter(cell => cell.rowSpan <= rowIndex).reduce((sum, cell) => sum + cell.colSpan, 0);
    const numericSubheader = hasGroupedHeader && subheaderCells.length > 0 &&
      subheaderCells.reduce((sum, cell) => sum + cell.colSpan, 0) === expectedColumns &&
      subheaderCells.every(cell => isNumericTableCell(cell.text));
    const looksLikeSubheader = subheaderCells.some((cell) => cell.tag === 'th') ||
      numericSubheader ||
      subheaderLabelCount >= Math.max(1, Math.ceil(subheaderCells.length / 2)) ||
      (hasGroupedHeader && subheaderCells.length > 0 && subheaderCells.every((cell) => cell.text && !isNumericTableCell(cell.text)));
    if (!looksLikeSubheader) break;
    headerRows++;
  }

  return headerRows === maxHeaderRows ? headerRows : 0;
}

function wrapInferredTableHead(html, headerRows) {
  if (headerRows < 1 || /<thead\b/i.test(html)) return html;
  const tableMatch = String(html).match(/^(\s*<table\b[^>]*>)([\s\S]*)(<\/table\s*>\s*)$/i);
  if (!tableMatch || /<table\b/i.test(tableMatch[2])) return html;
  const content = tableMatch[2].replace(/<\/?tbody\b[^>]*>/gi, '');
  const rows = [...content.matchAll(/<tr\b[^>]*>[\s\S]*?<\/tr\s*>/gi)];
  if (!rows.length || rows.length < headerRows) return html;
  const firstStart = rows[0].index;
  const lastRow = rows[rows.length - 1];
  const prefix = content.slice(0, firstStart);
  const suffix = content.slice(lastRow.index + lastRow[0].length);
  const asHeader = (row) => row[0]
    .replace(/<td\b([^>]*)>/gi, '<th$1>')
    .replace(/<\/td\s*>/gi, '</th>');
  const thead = rows.slice(0, headerRows).map(asHeader).join('');
  const tbody = rows.slice(headerRows).map((row) => row[0]).join('');
  return `${tableMatch[1]}${prefix}<thead>${thead}</thead>${tbody ? `<tbody>${tbody}</tbody>` : ''}${suffix}${tableMatch[3]}`;
}

function renderTableHtml(html, options = {}) {
  let sanitized = sanitizeTableHtml(html);
  const inferredHeaderRows = inferHtmlTableHeaderRows(sanitized);
  if (inferredHeaderRows) sanitized = wrapInferredTableHead(sanitized, inferredHeaderRows);
  const rows = [...sanitized.matchAll(/<tr\b[^>]*>[\s\S]*?<\/tr\s*>/gi)];
  const columns = Math.max(0, ...rows.map((row) =>
    [...row[0].matchAll(/<t[dh]\b[^>]*>/gi)].reduce((count, cell) => {
      const span = cell[0].match(/\bcolspan\s*=\s*["']?(\d+)/i);
      return count + Math.max(1, Number(span && span[1]) || 1);
    }, 0)
  ));
  const needsLandscape = tableNeedsLandscape(sanitized);
  const tableClasses = [];
  if (columns === 2) tableClasses.push('table-two-column');
  if (columns > 8) tableClasses.push('table-compact');
  if (needsLandscape) tableClasses.push('table-wide');
  if (columns >= 14) tableClasses.push('table-ultra-compact');
  if (!needsLandscape && columns >= 5 && rows.some(row => parseHtmlTableRowCells(row[0]).some(cell => cell.text.length > 120))) tableClasses.push('table-dense');
  const tableClass = tableClasses.join(' ');
  if (tableClass) {
    sanitized = sanitized.replace(/<table\b([^>]*)>/i, (_match, attrs) => {
      const classMatch = attrs.match(/\bclass\s*=\s*(["'])(.*?)\1/i);
      if (!classMatch) return '<table' + attrs + ' class="' + tableClass + '">';
      const existing = new Set(classMatch[2].split(/\s+/));
      const additions = tableClass.split(/\s+/).filter((name) => name && !existing.has(name));
      if (!additions.length) return '<table' + attrs + '>';
      const nextAttrs = attrs.replace(classMatch[0], 'class=' + classMatch[1] + classMatch[2] + ' ' + additions.join(' ') + classMatch[1]);
      return '<table' + nextAttrs + '>';
    });
  }

  return sanitized.replace(/<(td|th)\b([^>]*)>([\s\S]*?)<\/\1\s*>/gi, (_match, tag, attrs, inner) => {
    const trimmed = inner.trim();
    if (!trimmed) return `<${tag}${attrs}></${tag}>`;

    const decoded = decodeHtmlEntities(trimmed);
    const cellClass = isNumericTableCell(decoded)
      ? 'numeric'
      : /https?:\/\//i.test(decoded)
        ? 'long-url'
        : tag.toLowerCase() === 'td' && /^(?=[A-Za-z0-9_-]*[A-Za-z])(?=[A-Za-z0-9_-]*\d)[A-Za-z0-9_-]{1,16}$/.test(decoded)
          ? 'table-code' : '';
    const classMatch = attrs.match(/\bclass\s*=\s*(["'])(.*?)\1/i);
    const nextAttrs = cellClass
      ? classMatch
        ? attrs.replace(classMatch[0], 'class=' + classMatch[1] + classMatch[2] + ' ' + cellClass + classMatch[1])
        : attrs + ' class="' + cellClass + '"'
      : attrs;
    return '<' + tag + nextAttrs + '>' + renderInline(splitInlineListItems(decoded, '<br>'), { ...options, tableCellMath: true }) + '</' + tag + '>';
  });
}

function normalizeWidePageTableCaption(block) {
  const source = String(block || '');
  if (/^<(?:p|h[3-4]) class="caption"/.test(source)) return source;
  const boldParagraph = source.match(/^<p>\s*<strong>([\s\S]*?)<\/strong>\s*<\/p>$/i);
  if (!boldParagraph) return '';
  const text = decodeHtmlEntities(boldParagraph[1].replace(/<[^>]+>/g, ' ')).replace(/\s+/g, ' ').trim();
  if (!TAB_CAPTION_RE.test(text) || BODY_CAPTION_REF_RE.test(text)) return '';
  return source.replace(/^<p>/i, '<p class="caption">');
}

function isNumericTableCell(value) {
  const numericText = String(value || '').replace(/<[^>]*>/g, '').replace(/\$/g, '').replace(/\//g, '').trim();
  return /^[\s\d.,+\-−–—%*=<>()[\]±×÷°]+$/.test(numericText);
}

const INLINE_LIST_MARKER_RE = /(^|[^\s>-])-\s+(?=\S)/g;
function splitInlineListItems(text, separator = '；') {
  const src = String(text || '');
  const plain = src.replace(/<[^>]+>/g, '');
  const markers = (plain.match(INLINE_LIST_MARKER_RE) || []).length;
  if (markers < 2) return src;
  return src
    .split(/(<[^>]*>)/)
    .map((seg, idx) => (idx % 2 === 1 ? seg : seg.replace(INLINE_LIST_MARKER_RE, `$1${separator}- `)))
    .join('');
}

function htmlTableToMarkdown(html) {
  const rowRe = /<tr\b[^>]*>([\s\S]*?)<\/tr\s*>/gi;
  const rawRows = [];
  let rowMatch;
  while ((rowMatch = rowRe.exec(String(html || '')))) {
    const cells = [];
    const cellRe = /<(td|th)\b([^>]*)>([\s\S]*?)<\/\1\s*>/gi;
    let cellMatch;
    while ((cellMatch = cellRe.exec(rowMatch[1]))) {
      const attrs = cellMatch[2] || '';
      const span = (name) => {
        const m = attrs.match(new RegExp(`${name}\\s*=\\s*["']?(\\d+)`, 'i'));
        return m ? Math.max(1, parseInt(m[1], 10)) : 1;
      };
      let text = cellMatch[3]
        .replace(/<br\s*\/?>/gi, '；')
        .replace(/<\/(?:p|li|div|h[1-6]|tr)>/gi, '；')
        .replace(/<(?:sup|sub)\b[^>]*>([\s\S]*?)<\/(?:sup|sub)>/gi, '^$1^')
        .replace(/<[^>]+>/g, '')
        .replace(/[\r\n]+/g, ' ');
      text = decodeHtmlEntities(text);

      text = text.replace(/；(\s*；)+/g, '；').replace(/^\s*[；;]\s*/, '').replace(/\s*[；;]\s*$/, '').trim();

      text = splitInlineListItems(text, '；');
      text = text.replace(/(?<!\\)\|/g, '\\|');
      cells.push({
        text,
        rowSpan: span('rowspan'),
        colSpan: span('colspan')
      });
    }
    if (cells.length) rawRows.push(cells);
  }
  if (!rawRows.length) return html;

  const grid = [];
  for (let r = 0; r < rawRows.length; r++) {
    if (!grid[r]) grid[r] = [];
    let colIdx = 0;
    for (const cell of rawRows[r]) {
      while (grid[r][colIdx] !== undefined) colIdx++;
      for (let rs = 0; rs < cell.rowSpan; rs++) {
        for (let cs = 0; cs < cell.colSpan; cs++) {
          const targetR = r + rs;
          const targetC = colIdx + cs;
          if (!grid[targetR]) grid[targetR] = [];
          grid[targetR][targetC] = cell.text;
        }
      }
      colIdx += cell.colSpan;
    }
  }

  if (!grid.length || !grid[0].length) return html;
  const numCols = Math.max(...grid.map((row) => row.length));
  for (const row of grid) {
    while (row.length < numCols) row.push('');
  }

  if (grid.length > 2) {
    const top = grid[0].map((c) => String(c || '').trim());
    const sub = grid[1].map((c) => String(c || '').trim());
    let same = 0;
    let both = 0;
    for (let c = 0; c < numCols; c++) {
      if (top[c] && sub[c]) {
        both++;
        if (top[c] === sub[c]) same++;
      }
    }
    if (both >= 2 && same >= Math.max(2, Math.ceil(both * 0.5))) {
      grid.splice(0, 2, top.map((cell, c) => {
        const lower = sub[c];
        if (cell && lower && cell !== lower) return `${cell} ${lower}`;
        return cell || lower;
      }));
    }
  }

  const lines = [];
  lines.push('| ' + grid[0].map((c) => c || '-').join(' | ') + ' |');
  lines.push('| ' + new Array(numCols).fill('---').join(' | ') + ' |');
  for (let r = 1; r < grid.length; r++) {
    lines.push('| ' + grid[r].map((c) => c || '').join(' | ') + ' |');
  }
  return lines.join('\n');
}

function convertHtmlTablesToMarkdown(markdown) {
  if (!markdown || !/<table\b/i.test(markdown)) return markdown;
  return markdown.replace(/<table\b[\s\S]*?<\/table\s*>/gi, (tbl) => {
    if (/\b(?:rowspan|colspan)\s*=|<(?:img|sup|sub)\b/i.test(tbl)) return tbl;
    try {
      return '\n\n' + htmlTableToMarkdown(tbl) + '\n\n';
    } catch {
      return tbl;
    }
  });
}

const CAPTION_RE = /^\s*(?:[*_~`#\s]*|[(\[（【]\s*)?(?:附录?|补充)?(?:图|表|表格|Figure|Fig\.|Table|Tab\.)\s*(?:[SsAaBbCcDdEeFf]\s*[-.]?\s*)?[\d一二三四五六七八九十IVXLCDMivxlcdm]+(?:[-.][\d一二三四五六七八九十IVXLCDMivxlcdm]+)*(?:\([a-zA-Z\d]+\)|（[a-zA-Z\d]+）)?(?:\s*[:：.)）\]】]|\s*(?:\*\*|__|\*|_)|[\s\u3000]|$)/i;

const BODY_CAPTION_REF_RE = /^\s*(?:[*_~`#\s]*|[(\[（【]\s*)?(?:附录?|补充)?(?:图|表|表格|Figure|Fig\.|Table|Tab\.)\s*(?:[SsAaBbCcDdEeFf]\s*[-.]?\s*)?[\d一二三四五六七八九十IVXLCDMivxlcdm]+\s*(?:展示|列出|给出|显示|说明|总结|表明|呈现|汇总|描述|对比|包含|用于|(?:shows?|illustrates?|presents?|summari[sz]es?|lists?|displays?|depicts?|compares?|provides?|reports?|indicates?|demonstrates?|reveals?)\b)/i;

const FIG_CAPTION_RE = /^\s*(?:[*_~`#\s]*|[(\[（【]\s*)?(?:附录?|补充)?(?:图|Figure|Fig\.)\s*(?:[SsAaBbCcDdEeFf]\s*[-.]?\s*)?[\d一二三四五六七八九十IVXLCDMivxlcdm]+/i;
const TAB_CAPTION_RE = /^\s*(?:[*_~`#\s]*|[(\[（【]\s*)?(?:附录?|补充)?(?:表|表格|Table|Tab\.)\s*(?:[SsAaBbCcDdEeFf]\s*[-.]?\s*)?[\d一二三四五六七八九十IVXLCDMivxlcdm]+/i;

function isCaptionText(text) {
  const clean = String(text || '').trim();
  if (!clean) return false;
  if (clean.length > 350 && !/^\s*(?:[*_#\s]*|[(\[（【]\s*)?(?:附录?|补充)?(?:图|表格?|Figure|Fig\.|Table|Tab\.)\s*(?:[A-Za-z]\s*[-.]?\s*)?[\d一二三四五六七八九十IVXLCDMivxlcdm]+(?:[-.][\d一二三四五六七八九十IVXLCDMivxlcdm]+)*(?:\([A-Za-z\d]+\)|（[A-Za-z\d]+）)?\s*[.:：]/i.test(clean)) return false;

  if (BODY_CAPTION_REF_RE.test(clean)) return false;
  return CAPTION_RE.test(clean);
}

function isFigureCaption(text) {
  const clean = String(text || '').trim();
  return isCaptionText(clean) && FIG_CAPTION_RE.test(clean);
}

function isTableCaption(text) {
  const clean = String(text || '').trim();
  return isCaptionText(clean) && TAB_CAPTION_RE.test(clean);
}

function isImageBlock(text) {
  const clean = String(text || '').trim();
  if (!clean) return false;
  return /^(!\[[^\]]*\]\([^\)]+\)|<img\b[^>]*>|<p\s+class="img-container">[\s\S]*?<\/p>)$/i.test(clean) ||
    (/^(?:(?:!\[[^\]]*\]\([^\)]+\)|<img\b[^>]*>)\s*)+$/i.test(clean));
}

function isTableBlock(text) {
  const clean = String(text || '').trim();
  return /^<table\b/i.test(clean) || isTableStart(...clean.split('\n', 2));
}

function isHeadingBlock(text) {
  const clean = String(text || '').trim();
  return /^#{1,6}\s/.test(clean);
}

function boldCaptionText(caption) {
  const clean = String(caption || '').trim();
  if (!clean) return caption;
  const heading = clean.match(/^#{1,6}\s+([\s\S]*)$/);
  if (heading && isTableCaption(heading[1])) return clean;
  if (clean.startsWith('**') && clean.endsWith('**')) return clean;
  return `**${clean.replace(/^\*\*+|\*\*+$/g, '')}**`;
}

function applyCjkSpacing(markdown) {
  if (!markdown) return '';
  const lines = String(markdown).split(/\r?\n/);
  let inFence = false;
  let fenceMarker = '';
  const out = [];
  for (const line of lines) {
    const t = line.trim();
    if (!inFence && /^(```|~~~)/.test(t)) {
      inFence = true;
      fenceMarker = openingFence(t);
      out.push(line);
      continue;
    }
    if (inFence) {
      if (closesFence(t, fenceMarker)) inFence = false;
      out.push(line);
      continue;
    }
    if (!t || t.startsWith('|') || t.startsWith('$$') || /<table\b/i.test(t) || /^#{1,6}\s/.test(t) || /^(!\[|<img)/.test(t) || /^\[\[PPTOR_IMAGE_/.test(t)) {
      out.push(line);
      continue;
    }
    let s = line;

    const stash = [];
    s = s.replace(/(https?:\/\/[^\s)>\]]+|\[\[PPTOR_IMAGE_\d+\]\]|\$\$[\s\S]+?\$\$|\$[^$\n]+?\$|`[^`]+`)/g, (m) => {
      stash.push(m);
      return `\uE002${stash.length - 1}\uE003`;
    });

    s = s.replace(/([\u4e00-\u9fff\u3400-\u4dbf\uf900-\ufaff])([A-Za-z0-9])/g, '$1 $2');
    s = s.replace(/([A-Za-z0-9])([\u4e00-\u9fff\u3400-\u4dbf\uf900-\ufaff])/g, '$1 $2');

    s = s.replace(/([\u4e00-\u9fff])\s+([（【「『])/g, '$1$2');
    s = s.replace(/([）】」』])\s+([\u4e00-\u9fff])/g, '$1$2');

    s = s.replace(/([\u4e00-\u9fff])\s*,\s*/g, '$1，');
    s = s.replace(/([\u4e00-\u9fff])\s*;\s*/g, '$1；');
    s = s.replace(/([\u4e00-\u9fff])\s*:\s*/g, '$1：');
    s = s.replace(/\s+/g, (m) => (m.length > 2 ? m : m));
    s = s.replace(/\uE002(\d+)\uE003/g, (_, i) => stash[Number(i)]);
    out.push(s);
  }
  return out.join('\n');
}

function normalizeTableCaptionOrder(markdown) {
  return String(markdown || '').replace(/(^|\n\n)([^\n]{1,300}?)[ \t]*(Table|Tab\.|表)\s*(\d{1,3})\.?[ \t]*\n\n(?=<table\b|\|)/gi,
    (all, boundary, description, label, number) => /[A-Za-z]{24}|[。.]\s*$/.test(description)
      ? `${boundary}${label} ${number}. ${description.trim()}\n\n` : all);
}

function isolateBlockElements(markdown) {
  markdown = normalizeTableCaptionOrder(markdown);
  if (!markdown) return '';
  const lines = String(markdown).split(/\r?\n/);
  const out = [];
  let inFence = false;
  let fenceMarker = '';
  let inMath = false;
  let inHtmlTable = false;
  let inMarkdownTable = false;

  const flushBlank = () => {
    if (out.length && out[out.length - 1].trim() !== '') out.push('');
  };

  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    const t = line.trim();

    if (!inFence && /^(```|~~~)/.test(t)) {
      inFence = true;
      fenceMarker = openingFence(t);
      flushBlank();
      out.push(line);
      continue;
    }
    if (inFence) {
      out.push(line);
      if (closesFence(t, fenceMarker)) {
        inFence = false;
        out.push('');
      }
      continue;
    }

    if (inMath) {
      const close = line.indexOf('$$');
      if (close < 0) {
        out.push(line);
      } else {
        out.push(line.slice(0, close + 2), '');
        inMath = false;
        const rest = line.slice(close + 2).trim();
        if (rest) {
          lines[i] = rest;
          i--;
        }
      }
      continue;
    }
    if (!inHtmlTable && t.startsWith('$$')) {
      flushBlank();
      const close = t.indexOf('$$', 2);
      if (close < 0) {
        out.push(line);
        inMath = true;
      } else {
        if (t.slice(2, close).trim()) out.push(t.slice(0, close + 2), '');
        const rest = t.slice(close + 2).trim();
        if (rest) {
          lines[i] = rest;
          i--;
        }
      }
      continue;
    }

    if (!inHtmlTable && /<table\b/i.test(t)) {
      flushBlank();
      inHtmlTable = !/<\/table\s*>/i.test(t);
      out.push(line);
      if (!inHtmlTable) out.push('');
      continue;
    }
    if (inHtmlTable) {
      out.push(line);
      if (/<\/table\s*>/i.test(t)) {
        inHtmlTable = false;
        out.push('');
      }
      continue;
    }

    if (inMarkdownTable) {
      if (isTableRow(t)) {
        out.push(line);
        continue;
      }
      inMarkdownTable = false;
    }
    if (isTableStart(t, lines[i + 1])) {
      flushBlank();
      out.push(line);
      inMarkdownTable = true;
      continue;
    }

    if (PANEL_LABEL_RE.test(t) && isImageBlock(lines[i + 1])) {
      flushBlank();
      out.push(line);
      out.push('');
      continue;
    }

    const hasMdImage = /!\[[^\]]*\]\([^)]*\)/.test(t);
    const hasHtmlImage = /<img\b/i.test(t);
    if ((hasMdImage || hasHtmlImage) && t.length > 0) {

      const textWithoutImages = t
        .replace(/!\[[^\]]*\]\([^)]*\)/g, '')
        .replace(/<img\b[^>]*>/gi, '')
        .replace(/[*_~`#>\s|]/g, '')
        .trim();
      if (textWithoutImages.length > 0 && (hasMdImage || hasHtmlImage)) {

        const parts = t.split(/(!\[[^\]]*\]\([^)]*\)|<img\b[^>]*>)/gi).map((s) => s.trim()).filter(Boolean);
        flushBlank();
        for (const p of parts) {
          out.push(p);
          out.push('');
        }
        continue;
      }

      if (!textWithoutImages.length) {
        flushBlank();
        out.push(line);
        out.push('');
        continue;
      }
    }

    if (/^#{1,6}\s/.test(t)) {
      flushBlank();
      out.push(line);
      out.push('');
      continue;
    }

    out.push(line);
  }

  return out.join('\n').replace(/\n{3,}/g, '\n\n').trim() + '\n';
}

const PANEL_LABEL_RE = /^(?:[（(]\s*[a-hA-H]\s*[)）]|[A-H])$/;
const PANEL_CAPTION_RE = /^(?:[（(]\s*[a-hA-H]\s*[)）]|[a-hA-H][)）:：])[\s:：.]*\S/;

const RUNNING_HEAD_RE = /^#{1,6}\s*(?:[A-Z][A-Za-z'’.\-]*\s+){1,4}et\s*al\.?\s*[:：]/;

function figureGroupColumns(count, markup = '') {
  const n = Math.max(1, Math.floor(Number(count) || 1));
  const explicit = Number(String(markup).match(/\bdata-pptor-columns="([1-6])"/)?.[1]);
  if (explicit) return Math.min(n, explicit);
  if (n <= 3) return n;
  if (n <= 4) return 2;
  return 3;
}

function dedupeDuplicateCaptions(blocks) {
  const norm = (s) => String(s).replace(/[*_\s]+/g, '');
  for (let i = 0; i < blocks.length; i++) {
    if (!blocks[i] || !isCaptionText(blocks[i])) continue;
    const key = norm(blocks[i]);
    for (let j = i + 1; j < Math.min(blocks.length, i + 5); j++) {
      if (!blocks[j]) continue;
      if (isHeadingBlock(blocks[j])) continue;
      if (isCaptionText(blocks[j]) && norm(blocks[j]) === key) blocks[i] = '';
      break;
    }
  }
  return blocks.filter(Boolean);
}

function bondFiguresAndCaptions(markdown) {
  if (!markdown) return '';
  const formulaImageAlt = /(?:公式|方程(?:式)?|表达式|\b(?:equation|formula|math)\b)/i;
  const hasFormulaImageRole = (block) => {
    const source = String(block || '');
    const alts = [];
    for (const match of source.matchAll(/!\[([^\]]*)\]\([^)]*\)/g)) alts.push(match[1]);
    for (const match of source.matchAll(/<img\b([^>]*)>/gi)) {
      const alt = match[1].match(/\balt\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>]+))/i);
      if (alt) alts.push(alt[1] ?? alt[2] ?? alt[3] ?? '');
    }
    return alts.some(alt => formulaImageAlt.test(alt));
  };
  const isFormulaImageBlock = (block) => isImageBlock(block) && hasFormulaImageRole(block);
  const isFigureImageBlock = (block) => isImageBlock(block) && !hasFormulaImageRole(block);
  const rawBlocks = String(markdown).split(/\n\s*\n+/).flatMap(block => {
    const lines = block.split('\n');
    const caption = PANEL_CAPTION_RE.test(block.trim()) ? lines.findIndex(line => isFigureCaption(line)) : -1;
    return caption > 0 ? [lines.slice(0, caption).join('\n'), lines.slice(caption).join('\n')] : [block];
  });
  const blocks = dedupeDuplicateCaptions(rawBlocks.map((b) => b.trim()).filter(b => b && !RUNNING_HEAD_RE.test(b)));
  const result = [];
  let i = 0;

  const collectImageGroup = (start) => {
    const images = [blocks[start]];
    const captions = [];
    let end = start;
    while (end + 1 < blocks.length) {
      if (isFigureImageBlock(blocks[end + 1])) {
        images.push(blocks[++end]);
      } else if (PANEL_CAPTION_RE.test(blocks[end + 1])) {
        captions.push(blocks[++end]);
      } else if (PANEL_LABEL_RE.test(blocks[end + 1]) && isFigureImageBlock(blocks[end + 2])) {
        end += 2;
        images.push(blocks[end]);
      } else {
        break;
      }
    }
    return { end, text: images.join('\n'), captions };
  };

  while (i < blocks.length) {
    const b = blocks[i];

    if (RUNNING_HEAD_RE.test(b)) {
      i++;
      continue;
    }

    if (PANEL_LABEL_RE.test(b)) {
      const prev = result.length ? result[result.length - 1] : '';
      const next = blocks[i + 1] || '';
      if (isFigureImageBlock(prev) || isFigureImageBlock(next)) {
        i++;
        continue;
      }
    }

    if (isFormulaImageBlock(b)) {

      result.push(b);
      i++;
      continue;
    }

    if (isFigureImageBlock(b)) {

      const { end: imageEnd, text: imageGroup, captions: panelCaptions } = collectImageGroup(i);
      if (isFigureCaption(blocks[imageEnd + 1])) {
        result.push(imageGroup, boldCaptionText([blocks[imageEnd + 1], ...panelCaptions].join(' ')));
        i = imageEnd + 2;
        continue;
      }

      result.push(b);
      i++;
      continue;
    }

    if (isFigureCaption(b)) {
      const previousImageAndTable = result.length >= 2 &&
        isFigureImageBlock(result[result.length - 2]) && isTableBlock(result[result.length - 1]);
      if (previousImageAndTable) {

        result.push(boldCaptionText(b));
        i++;
        continue;
      }

      if (isFigureImageBlock(blocks[i + 1])) {
        const group = collectImageGroup(i + 1);
        result.push(group.text, boldCaptionText([b, ...group.captions].join(' ')));
        i = group.end + 1;
        continue;
      }

      result.push(boldCaptionText(b));
      i++;
      continue;
    }

    if (isTableCaption(b)) {
      result.push(boldCaptionText(b));
      i++;
      continue;
    }

    result.push(b);
    i++;
  }

  return result.join('\n\n');
}

function normalizeMarkdownTables(markdown) {
  if (!markdown) return '';
  const lines = String(markdown).split(/\r?\n/);
  const result = [];
  let inTable = false;
  let inHtmlTable = false;
  let inFence = false;
  let fenceMarker = '';


  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    const t = line.trim();

    if (!inFence && /^(```|~~~)/.test(t)) {
      inFence = true;
      fenceMarker = openingFence(t);
      result.push(line);
      continue;
    }
    if (inFence) {
      if (closesFence(t, fenceMarker)) inFence = false;
      result.push(line);
      continue;
    }

    if (!inHtmlTable && /<table\b/i.test(t)) {
      if (result.length > 0 && result[result.length - 1].trim() !== '') {
        result.push('');
      }
      inHtmlTable = !/<\/table\s*>/i.test(t);
      result.push(t);
      if (!inHtmlTable) {
        const next = i + 1 < lines.length ? lines[i + 1].trim() : '';
        if (next) result.push('');
      }
      continue;
    }
    if (inHtmlTable) {
      result.push(t);
      if (/<\/table\s*>/i.test(t)) {
        inHtmlTable = false;
        const next = i + 1 < lines.length ? lines[i + 1].trim() : '';
        if (next) result.push('');
      }
      continue;
    }

    const nextLine = i + 1 < lines.length ? lines[i + 1] : '';
    const isStart = !inTable && isTableStart(line, nextLine);
    if (isStart) {
      if (result.length > 0 && result[result.length - 1].trim() !== '') {
        result.push('');
      }
      inTable = true;
    }

    if (inTable) {
      result.push(t);
      const nextT = nextLine.trim();
      if (!nextT || !isTableRow(nextLine)) {
        inTable = false;
        if (nextT) result.push('');
      }
      continue;
    }

    result.push(line);
  }

  return result.join('\n');
}

function renderMarkdown(markdown, options = {}) {
  const lines = String(markdown).split(/\r?\n/);
  const out = [];
  let i = 0;

  let inRefs = false;

  while (i < lines.length) {
    const raw = lines[i];
    const t = raw.trim();

    if (!t) {
      i++;
      continue;
    }

if (/^<table\b/i.test(t)) {
      const table = [raw];
      i++;
      if (!/<\/table\s*>/i.test(raw)) {
        while (i < lines.length && !/<\/table\s*>/i.test(lines[i])) table.push(lines[i++]);
        if (i < lines.length) table.push(lines[i++]);
      }
      out.push(`<div class="table-container">${renderTableHtml(table.join('\n'), options)}</div>`);
      continue;
    }

if (/^(```|~~~)/.test(t)) {
      const marker = openingFence(t);
      const lang = t.slice(marker.length).trim();
      const code = [];
      i++;
      while (i < lines.length && !closesFence(lines[i].trim(), marker)) {
        code.push(lines[i]);
        i++;
      }
      i++;
      out.push(`<pre><code class="lang-${escapeHtml(lang)}">${escapeHtml(code.join('\n'))}</code></pre>`);
      continue;
    }

if (t.startsWith('$$')) {
      const closed = t.match(/^\$\$([\s\S]*?)\$\$(.*)$/);
      if (closed) {
        if (closed[1].trim()) out.push(renderDisplayMath(closed[1], options));
        if (closed[2].trim()) lines[i] = closed[2].trim();
        else i++;
        continue;
      }
      if (t.length > 4 && t.endsWith('$$')) {
        out.push(renderDisplayMath(t.slice(2, -2), options));
        i++;
        continue;
      }
      const tex = [t];
      i++;
      while (i < lines.length && !lines[i].trim().endsWith('$$')) {
        tex.push(lines[i]);
        i++;
      }
      if (i < lines.length) {
        tex.push(lines[i]);
        i++;
      }
      const formula = tex.join('\n').replace(/^\$\$/, '').replace(/\$\$$/, '');
      out.push(renderDisplayMath(formula, options));
      continue;
    }

const heading = t.match(/^(#{1,6})\s+(.*)$/);
    if (heading) {
      const level = heading[1].length;
      const inner = heading[2];

      if (isReferencesHeading(inner)) {
        inRefs = true;
      } else if (endsReferences(t)) {
        inRefs = false;
      }
      if (isCaptionText(inner)) {

        const strictCaption = /^\s*(?:图|表|表格|Figure|Fig\.|Table|Tab\.)\s*[\d一二三四五六七八九十IVXLCDMivxlcdm]+/i.test(inner.trim());
        if (strictCaption) {
          const capLevel = Math.min(4, Math.max(3, level));
          out.push(`<h${capLevel} class="caption">${renderInline(inner, options)}</h${capLevel}>`);
        } else {
          out.push(`<h${level}>${renderInline(inner, options)}</h${level}>`);
        }
      } else {
        out.push(`<h${level}>${renderInline(inner, options)}</h${level}>`);
      }
      i++;
      continue;
    }

if (/^(-{3,}|\*{3,}|_{3,})$/.test(t)) {
      out.push('<hr>');
      i++;
      continue;
    }

    if (isTableStart(t, lines[i + 1])) {
      const head = splitMarkdownTableRow(lines[i]);
      i += 2;
      const rows = [];
      while (i < lines.length && isTableRow(lines[i])) {
        rows.push(splitMarkdownTableRow(lines[i]));
        i++;
      }
      const thead = `<thead><tr>${head.map((c) => `<th>${renderInline(c, { ...options, tableCellMath: true })}</th>`).join('')}</tr></thead>`;
      const tbody = `<tbody>${rows
        .map((r) => `<tr>${r.map((c) => `<td>${renderInline(c, { ...options, tableCellMath: true })}</td>`).join('')}</tr>`)
        .join('')}</tbody>`;
      const sizingRows = [head, ...rows];
      const tableClasses = [];
      if (head.length === 2) tableClasses.push('table-two-column');
      if (head.length > 8) tableClasses.push('table-compact');
      if (tableNeedsLandscape(sizingRows)) tableClasses.push('table-wide');
      if (head.length >= 14) tableClasses.push('table-ultra-compact');
      const classAttribute = tableClasses.length ? ` class="${tableClasses.join(' ')}"` : '';
      out.push(`<div class="table-container"><table${classAttribute}>${thead}${tbody}</table></div>`);
      continue;
    }

if (t.startsWith('>')) {
      const buf = [];
      while (i < lines.length && lines[i].trim().startsWith('>')) {
        buf.push(lines[i].trim().replace(/^>\s?/, ''));
        i++;
      }
      out.push(`<blockquote>${renderMarkdown(buf.join('\n'), options)}</blockquote>`);
      continue;
    }

if (/^([-*+]|\d+\.)\s+/.test(t)) {
      const ordered = /^\d+\.\s+/.test(t);
      const items = [];
      while (i < lines.length && /^([-*+]|\d+\.)\s+/.test(lines[i].trim())) {
        items.push(lines[i].trim().replace(/^([-*+]|\d+\.)\s+/, ''));
        i++;
      }
      const tag = ordered ? 'ol' : 'ul';
      out.push(`<${tag}>${items.map((x) => `<li>${renderInline(x, options)}</li>`).join('')}</${tag}>`);
      continue;
    }

const para = [];
    while (i < lines.length && !isBlockStarter(lines[i].trim(), lines[i + 1])) {
      para.push(lines[i]);
      i++;
    }
    if (para.length) {
      const rawPara = para.join('\n');
      const paraTrimmed = rawPara.trim();

      if (isReferencesHeading(paraTrimmed)) {
        inRefs = true;
      } else if (endsReferences(para[0])) {
        inRefs = false;
      }

      if (/\$\$[\s\S]+?\$\$/.test(rawPara) && rawPara.replace(/\$\$[\s\S]+?\$\$/g, '').trim().length > 0) {
        const parts = rawPara.split(/(\$\$[\s\S]+?\$\$)/g).map((s) => s.trim()).filter(Boolean);
        for (const part of parts) {
          if (/^\$\$[\s\S]+\$\$$/.test(part)) {
            out.push(renderDisplayMath(part.slice(2, -2), options));
          } else if (part) {
            const rendered = renderInline(part, options);
            const cls = inRefs ? ' class="ref-item"' : '';
            out.push(`<p${cls}>${rendered}</p>`);
          }
        }
      } else {
        const rendered = renderInline(rawPara, options);
        if (isCaptionText(rawPara)) {
          out.push(`<p class="caption">${rendered}</p>`);
        } else if (isImageBlock(rawPara)) {

          const imgCount = (rawPara.match(/!\[[^\]]*\]\([^)]*\)/g) || []).length +
            (rawPara.match(/<img\b/gi) || []).length;
          if (imgCount >= 2) {
            const specialFive = imgCount === 5 && !/data-pptor-columns=/.test(rawPara);
            const cols = specialFive ? 6 : figureGroupColumns(imgCount, rawPara);
            const groupClass = specialFive ? ' figure-five' : '';
            const rows = Math.ceil(imgCount / (specialFive ? 3 : cols));
            out.push(`<p class="img-container figure-row${groupClass}" style="--figure-rows:${rows};grid-template-columns:repeat(${cols},minmax(0,1fr))">${rendered}</p>`);
          } else {
            out.push(`<p class="img-container">${rendered}</p>`);
          }
        } else if (inRefs) {
          out.push(`<p class="ref-item">${rendered}</p>`);
        } else {
          out.push(`<p>${rendered}</p>`);
        }
      }
    } else {
      i++;
    }
  }

  for (let n = 0; n < out.length; n++) {
    if (/^<div class="table-container">/.test(out[n]) && /class="[^"]*table-wide/.test(out[n])) {
      let caption = '';
      const adjacentCaption = normalizeWidePageTableCaption(out[n - 1] || '');
      if (adjacentCaption) {
        caption = adjacentCaption;
        out.splice(n - 1, 1);
        n--;
      }
      out[n] = `<div class="wide-table-page">${caption}${out[n]}</div>`;
    }
    if (/^<p class="img-container\b/.test(out[n]) && /^<(?:p|h[3-4]) class="caption"/.test(out[n + 1] || '')) {
      const translated = (out[n + 2] || '').match(/^<blockquote><p><strong>\[译\]<\/strong>\s*([\s\S]*?)<\/p><\/blockquote>$/);
      const hasTranslatedCaption = translated && !/<\/?(?:p|table|img|blockquote)\b/i.test(translated[1])
        && isCaptionText(decodeHtmlEntities(translated[1].replace(/<[^>]*>/g, '')));
      out[n] = '<figure class="figure">' + out[n] + out[n + 1] + (hasTranslatedCaption ? out[n + 2] : '') + '</figure>';
      out.splice(n + 1, hasTranslatedCaption ? 2 : 1);
    }
  }

  return out.join('\n');
}

function buildHtmlDocument({ title, bodyHtml, renderMath = true }) {
  const hasRenderedMath = renderMath && /class=["'][^"']*katex/.test(String(bodyHtml || ''));
  const hasTableBlocks = /class=["'][^"']*table-container/.test(String(bodyHtml || ''));
  const hasBlockMath = hasRenderedMath && /class=["'][^"']*math-block/.test(String(bodyHtml || ''));
  const hasTaggedMath = hasRenderedMath && /class=["'][^"']*math-block-tagged/.test(String(bodyHtml || ''));
  const hasPrintLayoutScript = hasBlockMath || hasTableBlocks;
  const scriptNonce = hasPrintLayoutScript ? randomBytes(16).toString('base64') : '';
  if (hasRenderedMath) {
    loadKatex();
    if (!katexCss && katexError) throw new Error(`KaTeX 资源不可用：${katexError.message}`);
  }
  return `<!DOCTYPE html>
<html lang="zh-CN">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; img-src data:; style-src 'unsafe-inline'; font-src data:; ${hasPrintLayoutScript ? `script-src 'nonce-${scriptNonce}';` : ''}base-uri 'none';">
<title>${escapeHtml(title)}</title>
<style>${DOC_CSS}${hasRenderedMath ? katexCss : ''}</style>
</head>
<body>
<article class="paper">
      ${bodyHtml}
</article>
${hasPrintLayoutScript ? `<script nonce="${scriptNonce}">${hasTableBlocks ? TABLE_LAYOUT_SCRIPT : ''}${hasBlockMath ? MATH_LAYOUT_SCRIPT : ''}${hasTaggedMath ? MATH_TAG_FIT_SCRIPT : ''}</script>` : ''}
</body>
</html>`;
}

function getKatexCss() {
  loadKatex();
  return katexCss || '';
}

module.exports = {
  renderMath,
  renderMarkdown,
  buildHtmlDocument,
  escapeHtml,
  isCaptionText,
  isFigureCaption,
  isTableCaption,
  normalizeMarkdownTables,
  normalizeTableCaptionOrder,
  bondFiguresAndCaptions,
  isolateBlockElements,
  applyCjkSpacing,
  isSafeHref,
  isSafeImgSrc,
  htmlTableToMarkdown,
  convertHtmlTablesToMarkdown,
  renderTableHtml,
  splitInlineListItems,
  decodeHtmlEntities,
  figureGroupColumns,
  isNumericTableCell,
  splitMarkdownTableRow,
  splitLongTextMath,
  inferHtmlTableHeaderRows,
  tableNeedsLandscape,
  getKatexCss
};
