'use strict';

const path = require('node:path');
const fs = require('node:fs');
const { writeFileAtomic: writeAtomic } = require('./fsx');
const { CancelledError } = require('./errors');

const { reassemble, buildBilingual } = require('./chunker');
const { renderMarkdown, buildHtmlDocument, normalizeMarkdownTables, bondFiguresAndCaptions, isolateBlockElements, applyCjkSpacing, convertHtmlTablesToMarkdown } = require('./markdown');
const { inlineMarkdownImages } = require('./assets');

async function exportFromMarkdown({
  outDir,
  baseName,
  embeddedMarkdown,
  formats: rawFormats = ['pdf'],
  renderMath = true,
  pendingPdf = {},
  signal
}) {
  if (signal?.cancelled) throw new CancelledError();
  await fs.promises.mkdir(outDir, { recursive: true });

  const withMissing = String(embeddedMarkdown || '');
  const missingImages = (embeddedMarkdown && embeddedMarkdown.missing) || [];
  if (missingImages.length) {
    console.warn(`[exporter] 缺图 ${missingImages.length} 张，已用占位图代替：${missingImages.slice(0, 5).join('；')}${missingImages.length > 5 ? '…' : ''}`);
  }
  const isolated = isolateBlockElements(withMissing);
  const normalizedMarkdown = applyCjkSpacing(bondFiguresAndCaptions(normalizeMarkdownTables(isolated)));

  const supportedFormats = new Set(['md', 'html', 'pdf', 'docx']);
  const formatsIterable = Array.isArray(rawFormats)
    ? rawFormats
    : rawFormats instanceof Set
      ? [...rawFormats]
      : [rawFormats];

  const formats = new Set(
    formatsIterable
      .map((f) => {
        const value = String(f || '').toLowerCase().trim();
        return value === 'markdown' ? 'md' : value === 'word' ? 'docx' : value;
      })
      .filter((value) => supportedFormats.has(value))
  );
  if (!formats.size) formats.add('pdf');

  const files = [];

if (formats.has('md')) {
    const filePath = path.join(outDir, `${baseName}.md`);
    const mdHint =
      `<!-- PPtor 译文 · ${baseName} -->\n` +
      `<!-- 图片为 data URI 内嵌：单文件体积较大属正常；若阅读器不显示图片请用同目录 HTML/PDF 查看。 -->\n` +
      (missingImages.length ? `<!-- 注意：缺图 ${missingImages.length} 张已用占位图代替。 -->\n` : '') +
      `\n`;
    const mdContent = convertHtmlTablesToMarkdown(normalizedMarkdown);
    await writeAtomic(filePath, mdHint + mdContent, 'utf8');
    files.push({ label: 'Markdown 译文', path: filePath, format: 'md' });
  }

let htmlText = null;
  if (formats.has('html') || formats.has('pdf')) {
    htmlText = buildHtmlDocument({
      title: baseName,
      bodyHtml: renderMarkdown(normalizedMarkdown, { renderMath: renderMath !== false }),
      renderMath: renderMath !== false
    });
  }

  if (formats.has('html')) {
    const filePath = path.join(outDir, `${baseName}.html`);
    await writeAtomic(filePath, htmlText, 'utf8');
    files.push({ label: 'HTML 译文', path: filePath, format: 'html' });
  }

if (formats.has('docx')) {
    let markdownToDocx;
    try {
      ({ markdownToDocx } = require('./docx'));
    } catch (err) {
      throw new Error(`Word 导出需要 docx 依赖：${err.message}`);
    }
    const buffer = await markdownToDocx(normalizedMarkdown, { title: baseName, signal });
    if (signal?.cancelled) throw new CancelledError();
    const filePath = path.join(outDir, `${baseName}.docx`);
    await writeAtomic(filePath, buffer);
    files.push({ label: 'Word 译文', path: filePath, format: 'docx' });
  }

if (formats.has('pdf')) {
    const pdfPath = path.join(outDir, `${baseName}.pdf`);
    pendingPdf.html = htmlText;
    pendingPdf.path = pdfPath;
    pendingPdf.needsMath = renderMath !== false;
    files.push({ label: 'PDF 译文', path: pdfPath, format: 'pdf', pending: true });
  }

  return { files, outDir };
}

async function exportResults({
  outDir,
  baseName,
  segments,
  translations,
  images = [],
  meta = {},
  outputConfig = {},
  pendingPdf = {},
  signal
}) {

  const isBilingual = outputConfig && outputConfig.content === 'bilingual';

const translatedMarkdown = segments && translations ? reassemble(segments, translations) : '';
  const bilingualMarkdown = segments && translations ? buildBilingual(segments, translations) : translatedMarkdown;
  const mainMarkdown = isBilingual ? bilingualMarkdown : translatedMarkdown;
  const displayMarkdown = mainMarkdown;
  const embeddedMarkdown = inlineMarkdownImages(displayMarkdown, images, {
    allowExternalImages: outputConfig.allowExternalImages === true
  });

  const monoEmbeddedMarkdown = isBilingual
    ? inlineMarkdownImages(translatedMarkdown, images, { allowExternalImages: outputConfig.allowExternalImages === true })
    : embeddedMarkdown;
  const bilingualEmbeddedMarkdown = isBilingual
    ? embeddedMarkdown
    : inlineMarkdownImages(bilingualMarkdown, images, { allowExternalImages: outputConfig.allowExternalImages === true });

  const { files } = await exportFromMarkdown({
    outDir,
    baseName,
    embeddedMarkdown,
    formats: outputConfig.formats,
    renderMath: outputConfig.renderMath !== false,
    signal,
    pendingPdf
  });

  return { files, outDir, translatedMarkdown, embeddedMarkdown, monoEmbeddedMarkdown, bilingualEmbeddedMarkdown };
}

module.exports = { exportResults, exportFromMarkdown };
