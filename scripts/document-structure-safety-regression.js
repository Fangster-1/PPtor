'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const path = require('node:path');
const os = require('node:os');
const JSZip = require('jszip');
const { splitMarkdown, reassemble } = require('../src/main/core/chunker');
const { recoverFigureLayout } = require('../src/main/core/figure-layout');
const { assessParseCoverage, parse } = require('../src/main/core/parser');

function text(value, bbox, type = 'text') {
  return { type, bbox, lines: [{ bbox, spans: [{ type: 'text', content: value, bbox }] }] };
}

function panel(name, bbox, label) {
  const [x0, y0] = bbox;
  return {
    type: 'chart',
    bbox,
    blocks: [
      text(label, [x0, y0 - 12, x0 + 15, y0], 'chart_caption'),
      { type: 'chart_body', bbox, lines: [{ bbox, spans: [{ type: 'chart', image_path: name, bbox }] }] }
    ]
  };
}

function layoutEntry(pages) {
  return { name: 'layout.json', data: Buffer.from(JSON.stringify({ pdf_info: pages })) };
}

async function recover(markdown, images, pages, renderPdfRegion) {
  return recoverFigureLayout(
    { markdown, images: images.map(name => ({ name: `images/${name}`, refs: [`images/${name}`], data: Buffer.from('image') })) },
    [layoutEntry(pages)],
    { renderSvg: async () => ({ data: Buffer.from('png'), mime: 'image/png' }), renderPdfRegion }
  );
}

async function testBodySegmentation() {
  const examples = [
    'We collected sensor data at 10 Hz and validated the instrument calibration independently. The engineering team can be contacted at lab@example.org for the raw experimental records.',
    'This method improves the state of the art on image classification. We evaluate the model on 10 independent datasets and analyze its accuracy.',
    'The University Hospital recruited 240 adults for the randomized trial. The protocol assessed the treatment effect on the primary outcome.'
  ];
  for (const body of examples) {
    const segments = splitMarkdown(`# A scientific study\n\n${body}`, { preserveParagraphs: true });
    const bodySegment = segments.find(segment => segment.content === body);
    assert.ok(bodySegment, `body paragraph retained as a segment: ${body.slice(0, 35)}`);
    assert.equal(bodySegment.translatable, true, `body paragraph remains translatable: ${body.slice(0, 35)}`);
  }

  const titleAndAuthor = splitMarkdown('# A scientific study\n\nJane Doe, Department of Applied Mathematics, University Example', { preserveParagraphs: true });
  assert.equal(titleAndAuthor[1].translatable, false, 'a short affiliation line stays outside translation');
  const contact = splitMarkdown('# A scientific study\n\nCorresponding author: lab@example.org', { preserveParagraphs: true });
  assert.equal(contact[1].translatable, false, 'a labelled standalone contact line stays outside translation');

  const longParagraph = Array.from({ length: 2000 }, (_, index) => `word${index}`).join(' ');
  const chunks = splitMarkdown(longParagraph, { maxTokens: 40, preserveParagraphs: true });
  const retainedWords = chunks.flatMap(segment => segment.content.match(/word\d+/g) || []);
  assert.equal(retainedWords.length, 2000, 'long paragraphs split without losing words');
  assert.equal(reassemble(chunks, new Map()), longParagraph, 'long paragraph chunks reassemble byte for byte');
  assert.ok(Math.max(...chunks.map(segment => segment.tokens)) <= 64, 'long paragraph chunks stay within the hard token budget');

  for (const source of [
    '$$a$$\nThe estimate is robust.\n$$b$$',
    '  $$a$$  The estimate is robust.',
    '$$\nx+y\n  $$  The estimate is robust.',
    '~~~~js\n~~~\n~~~~ trailing text\nliteral\n~~~~~\nThe estimate is robust.'
  ]) {
    const parts = splitMarkdown(source, { preserveParagraphs: true });
    assert.equal(reassemble(parts, new Map()), source);
    assert.deepEqual(parts.filter(p => p.translatable).map(p => p.content.trim()), ['The estimate is robust.']);
  }

  const endMatter = '## References\n\n1. Funding\n\n2. A reference title.\n\n## 8. Author contributions\n\nWe designed the study.';
  const sections = splitMarkdown(endMatter, { preserveParagraphs: true });
  assert.deepEqual(sections.filter(s => s.translatable).map(s => s.content), ['## 8. Author contributions', 'We designed the study.']);
  const { renderMarkdown } = require('../src/main/core/markdown');
  const html = renderMarkdown('## 参考文献\n\nA reference.\n\n## 利益冲突声明\n\n作者声明不存在利益冲突。');
  assert.match(html, /<p class="ref-item">A reference\.<\/p>/);
  assert.match(html, /<p>作者声明不存在利益冲突。<\/p>/);

  const structures = 'Before.\n\n```python\nprint("kept")\n```\n\n$$\nx^2\n$$\n\n| A | B |\n|---|---|\n| 1 | 2 |';
  const structureSegments = splitMarkdown(structures, { maxTokens: 40, preserveParagraphs: true });
  assert.ok(structureSegments.some(segment => segment.content.includes('```python\nprint("kept")\n```')));
  assert.ok(structureSegments.some(segment => segment.content.includes('$$\nx^2\n$$')));
  assert.ok(structureSegments.some(segment => segment.content.includes('| A | B |\n|---|---|\n| 1 | 2 |')));
}

async function testFigureRecovery() {
  const body = 'The model improves results on all test cases.';
  const cropCaption = 'Figure 2. The crop shows the representative model result.';
  const figureLabel = 'outside crop axis label';
  const cropPages = [{ page_idx: 0, page_size: [600, 800], preproc_blocks: [
    { type: 'image', bbox: [0, 0, 600, 800], blocks: [{ type: 'image_body', bbox: [0, 0, 600, 800], lines: [{ bbox: [0, 0, 600, 800], spans: [{ type: 'image', image_path: 'page.png', bbox: [0, 0, 600, 800] }] }] }] },
    text(body, [45, 90, 400, 105]),
    { type: 'chart', bbox: [180, 200, 420, 400], blocks: [{ type: 'chart_body', bbox: [180, 200, 420, 400], lines: [{ bbox: [180, 200, 420, 400], spans: [{ type: 'chart', image_path: 'crop.png', bbox: [180, 200, 420, 400] }] }] }] },
    text('nested crop axis label', [190, 385, 250, 398], 'chart_caption'),
    text(figureLabel, [50, 110, 160, 124], 'chart_caption'),
    text(cropCaption, [40, 420, 560, 445], 'image_caption')
  ] }];
  const cropMarkdown = `![](images/page.png)\n\n${body}\n\n${figureLabel}\n\n![](images/crop.png)\n\nnested crop axis label\n\n${cropCaption}`;
  const cropResult = await recover(cropMarkdown, ['page.png', 'crop.png'], cropPages);
  assert.ok(cropResult.markdown.includes(body), 'deduplicating a contained crop keeps unrelated page text');
  assert.ok(!cropResult.markdown.includes(figureLabel), 'a layout-tagged figure label inside the retained figure image is deduplicated');
  assert.ok(!cropResult.markdown.includes('nested crop axis label'), 'layout-tagged text inside a removed crop is deduplicated');

  const names = ['p1a.png', 'p1b.png', 'p2c.png', 'p2d.png'];
  const pages = [
    { page_idx: 0, page_size: [600, 800], preproc_blocks: [panel(names[0], [70, 250, 270, 400], '(a)'), panel(names[1], [330, 250, 530, 400], '(b)')] },
    { page_idx: 1, page_size: [600, 800], preproc_blocks: [panel(names[2], [70, 80, 270, 230], '(c)'), panel(names[3], [330, 80, 530, 230], '(d)')] }
  ];
  const continuedCaption = 'Figure 4. Panels (a) and (b) appear on the preceding page; panels (c) and (d) continue here.';
  pages[1].preproc_blocks[1].blocks.push(text(continuedCaption, [40, 240, 560, 270], 'chart_caption'));
  const crossPageMarkdown = names.map((name, index) => `![](images/${name})\n\n(${String.fromCharCode(97 + index)})`).join('\n\n') + `\n\n${continuedCaption}`;
  const crossPage = await recover(crossPageMarkdown, names, pages, async () => Buffer.from('rendered'));
  assert.deepEqual(crossPage.repairedGroups, [], 'an incomplete cross-page panel set is never composed');
  assert.ok(names.every(name => crossPage.markdown.includes(name)), 'all source panels stay referenced');
  assert.ok(crossPage.warnings.some(warning => /cross-page figure|panels missing/i.test(warning)));

  for (const caption of ['Fig. 1. Results.', 'Figure S1. Results.', 'Fig. A1. Results.', 'Figure IV. Results.', '图 S1：结果。']) {
    const panelNames = ['left.png', 'right.png'];
    const captionBlock = text(caption, [40, 260, 560, 290], 'chart_caption');
    const figurePages = [{ page_idx: 0, page_size: [600, 800], preproc_blocks: [
      panel(panelNames[0], [70, 100, 270, 250], '(a)'),
      { ...panel(panelNames[1], [330, 100, 530, 250], '(b)'), blocks: [
        ...panel(panelNames[1], [330, 100, 530, 250], '(b)').blocks,
        captionBlock
      ] }
    ] }];
    const figureMarkdown = panelNames.map((name, index) => `![] (images/${name})\n\n(${String.fromCharCode(97 + index)})`.replace('![] (', '![](')).join('\n\n') + `\n\n${caption}`;
    const result = await recover(figureMarkdown, panelNames, figurePages);
    assert.ok(result.repairedGroups.some(group => group.kind === 'two-panel-figure'), `short shared caption is recognized: ${caption}`);
  }

  const bodyReference = 'The discussion references Figure S1 when comparing related work.';
  const referencePages = [{ page_idx: 0, page_size: [600, 800], preproc_blocks: [
    panel('ref-a.png', [70, 100, 270, 250], '(a)'),
    panel('ref-b.png', [330, 100, 530, 250], '(b)'),
    text(bodyReference, [40, 270, 560, 300], 'text')
  ] }];
  const referenceResult = await recover('![](images/ref-a.png)\n\n(a)\n\n![](images/ref-b.png)\n\n(b)\n\n' + bodyReference, ['ref-a.png', 'ref-b.png'], referencePages);
  assert.deepEqual(referenceResult.repairedGroups, [], 'a body reference is not treated as a shared figure caption');
}

function testParseCoverage() {
  const pages = Array.from({ length: 24 }, (_, pageIndex) => ({
    pageIndex,
    nativeText: `Page ${pageIndex + 1}: ${'The study reports methods, observations, and verified results. '.repeat(160)}`
  }));
  const fullNative = pages.map(page => page.nativeText).join(' ');
  const longPartial = `# A long paper\n\n${'The study reports a short partial result paragraph. '.repeat(42)}`;
  assert.ok(assessParseCoverage(longPartial, { pageCount: 24, pages }).extractedCharacters > 1500,
    'the long-document probe exercises output above the former short-text gate');
  assert.equal(assessParseCoverage(longPartial, { pageCount: 24, pages }).status, 'incomplete',
    'a 24-page title-plus-paragraph parse is blocked when it contains only a tiny share of native text');

  const normalMultiPage = `${'The complete methods and results paragraph covers all study sections. '.repeat(1400)}`;
  assert.equal(assessParseCoverage(normalMultiPage, { pageCount: 24, pages }).status, 'ok',
    'a normal multi-page parse with comparable text coverage is accepted');

  const shortPages = [
    { pageIndex: 0, nativeText: 'A short report describes the observations and results. '.repeat(8) },
    { pageIndex: 1, nativeText: 'The conclusion summarizes the measured effect. '.repeat(8) }
  ];
  assert.equal(assessParseCoverage('A short report describes the observations and results. '.repeat(8), {
    pageCount: 2,
    pages: shortPages
  }).status, 'ok', 'a short complete paper is not mistaken for a truncated long paper');

  const lowButUncertain = assessParseCoverage(`${'Readable content from the recognized pages. '.repeat(120)}`, {
    pageCount: 24,
    pages
  }, { pageCount: 24, bodyCharacters: 120000, textPages: 24, visualPages: 24, parsedImageCount: 24 });
  assert.equal(lowButUncertain.status, 'low-coverage', 'visual-heavy native text produces a warning band instead of a hard reject');
  assert.ok(lowButUncertain.warning);

  const scanCoverage = assessParseCoverage('# A scanned study', {
    pageCount: 24,
    pages: Array.from({ length: 24 }, () => ({ nativeText: '' }))
  });
  assert.equal(scanCoverage.status, 'unknown', 'a scan with no native text remains unknown rather than rejected');
  assert.ok(scanCoverage.warning, 'an unknown short parse produces a warning');
  assert.ok(fullNative.length > 100000, 'the synthetic source contains a substantial multi-page text layer');
}

async function testParserCoverageGate() {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'pptor-parser-coverage-'));
  const input = path.join(directory, 'source.pdf');
  await fs.writeFile(input, Buffer.from('%PDF-1.4 synthetic coverage fixture'));

  const pdfRegion = require('../src/main/core/pdf-region');
  const originalCreateRenderer = pdfRegion.createPdfRegionRenderer;
  const originalFetch = global.fetch;
  const originalSetTimeout = global.setTimeout;
  const nativePages = Array.from({ length: 24 }, (_, pageIndex) => ({
    pageIndex,
    nativeText: `Page ${pageIndex + 1}: ${'The source contains methods, measurements, and results. '.repeat(160)}`
  }));
  const layoutPages = nativePages.map((page, pageIndex) => ({
    page_idx: pageIndex,
    page_size: [600, 800],
    preproc_blocks: [{
      type: 'text',
      bbox: [40, 40, 560, 760],
      lines: [{ bbox: [40, 40, 560, 760], spans: [{ type: 'text', content: page.nativeText, bbox: [40, 40, 560, 760] }] }]
    }]
  }));
  const pdfInfo = { pageCount: 24, pages: nativePages };
  const flags = [];
  let currentArchive = null;
  let inspectCalls = 0;

  async function makeArchive(markdown, includeLayout) {
    const zip = new JSZip();
    zip.file('full.md', markdown);
    if (includeLayout) zip.file('layout.json', JSON.stringify({ pdf_info: layoutPages }));
    return zip.generateAsync({ type: 'nodebuffer' });
  }

  async function runCase(archive, metadata) {
    currentArchive = archive;
    pdfInfo.pageCount = metadata.pageCount;
    pdfInfo.pages = metadata.pages;
    pdfRegion.createPdfRegionRenderer = () => ({
      inspect: async () => { inspectCalls += 1; return pdfInfo; },
      dispose: async () => {},
      render: async () => Buffer.from('synthetic-render')
    });
    const callsBefore = flags.length;
    const result = await parse({
      pdfPath: input,
      workDir: path.join(directory, `work-${inspectCalls}`),
      parserConfig: { mode: 'cloud', mineruToken: 'fixture-only' },
      onProgress: () => {}
    });
    return { result, requestFlags: flags.slice(callsBefore) };
  }

  try {
    const largePartial = `# Twenty-four page study\n\n${'The paper reports this partial abstract and conclusion text. '.repeat(40)}`;
    assert.ok(largePartial.length > 1500);
    const partialArchive = await makeArchive(largePartial, true);
    global.setTimeout = (callback, delay, ...args) => originalSetTimeout(callback,
      delay === 2500 || delay === 4000 ? 0 : delay, ...args);
    global.fetch = async (url, options = {}) => {
      if (String(url).includes('file-urls')) {
        const request = JSON.parse(options.body);
        flags.push(!!request.files?.[0]?.is_ocr);
        return new Response(JSON.stringify({ code: 0, data: { batch_id: String(flags.length), file_urls: ['https://fixture.test/upload'] } }));
      }
      if (options.method === 'PUT') return new Response('');
      if (String(url).includes('extract-results')) return new Response(JSON.stringify({ code: 0, data: { extract_result: [{ state: 'done', full_zip_url: 'https://fixture.test/result' }] } }));
      return new Response(currentArchive);
    };
    const partialError = await runCase(partialArchive, { pageCount: 24, pages: nativePages })
      .then(() => null, error => error);
    assert.ok(partialError instanceof Error, 'a title+paragraph response above 1500 characters is rejected after OCR confirms the same low coverage');
    assert.match(partialError.message, /OCR 重试后解析结构仍异常/);
    assert.deepEqual(flags, [false, true], 'the low-ratio case requests OCR exactly once before failing closed');

    flags.length = 0;
    const mediumCoverage = `${'A partial extraction preserves some methods and result sentences. '.repeat(300)}`;
    const mediumArchive = await makeArchive(mediumCoverage, false);
    const mediumResult = await runCase(mediumArchive, { pageCount: 24, pages: nativePages });
    assert.equal(mediumResult.result.meta.parseCoverage.status, 'low-coverage', 'moderate text coverage is a visible warning state, not a hard rejection');
    assert.ok(mediumResult.result.meta.qualityWarnings.some(warning => /覆盖可读正文基准/.test(warning)));
    assert.deepEqual(mediumResult.requestFlags, [false], 'the uncertain low-coverage band does not auto-reject or force OCR');

    flags.length = 0;
    const scanText = `OCR text retained from this scanned document. `.repeat(50);
    const scanArchive = await makeArchive(scanText, false);
    const scanResult = await runCase(scanArchive, {
      pageCount: 24,
      pages: Array.from({ length: 24 }, (_, pageIndex) => ({ pageIndex, nativeText: '' }))
    });
    assert.equal(scanResult.result.markdown, scanText, 'a scan with a missing native text layer is not blocked');
    assert.equal(scanResult.result.meta.parseCoverage.status, 'unknown');
    assert.ok(scanResult.result.meta.qualityWarnings.some(warning => /原生文本或版面角色文本不足/.test(warning)),
      'scan uncertainty is visible as a quality warning');
    assert.deepEqual(scanResult.requestFlags, [false], 'unknown scan coverage does not trigger OCR solely because its native layer is empty');
    assert.equal(inspectCalls, 3, 'metadata is inspected once per input parse and reused for OCR verification');
  } finally {
    pdfRegion.createPdfRegionRenderer = originalCreateRenderer;
    global.fetch = originalFetch;
    global.setTimeout = originalSetTimeout;
    await fs.rm(directory, { recursive: true, force: true });
  }
}

(async () => {
  await testBodySegmentation();
  await testFigureRecovery();
  testParseCoverage();
  await testParserCoverageGate();
  console.log('PASS document structure safety: body segments, bounded chunks, captions, page boundaries, and parse coverage');
})().catch(error => {
  console.error(error.stack || error);
  process.exitCode = 1;
});
