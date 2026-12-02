'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const { recoverFigureLayout } = require('../src/main/core/figure-layout');

function textBlock(text, bbox, type = 'text') {
  return {
    type,
    bbox,
    lines: [{ bbox, spans: [{ type: 'text', content: text, bbox }] }]
  };
}

function imageBlock(imagePath, bbox, type = 'image', children = []) {
  const body = {
    type: `${type}_body`,
    bbox,
    lines: [{ bbox, spans: [{ type, image_path: imagePath, bbox }] }]
  };
  return { type, bbox, blocks: [...children, body] };
}

function captionBlock(text, bbox, type = 'image_caption') {
  return textBlock(text, bbox, type);
}

function chartPanel(imagePath, bbox, label, labelBox) {
  return imageBlock(imagePath, bbox, 'chart', [
    textBlock(label, labelBox, 'chart_caption')
  ]);
}

function layoutEntry(blocks, pageSize = [600, 800], pageIndex = 0) {
  const page = { page_idx: pageIndex, page_size: pageSize, preproc_blocks: blocks, para_blocks: blocks };
  return { name: 'layout.json', data: Buffer.from(JSON.stringify({ pdf_info: [page] })) };
}

function layoutPagesEntry(pages) {
  return { name: 'layout.json', data: Buffer.from(JSON.stringify({ pdf_info: pages })) };
}

function asset(imagePath, bytes = `image:${imagePath}`) {
  const name = `images/${imagePath}`;
  return { name, refs: [name], data: Buffer.from(bytes), mime: 'image/png' };
}

function imageRef(imagePath, alt = '') {
  return `![${alt}](images/${imagePath})`;
}

function svgFromDataUri(uri) {
  assert.match(uri, /^data:image\/svg\+xml;base64,/);
  return Buffer.from(uri.slice(uri.indexOf(',') + 1), 'base64').toString('utf8');
}

function fakeRenderer(svgLog = []) {
  return async uri => {
    svgLog.push(svgFromDataUri(uri));
    return { data: Buffer.from('test-png-bytes'), mime: 'image/png' };
  };
}

function imageRecordsOnPage(layout, pageIdx) {
  const page = layout.pdf_info.find(item => item.page_idx === pageIdx);
  const records = [];
  const visit = node => {
    for (const line of node.lines || []) {
      for (const span of line.spans || []) {
        if (span.image_path && node.bbox) records.push({ path: span.image_path, bbox: node.bbox, type: node.type });
      }
    }
    for (const child of node.blocks || []) visit(child);
  };
  for (const block of page?.preproc_blocks || []) visit(block);
  return records;
}

async function testNestedCropDeduplication() {
  const full = 'full-page.png';
  const crop = 'nested-crop.png';
  const caption = 'Fig. 1. Full diagram with every panel and axis retained.';
  const markdown = [
    'Before nested figure body.',
    imageRef(full, 'full page'),
    'OUTSIDE_CROP_AXIS_LABEL',
    'NESTED_AXIS_DUPLICATE',
    imageRef(crop, 'cropped chart'),
    caption,
    'After nested figure body.'
  ].join('\n\n');
  const blocks = [
    imageBlock(full, [80, 80, 520, 380], 'image'),
    imageBlock(crop, [350, 90, 500, 240], 'chart'),
    textBlock('OUTSIDE_CROP_AXIS_LABEL', [220, 350, 280, 365], 'chart_caption'),
    textBlock('NESTED_AXIS_DUPLICATE', [370, 110, 420, 124], 'chart_caption'),
    captionBlock(caption, [30, 400, 570, 430])
  ];
  const result = await recoverFigureLayout(
    { markdown, images: [asset(full), asset(crop)] },
    [layoutEntry(blocks)],
    { renderSvg: fakeRenderer() }
  );

  assert.equal(result.markdown.includes(`images/${full}`), true);
  assert.equal(result.markdown.includes(`images/${crop}`), false);
  assert.equal(result.markdown.includes('OUTSIDE_CROP_AXIS_LABEL'), false);
  assert.equal(result.markdown.includes('NESTED_AXIS_DUPLICATE'), false);
  assert.ok(result.markdown.includes(caption), 'the outside caption must remain');
  assert.ok(result.markdown.includes('Before nested figure body.'));
  assert.ok(result.markdown.includes('After nested figure body.'));
  assert.equal(result.repairedGroups.filter(group => group.kind === 'contained-crop-deduplicated').length, 1);
}

async function testNestedCropPreservesBodyMath() {
  const variable = String.raw`\mathbf { z } _ { 6 }`;
  const body = `The contribution of $${variable}$ remains positive. Its value is 20%.`;
  for (const standalone of [false, true]) {
    const markdown = [imageRef('full.png'), ...(standalone ? [`$${variable}$`] : []), imageRef('crop.png'), 'Fig. 1. Results.', body].join('\n\n');
    const result = await recoverFigureLayout({ markdown, images: ['full.png', 'crop.png'].map(name => asset(name)) }, [layoutEntry([
      imageBlock('full.png', [80, 80, 520, 380]),
      imageBlock('crop.png', [350, 90, 500, 240], 'chart'),
      textBlock(variable, [370, 110, 420, 124], 'chart_caption'),
      captionBlock('Fig. 1. Results.', [30, 400, 570, 430])
    ])], { renderSvg: fakeRenderer() });
    assert.ok(result.markdown.includes(body), 'a figure label must not delete a matching inline body variable');
    assert.equal((result.markdown.match(/\$/g) || []).length, 2, 'standalone diagram math may be removed only as a complete expression');
    assert.ok(!result.markdown.includes(imageRef('crop.png')));
  }
}

async function testDeduplicatedCropDoesNotCreateMissingReferenceWarning() {
  const fixture = makeSixPanelFixture();
  const crop = 'nested-panel-crop.png';
  const firstPanel = fixture.blocks.findIndex(block => block.type === 'chart');
  fixture.blocks[firstPanel] = imageBlock(fixture.imagePaths[0], [109, 144, 307, 326], 'image', [
    textBlock('(a)', [98, 141, 122, 161], 'image_caption')
  ]);
  fixture.blocks.splice(firstPanel + 1, 0, imageBlock(crop, [150, 170, 250, 260], 'chart'));
  const firstImageRef = imageRef(fixture.imagePaths[0], fixture.labels[0]);
  fixture.markdown = fixture.markdown.replace(firstImageRef,
    `${firstImageRef}\n\n${imageRef(crop)}`);
  assert.ok(fixture.markdown.includes(imageRef(crop)));
  const result = await recoverFigureLayout(
    { markdown: fixture.markdown, images: [...fixture.imagePaths, crop].map(imagePath => asset(imagePath)) },
    [layoutEntry(fixture.blocks, [595, 793])],
    { renderSvg: fakeRenderer() }
  );
  assert.ok(result.repairedGroups.some(group => group.kind === 'contained-crop-deduplicated'), JSON.stringify({ warnings: result.warnings, repairs: result.repairedGroups }));
  assert.ok(result.repairedGroups.some(group => group.kind === 'multi-panel-grid' && group.panels === 6));
  assert.ok(!result.warnings.some(warning => warning.includes('Markdown references are missing')),
    'the successfully removed nested crop must not be counted as a missing panel reference');
}

function makeTightPdfRegionFixture() {
  const positions = [
    [109, 144, 307, 326], [313, 145, 496, 327],
    [113, 347, 304, 518], [313, 354, 498, 517],
    [111, 526, 304, 706], [309, 529, 497, 707]
  ];
  const labelBoxes = [
    [98, 141, 122, 161], [295, 145, 318, 165],
    [96, 325, 121, 345], [299, 326, 324, 348],
    [96, 519, 120, 539], [300, 524, 319, 546]
  ];
  const paths = positions.map((_, index) => `tight-panel-${index + 1}.png`);
  const labels = positions.map((_, index) => `(${String.fromCharCode(97 + index)})`);
  const caption = 'Fig. 3. Six panels compare ecosystem measures across the study sites.';
  const blocks = [textBlock('BODY_SENTINEL remains above the image crop.', [57, 115, 554, 135], 'chart_caption')];
  for (let index = 0; index < positions.length; index++) {
    blocks.push(chartPanel(paths[index], positions[index], labels[index], labelBoxes[index]));
  }
  blocks.push(captionBlock(caption, [33, 713, 559, 743], 'chart_caption'));
  const markdown = [
    'BODY_SENTINEL remains above the image crop.',
    ...paths.map((imagePath, index) => imageRef(imagePath, labels[index])),
    ...labels,
    caption
  ].join('\n\n');
  return { blocks, paths, labels, caption, markdown };
}

async function testPdfRegionUsesTightImageAndPanelLabelBounds() {
  const fixture = makeTightPdfRegionFixture();
  const pdfCalls = [];
  const svgCalls = [];
  const result = await recoverFigureLayout(
    { markdown: fixture.markdown, images: fixture.paths.map(imagePath => asset(imagePath)) },
    [layoutEntry(fixture.blocks, [595, 793], 6)],
    {
      renderPdfRegion: async request => { pdfCalls.push(request); return Buffer.from('pdf-region-png'); },
      renderSvg: async () => { svgCalls.push(true); return { data: Buffer.from('svg-png'), mime: 'image/png' }; }
    }
  );
  const group = result.repairedGroups.find(item => item.kind === 'multi-panel-grid');
  assert.ok(group);
  assert.equal(pdfCalls.length, 1);
  assert.equal(pdfCalls[0].pageIndex, 6);
  assert.deepEqual(pdfCalls[0].pageSize, [595, 793]);
  assert.deepEqual(pdfCalls[0].bbox, [94, 139, 498, 707]);
  assert.equal(group.renderMethod, 'pdf-region');
  assert.equal(svgCalls.length, 0, 'source-PDF ROI rendering should be preferred when it succeeds');
  assert.ok(result.markdown.includes('BODY_SENTINEL remains above the image crop.'));
  assert.ok(result.markdown.includes(fixture.caption));
  assert.ok(!pdfCalls[0].bbox.some((value, index) => index === 0 && value < 57)
    && pdfCalls[0].bbox[1] > 135 && pdfCalls[0].bbox[3] < 713,
  'the crop must exclude the nearby body text and shared caption');
}

async function testDenseGridUsesCaptionHorizontalFrameOnly() {
  const blocks = [
    textBlock('DENSE_BODY_ABOVE stays outside the figure.', [25, 24, 565, 48]),
    textBlock('DENSE_BODY_BELOW stays outside the figure.', [25, 690, 565, 716])
  ];
  const paths = [];
  for (let row = 0; row < 4; row++) {
    for (let column = 0; column < 2; column++) {
      const index = row * 2 + column;
      const imagePath = `framed-grid-${index + 1}.png`;
      const x = column === 0 ? 50 : 290;
      const y = 100 + row * 140;
      paths.push(imagePath);
      blocks.push(imageBlock(imagePath, [x, y, x + 200, y + 130]));
      blocks.push(textBlock(`DENSE CELL LABEL ${index + 1}`, [x + 20, y + 20, x + 80, y + 35]));
    }
  }
  const caption = 'Fig. 9. Dense framed classification panels with a shared full-width caption.';
  blocks.push(captionBlock(caption, [40, 660, 500, 680], 'chart_caption'));
  const markdown = [
    'DENSE_BODY_ABOVE stays outside the figure.',
    ...paths.map(imagePath => imageRef(imagePath)),
    ...paths.map((_, index) => `DENSE CELL LABEL ${index + 1}`),
    caption,
    'DENSE_BODY_BELOW stays outside the figure.'
  ].join('\n\n');
  const requests = [];
  const result = await recoverFigureLayout(
    { markdown, images: paths.map(imagePath => asset(imagePath)) },
    [layoutEntry(blocks, [595, 793])],
    { renderPdfRegion: async request => { requests.push(request); return Buffer.from('pdf-region-png'); } }
  );
  const group = result.repairedGroups.find(item => item.kind === 'dense-text-grid');
  assert.ok(group, 'the regular dense grid should be assembled');
  assert.deepEqual(group.bounds, [40, 100, 500, 650]);
  assert.deepEqual(requests[0].bbox, [40, 100, 500, 650]);
  assert.ok(requests[0].bbox[3] < 660, 'the crop must not extend vertically into its caption');
  assert.ok(requests[0].bbox[3] < 690, 'the crop must not absorb the following body paragraph');
  assert.ok(result.markdown.includes('DENSE_BODY_ABOVE stays outside the figure.'));
  assert.ok(result.markdown.includes('DENSE_BODY_BELOW stays outside the figure.'));
}

async function testEscapedCaptionMapsToItsOwnFigureNumber() {
  const fixture = makeSixPanelFixture();
  const sourceCaption = 'Fig. 2. S2_LAG-derived values \(A/B\) remain distinct from the earlier panel.';
  const escapedCaption = 'Fig. 2. S2\\_LAG-derived values \\(A/B\\) remain distinct from the earlier panel.';
  const priorCaption = 'Fig. 1. Earlier unrelated figure caption remains here.';
  fixture.blocks[fixture.blocks.length - 1] = captionBlock(sourceCaption, [33, 713, 559, 743], 'chart_caption');
  fixture.markdown = `${priorCaption}\n\n${fixture.markdown.replace(fixture.caption, escapedCaption)}`;
  const result = await recoverFigureLayout(
    { markdown: fixture.markdown, images: fixture.imagePaths.map(imagePath => asset(imagePath)) },
    [layoutEntry(fixture.blocks, [595, 793])],
    { renderSvg: fakeRenderer() }
  );
  const group = result.repairedGroups.find(item => item.kind === 'multi-panel-grid');
  assert.ok(group, 'escaped Markdown punctuation must still map the source caption');
  const compositeAt = result.markdown.indexOf(`![](${group.asset})`);
  assert.ok(compositeAt >= 0);
  assert.ok(result.markdown.indexOf(priorCaption) < compositeAt, 'the earlier Fig. 1 caption must remain before the Fig. 2 composite');
  assert.ok(result.markdown.includes(escapedCaption), 'the escaped Fig. 2 caption must be retained after its composite');
}

async function testCaptionFallbackRejectsWrongFigureNumber() {
  const fixture = makeSixPanelFixture();
  const sourceCaption = 'Fig. 2. A distinct layout caption that has no corresponding Markdown line.';
  const wrongCaption = 'Fig. 1. An unrelated caption with enough text to look plausible.';
  fixture.blocks[fixture.blocks.length - 1] = captionBlock(sourceCaption, [33, 713, 559, 743], 'chart_caption');
  fixture.markdown = fixture.markdown.replace(fixture.caption, wrongCaption);
  const result = await recoverFigureLayout(
    { markdown: fixture.markdown, images: fixture.imagePaths.map(imagePath => asset(imagePath)) },
    [layoutEntry(fixture.blocks, [595, 793])],
    { renderSvg: fakeRenderer() }
  );
  assert.equal(result.markdown, fixture.markdown, 'a Fig. 1 line must never be substituted for a missing Fig. 2 caption');
  assert.equal(result.repairedGroups.length, 0);
  assert.ok(result.warnings.some(warning => warning.includes('caption could not be mapped')));
}

async function testCancelledPdfRegionDoesNotStartSvgFallback() {
  const fixture = makeTightPdfRegionFixture();
  const signal = { cancelled: false };
  let svgCalls = 0;
  const cancelledError = Object.assign(new Error('cancelled'), { cancelled: true });
  await assert.rejects(() => recoverFigureLayout(
    { markdown: fixture.markdown, images: fixture.paths.map(imagePath => asset(imagePath)) },
    [layoutEntry(fixture.blocks, [595, 793], 6)],
    {
      renderPdfRegion: async () => { throw cancelledError; },
      renderSvg: async () => { svgCalls++; return { data: Buffer.from('svg-png'), mime: 'image/png' }; }
    }
  ), error => error === cancelledError);
  await assert.rejects(() => recoverFigureLayout(
    { markdown: fixture.markdown, images: fixture.paths.map(imagePath => asset(imagePath)) },
    [layoutEntry(fixture.blocks, [595, 793], 6)],
    {
      signal,
      renderPdfRegion: async () => { signal.cancelled = true; return Buffer.from('discarded'); },
      renderSvg: async () => { svgCalls++; return { data: Buffer.from('svg-png'), mime: 'image/png' }; }
    }
  ), /cancel/i);
  assert.equal(svgCalls, 0, 'cancellation must stop before SVG fallback');
  assert.ok(fixture.markdown.includes('BODY_SENTINEL remains above the image crop.'),
    'cancellation must not alter the source Markdown');
}

async function testPdfRegionFailureWarnsWhenSvgFallbackSucceeds() {
  const fixture = makeTightPdfRegionFixture();
  const result = await recoverFigureLayout(
    { markdown: fixture.markdown, images: fixture.paths.map(imagePath => asset(imagePath)) },
    [layoutEntry(fixture.blocks, [595, 793], 6)],
    {
      renderPdfRegion: async () => { throw new Error('fixture PDF ROI failure'); },
      renderSvg: fakeRenderer()
    }
  );
  const group = result.repairedGroups.find(item => item.kind === 'multi-panel-grid');
  assert.equal(group?.renderMethod, 'svg-fallback');
  assert.ok(group.pdfRegionFallbackReason.includes('fixture PDF ROI failure'));
  assert.ok(result.warnings.some(warning => warning.includes('SVG fallback was used') && warning.includes('fixture PDF ROI failure')),
    'a successful fallback must remain visible as a quality warning');

  const svgOnly = await recoverFigureLayout(
    { markdown: fixture.markdown, images: fixture.paths.map(imagePath => asset(imagePath)) },
    [layoutEntry(fixture.blocks, [595, 793], 6)],
    { renderSvg: fakeRenderer() }
  );
  assert.equal(svgOnly.repairedGroups.find(item => item.kind === 'multi-panel-grid')?.renderMethod, 'svg-fallback');
  assert.ok(svgOnly.warnings.some(warning => warning.includes('PDF-region renderer was not provided')),
    'SVG-only reconstruction must remain visible as a quality warning');
}

async function testRealMissingMarkdownReferenceStillWarns() {
  const fixture = makeSixPanelFixture();
  const markdown = fixture.markdown.replace(imageRef(fixture.imagePaths[2], fixture.labels[2]), '');
  const result = await recoverFigureLayout(
    { markdown, images: fixture.imagePaths.map(imagePath => asset(imagePath)) },
    [layoutEntry(fixture.blocks, [595, 793])],
    { renderSvg: fakeRenderer() }
  );
  assert.equal(result.markdown, markdown);
  assert.ok(result.warnings.some(warning => warning.includes('Markdown references are missing')),
    'a genuinely missing image reference must remain visible to the caller');
}

function makeDenseFixture() {
  const repeated = 'REPEATED OCR TEXT';
  const intro = `DENSE_INTRODUCTION_BODY includes ${repeated}`;
  const blocks = [textBlock(intro, [30, 30, 450, 55])];
  const imagePaths = [];
  const ocr = [];
  for (let row = 0; row < 4; row++) {
    for (let column = 0; column < 2; column++) {
      const imagePath = `dense-${row}-${column}.png`;
      const x = column === 0 ? 30 : 320;
      const y = 100 + row * 130;
      imagePaths.push(imagePath);
      blocks.push(imageBlock(imagePath, [x, y, x + 190, y + 90]));
      const label = column === 0 && row < 2 ? repeated : `DENSE OCR LABEL row ${row + 1} column ${column + 1}`;
      ocr.push(label);
      const textX = column === 0 ? 225 : 515;
      blocks.push(textBlock(label, [textX, y + 28, textX + 55, y + 50], 'text'));
    }
  }
  const caption = 'Fig. 2. Dense two-column classification key with all explanatory labels.';
  blocks.push(captionBlock(caption, [30, 620, 570, 650]));
  const table = `<table><tr><td>TABLE_SENTINEL ${repeated}</td><td>0.375</td></tr></table>`;
  const markdown = [
    intro,
    ...imagePaths.map(imagePath => imageRef(imagePath)),
    table,
    ...ocr,
    caption,
    'DENSE_FOLLOWING_BODY'
  ].join('\n\n');
  return { blocks, imagePaths, ocr, repeated, intro, caption, table, markdown };
}

async function testDenseTextAndImagesPreserveNearbyContent() {
  const fixture = makeDenseFixture();
  const svgLog = [];
  const result = await recoverFigureLayout(
    { markdown: fixture.markdown, images: fixture.imagePaths.map(imagePath => asset(imagePath)) },
    [layoutEntry(fixture.blocks)],
    { renderSvg: fakeRenderer(svgLog) }
  );

  assert.ok(result.repairedGroups.some(group => group.kind === 'dense-text-grid'));
  assert.equal(result.markdown.includes(fixture.table), true, 'nearby HTML tables must not be removed');
  assert.ok(result.markdown.includes(fixture.intro));
  assert.ok(result.markdown.includes('DENSE_FOLLOWING_BODY'));
  assert.ok(result.markdown.includes(fixture.caption));
  for (const imagePath of fixture.imagePaths) assert.equal(result.markdown.includes(imagePath), false);
  for (const label of new Set(fixture.ocr)) {
    if (label === fixture.repeated) continue;
    assert.equal(result.markdown.includes(label), false);
  }
  assert.equal((result.markdown.match(new RegExp(fixture.repeated, 'g')) || []).length, 2,
    'duplicate OCR fragments inside the figure should be removed while matching text in the intro and table remains');
  assert.equal(svgLog.length, 1);
  for (const label of new Set(fixture.ocr)) assert.ok(svgLog[0].includes(label), `composite should preserve ${label}`);
  assert.equal((svgLog[0].match(new RegExp(fixture.repeated, 'g')) || []).length, 2,
    'each repeated OCR span should be preserved in the composite image');
}

function makeSixPanelFixture() {
  const blocks = [
    textBlock('SIX_PANEL_SECTION_TITLE', [303, 76, 490, 87], 'title'),
    textBlock('SIX_PANEL_PRECEDING_BODY stays above the figure.', [33, 96, 559, 129], 'text')
  ];
  const positions = [
    [109, 144, 307, 326], [313, 145, 496, 327],
    [113, 347, 304, 518], [313, 354, 498, 517],
    [111, 526, 304, 706], [309, 529, 497, 707]
  ];
  const imagePaths = [];
  const labels = [];
  for (let index = 0; index < positions.length; index++) {
    const [x0, y0, x1, y1] = positions[index];
    const imagePath = `panel-${index + 1}.png`;
    const label = `(${String.fromCharCode(97 + index)})`;
    imagePaths.push(imagePath);
    labels.push(label);
    blocks.push(chartPanel(imagePath, [x0, y0, x1, y1], label, [x0 - 12, y0 - 5, x0 + 18, y0 + 20]));
  }
  const caption = 'Fig. 3. Six panels compare six environmental factors across the study sites.';
  blocks.push(captionBlock(caption, [33, 713, 559, 743], 'chart_caption'));
  const externalRef = imageRef(imagePaths[0], 'same asset in an earlier independent figure');
  const markdown = [
    externalRef,
    'SIX_PANEL_SECTION_TITLE',
    'SIX_PANEL_PRECEDING_BODY stays above the figure.',
    ...imagePaths.map((imagePath, index) => imageRef(imagePath, labels[index])),
    ...labels,
    caption,
    '<table><tr><td>SIX_PANEL_TABLE_SENTINEL</td></tr></table>',
    'SIX_PANEL_FOLLOWING_BODY remains after the table.'
  ].join('\n\n');
  return { blocks, imagePaths, labels, caption, markdown, externalRef };
}

async function testSixPanelsKeepLabelsBodyAndRepeatedExternalAsset() {
  const fixture = makeSixPanelFixture();
  const svgLog = [];
  const result = await recoverFigureLayout(
    { markdown: fixture.markdown, images: fixture.imagePaths.map(imagePath => asset(imagePath)) },
    [layoutEntry(fixture.blocks, [595, 793])],
    { renderSvg: fakeRenderer(svgLog) }
  );
  const group = result.repairedGroups.find(item => item.kind === 'multi-panel-grid');

  assert.ok(group, 'the regular six-panel grid should be assembled');
  assert.equal(group.panels, 6);
  assert.equal(group.rows, 3);
  assert.equal(group.columns, 2);
  assert.ok(result.markdown.indexOf('SIX_PANEL_PRECEDING_BODY stays above the figure.') < result.markdown.indexOf(group.asset),
    'preceding body text must stay before the assembled figure');
  assert.ok(result.markdown.includes(fixture.caption));
  assert.ok(result.markdown.includes('<table><tr><td>SIX_PANEL_TABLE_SENTINEL</td></tr></table>'));
  assert.ok(result.markdown.includes('SIX_PANEL_FOLLOWING_BODY remains after the table.'));
  assert.equal((result.markdown.match(new RegExp(fixture.imagePaths[0].replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'g')) || []).length, 1,
    'the same image used by an earlier independent figure must remain there');
  for (const imagePath of fixture.imagePaths.slice(1)) assert.equal(result.markdown.includes(imagePath), false);
  assert.equal(svgLog.length, 1);
  for (const label of fixture.labels) assert.ok(svgLog[0].includes(label), `panel label ${label} must be drawn into the composite`);
}

function makeMixedSpanPanelFixture() {
  const paths = ['mixed-a-c.png', 'mixed-b.png', 'mixed-d.png'];
  const blocks = [
    textBlock('MIXED_SPAN_PRECEDING_BODY remains above the figure.', [33, 270, 559, 305]),
    imageBlock(paths[0], [112, 323, 295, 722], 'chart', [
      textBlock('a', [111, 317, 119, 325], 'chart_caption'),
      textBlock('c', [111, 521, 119, 529], 'chart_caption'),
      textBlock('1994 1999 2004 2009 2014 2019 2023', [127, 718, 230, 726], 'chart_footnote')
    ]),
    chartPanel(paths[1], [300, 326, 483, 521], 'b', [300, 317, 308, 327]),
    chartPanel(paths[2], [301, 530, 483, 727], 'd', [300, 522, 308, 532])
  ];
  const caption = 'Fig. 4. Changes of provision service (a), regulating service (b), supporting service (c), and cultural service (d).';
  blocks.push(captionBlock(caption, [116, 733, 476, 743], 'chart_caption'));
  const markdown = [
    'MIXED_SPAN_PRECEDING_BODY remains above the figure.',
    'a', 'b', 'c', imageRef(paths[0]), '1994 1999 2004 2009 2014 2019 2023',
    imageRef(paths[1]), 'd', imageRef(paths[2]), caption,
    'MIXED_SPAN_FOLLOWING_BODY remains below the figure.'
  ].join('\n\n');
  return { paths, blocks, caption, markdown };
}

async function testMixedSpanPanelGridUsesOneOriginalPdfRegion() {
  const fixture = makeMixedSpanPanelFixture();
  const calls = [];
  const result = await recoverFigureLayout(
    { markdown: fixture.markdown, images: fixture.paths.map(imagePath => asset(imagePath)) },
    [layoutEntry(fixture.blocks, [595, 793], 6)],
    { renderPdfRegion: async request => { calls.push(request); return Buffer.from('original-pdf-roi'); } }
  );
  const group = result.repairedGroups.find(item => item.kind === 'mixed-span-panel-grid');
  assert.ok(group, JSON.stringify({ warnings: result.warnings, repairs: result.repairedGroups }));
  assert.equal(group.panels, 3);
  assert.equal(group.rows, 2);
  assert.equal(group.columns, 2);
  assert.equal(group.renderMethod, 'pdf-region');
  assert.equal(calls.length, 1);
  assert.deepEqual(calls[0], { pageIndex: 6, bbox: [109, 315, 483, 728], pageSize: [595, 793] });
  assert.ok(group.bounds[0] <= 111 && group.bounds[1] <= 317, 'the ROI must include panel letters');
  assert.ok(group.bounds[3] >= 726, 'the ROI must include the cropped chart tick labels');
  for (const imagePath of fixture.paths) assert.equal(result.markdown.includes(imagePath), false);
  for (const label of ['\n\na\n\n', '\n\nb\n\n', '\n\nc\n\n', '\n\nd\n\n']) {
    assert.equal(result.markdown.includes(label), false, `standalone panel label ${label.trim()} should move into the original-PDF image`);
  }
  assert.equal(result.markdown.includes('1994 1999 2004 2009 2014 2019 2023'), false,
    'chart tick labels inside the ROI must not remain as duplicate body text');
  assert.ok(result.markdown.includes(fixture.caption), 'the external figure caption must remain once');
  assert.ok(result.markdown.includes('MIXED_SPAN_PRECEDING_BODY remains above the figure.'));
  assert.ok(result.markdown.includes('MIXED_SPAN_FOLLOWING_BODY remains below the figure.'));
}

async function testMixedSpanRejectsOrdinaryThreeFigureRowAndInterleavedBody() {
  const ordinaryPaths = ['ordinary-a.png', 'ordinary-b.png', 'ordinary-c.png'];
  const ordinaryBlocks = ordinaryPaths.map((imagePath, index) => {
    const x0 = 55 + index * 170;
    return chartPanel(imagePath, [x0, 350, x0 + 140, 500], String.fromCharCode(97 + index), [x0, 340, x0 + 10, 350]);
  });
  const ordinaryCaption = 'Fig. 8. Three independent charts show examples (a), (b), and (c).';
  ordinaryBlocks.push(captionBlock(ordinaryCaption, [35, 515, 560, 540], 'chart_caption'));
  const ordinaryMarkdown = [...ordinaryPaths.map(imagePath => imageRef(imagePath)), ordinaryCaption].join('\n\n');
  let ordinaryCalls = 0;
  const ordinary = await recoverFigureLayout(
    { markdown: ordinaryMarkdown, images: ordinaryPaths.map(imagePath => asset(imagePath)) },
    [layoutEntry(ordinaryBlocks, [595, 793])],
    { renderPdfRegion: async () => { ordinaryCalls++; return Buffer.from('unexpected'); } }
  );
  assert.equal(ordinary.repairedGroups.length, 1, 'three charts explicitly owned by one numbered caption form a regular group');
  assert.equal(ordinary.repairedGroups[0].kind, 'multi-panel-grid');
  assert.equal(ordinary.repairedGroups[0].rows, 1, 'a three-chart row must not become a mixed-span 2x2 figure');
  assert.equal(ordinary.repairedGroups[0].columns, 3);
  assert.equal(ordinaryCalls, 1);

  const fixture = makeMixedSpanPanelFixture();
  const firstImage = fixture.markdown.indexOf(imageRef(fixture.paths[0]));
  const inserted = `${fixture.markdown.slice(0, firstImage)}MIXED_SPAN_INTERLEAVED_BODY must stay separate.\n\n${fixture.markdown.slice(firstImage)}`;
  let interleavedCalls = 0;
  const interleaved = await recoverFigureLayout(
    { markdown: inserted, images: fixture.paths.map(imagePath => asset(imagePath)) },
    [layoutEntry(fixture.blocks, [595, 793], 6)],
    { renderPdfRegion: async () => { interleavedCalls++; return Buffer.from('unexpected'); } }
  );
  assert.equal(interleaved.repairedGroups.some(item => item.kind === 'mixed-span-panel-grid'), false,
    'unmatched body content between the refs and caption must prevent replacement');
  assert.equal(interleavedCalls, 0);
  assert.ok(interleaved.markdown.includes('MIXED_SPAN_INTERLEAVED_BODY must stay separate.'));
}

async function testMixedChartAndMapPanelsWithoutBodyBarrier() {
  const positions = [
    [40, 100, 260, 250], [320, 100, 560, 250],
    [40, 280, 260, 430], [320, 280, 560, 430],
    [40, 460, 260, 610], [320, 460, 560, 610]
  ];
  const imagePaths = [];
  const blocks = [];
  for (let index = 0; index < positions.length; index++) {
    const imagePath = `mixed-panel-${index + 1}.png`;
    const label = `(${String.fromCharCode(97 + index)})`;
    imagePaths.push(imagePath);
    blocks.push(imageBlock(imagePath, positions[index], index % 3 === 1 ? 'image' : 'chart', [
      textBlock(label, [positions[index][0] - 10, positions[index][1] - 4, positions[index][0] + 20, positions[index][1] + 12], index % 3 === 1 ? 'image_caption' : 'chart_caption')
    ]));
  }
  const caption = 'Fig. 4. Six-panel comparison combining charts and maps in one shared figure.';
  blocks.push(captionBlock(caption, [30, 620, 570, 650]));
  const markdown = [
    'MIXED_FIGURE_PRECEDING_BODY remains outside the figure.',
    ...imagePaths.map(imagePath => imageRef(imagePath)),
    caption,
    'MIXED_FIGURE_FOLLOWING_BODY remains outside the figure.'
  ].join('\n\n');
  const svgLog = [];
  const result = await recoverFigureLayout(
    { markdown, images: imagePaths.map(imagePath => asset(imagePath)) },
    [layoutEntry(blocks)],
    { renderSvg: fakeRenderer(svgLog) }
  );
  const group = result.repairedGroups.find(item => item.kind === 'multi-panel-grid');
  assert.ok(group, 'chart and map panels should remain eligible when no body-text barrier separates them');
  assert.equal(group.panels, 6);
  assert.equal(group.rows, 3);
  assert.equal(group.columns, 2);
  assert.ok(result.markdown.includes('MIXED_FIGURE_PRECEDING_BODY remains outside the figure.'));
  assert.ok(result.markdown.includes('MIXED_FIGURE_FOLLOWING_BODY remains outside the figure.'));
  assert.ok(result.markdown.includes(caption));
  assert.equal(svgLog.length, 1);
  assert.equal((svgLog[0].match(/<image /g) || []).length, 6);
}

async function testIndependentFiguresAreNotGrouped() {
  const first = 'independent-a.png';
  const second = 'independent-b.png';
  const firstCaption = 'Fig. 1. Independent chart for the western study region.';
  const secondCaption = 'Fig. 2. Independent chart for the eastern study region.';
  const blocks = [
    imageBlock(first, [40, 100, 240, 230], 'image'),
    imageBlock(second, [360, 100, 560, 230], 'image'),
    captionBlock(firstCaption, [35, 240, 260, 270]),
    captionBlock(secondCaption, [340, 240, 565, 270])
  ];
  const markdown = [imageRef(first), imageRef(second), firstCaption, secondCaption].join('\n\n');
  const result = await recoverFigureLayout(
    { markdown, images: [asset(first), asset(second)] },
    [layoutEntry(blocks)],
    { renderSvg: fakeRenderer() }
  );

  assert.equal(result.markdown, markdown);
  assert.equal(result.repairedGroups.length, 0);
}

async function testMissingMetadataAndAssetsPreserveOriginal() {
  const fixture = makeSixPanelFixture();
  const parsed = { markdown: fixture.markdown, images: fixture.imagePaths.map(imagePath => asset(imagePath)) };
  const missingMetadata = await recoverFigureLayout(parsed, [{ name: 'not-layout.json', data: Buffer.from('{}') }], {
    renderSvg: fakeRenderer()
  });
  assert.equal(missingMetadata.markdown, fixture.markdown);
  assert.ok(missingMetadata.warnings.length);

  let renderCalls = 0;
  const missingAsset = await recoverFigureLayout(
    { ...parsed, images: parsed.images.slice(1) },
    [layoutEntry(fixture.blocks, [595, 793])],
    { renderSvg: async () => { renderCalls++; return { data: Buffer.from('bad'), mime: 'image/png' }; } }
  );
  assert.equal(missingAsset.markdown, fixture.markdown);
  assert.equal(renderCalls, 0);
  assert.ok(missingAsset.warnings.some(warning => warning.includes('image bytes are missing')));
}

async function testThreePanelContinuationKeepsGeometryAndBody() {
  const names = ['upper-left.png', 'upper-right.png', 'lower-left.png'];
  const boxes = [[102,65,292,311], [302,65,492,310], [102,333,295,582]];
  const caption = 'Fig. 3. (continued).';
  const blocks = names.map((name,index) => chartPanel(name, boxes[index], `(${['i','j','k'][index]})`,
    [boxes[index][0], boxes[index][1]-10, boxes[index][0]+18, boxes[index][1]]));
  blocks[2].blocks.push(captionBlock(caption, [264,589,328,599], 'chart_caption'));
  blocks.push(textBlock('The next section is independent body text.', [100,620,500,650]));
  const parsed = { markdown: names.map((name,index) => `${imageRef(name)}\n\n(${['i','j','k'][index]})`).join('\n\n')
    + `\n\n${caption}\n\nThe next section is independent body text.`, images:names.map(name => asset(name)) };
  const requests = [];
  const result = await recoverFigureLayout(parsed, [layoutEntry(blocks)], {
    renderPdfRegion: async request => { requests.push(request); return Buffer.from('png'); }
  });
  assert.equal(result.repairedGroups[0]?.kind, 'continued-panel-grid');
  assert.equal(result.repairedGroups[0]?.panels, 3);
  assert.equal(result.repairedGroups[0]?.rows, 2);
  assert.equal(result.repairedGroups[0]?.columns, 2);
  assert.ok(requests[0].bbox[3] < 589, 'continued figure crop must stop before caption and next body');
  for (const name of names) assert.ok(!result.markdown.includes(`images/${name}`));
  assert.ok(result.markdown.includes('The next section is independent body text.'));
  assert.deepEqual(result.warnings, []);
  const ordinary = await recoverFigureLayout({ ...parsed, markdown:parsed.markdown.replace(caption,'Fig. 3. Independent results.') },
    [layoutEntry(blocks.map(block => block === blocks[2] ? { ...block, blocks:block.blocks.filter(node => node.type !== 'chart_caption' || !node.lines?.[0]?.spans?.[0]?.content?.includes('continued')) } : block))],
    { renderPdfRegion:async () => Buffer.from('png') });
  assert.equal(ordinary.repairedGroups.length, 0, 'three images require explicit continuation evidence');
}

async function testOrdinaryThreeIndependentFiguresStaySeparate() {
  const paths = ['independent-1.png', 'independent-2.png', 'independent-3.png'];
  const boxes = [[90, 100, 260, 220], [330, 300, 500, 420], [90, 500, 260, 620]];
  const captions = [
    'Fig. 1. Independent first result.',
    'Fig. 2. Independent second result.',
    'Fig. 3. Independent third result.'
  ];
  const blocks = paths.map((imagePath, index) => imageBlock(imagePath, boxes[index], 'image', [
    captionBlock(captions[index], [40, boxes[index][3] + 5, 540, boxes[index][3] + 20])
  ]));
  const markdown = paths.flatMap((imagePath, index) => [imageRef(imagePath), captions[index]]).join('\n\n');
  const calls = [];
  const result = await recoverFigureLayout(
    { markdown, images: paths.map(imagePath => asset(imagePath)) },
    [layoutEntry(blocks, [600, 700])],
    { renderPdfRegion: async request => { calls.push(request); return Buffer.from('should-not-merge'); } }
  );
  assert.equal(result.markdown, markdown, 'ordinary independent figures must keep their original order and blocks');
  assert.equal(result.repairedGroups.length, 0, 'three unrelated figures must not become one continued panel grid');
  assert.equal(calls.length, 0);
}

async function testFigureCaptionedTableUsesOriginalPdfCrop() {
  const imagePath = 'matrix-with-color-legend.jpg';
  const bbox = [97, 55, 494, 440];
  const html = '<table><tr><td>Type</td><td>Year</td><td>Rank</td></tr><tr><td>Leading</td><td>2022</td><td>a1</td></tr></table>';
  const caption = 'Fig. 12. Temporal evolution of dominant factors across city types.';
  const tableBody = {
    type: 'table_body',
    bbox,
    lines: [{ bbox, spans: [{ type: 'table', image_path: imagePath, html }] }]
  };
  const captionNode = captionBlock(caption, [96, 450, 496, 460], 'table_caption');
  const tableBlock = { type: 'table', bbox: [96, 55, 496, 460], blocks: [tableBody, captionNode] };
  const markdown = `Before table narrative.\n\n${html}\n\n${caption}\n\nAfter table narrative.`;
  const pdfCalls = [];
  const svgCalls = [];
  const region = Buffer.from('original-pdf-crop-including-color-legend');
  const result = await recoverFigureLayout(
    { markdown, images: [asset(imagePath)] },
    [layoutEntry([tableBlock], [595, 793], 12)],
    {
      renderPdfRegion: async request => { pdfCalls.push(request); return region; },
      renderSvg: async () => { svgCalls.push(true); return { data: Buffer.from('guessed-svg'), mime: 'image/png' }; }
    }
  );

  assert.equal(pdfCalls.length, 1, 'a figure-captioned table must use one original-PDF body crop');
  assert.equal(svgCalls.length, 0, 'color information must come from the source PDF rather than an HTML redraw');
  assert.equal(pdfCalls[0].pageIndex, 12);
  assert.deepEqual(pdfCalls[0].bbox, bbox, 'crop must exclude the separate caption bbox');
  assert.deepEqual(pdfCalls[0].pageSize, [595, 793]);
  const repaired = result.repairedGroups.find(group => group.kind === 'figure-table-restored');
  assert.ok(repaired, 'the image-like table should be recorded as a restored figure');
  assert.equal(repaired.page, 12);
  assert.deepEqual(repaired.bounds, bbox);
  assert.equal(repaired.renderMethod, 'pdf-region');
  assert.equal(result.images.at(-1).data.toString(), region.toString(), 'the original PDF crop bytes should be used');
  assert.equal((result.markdown.match(/<table\b/gi) || []).length, 0);
  assert.equal((result.markdown.match(/Fig\. 12\./g) || []).length, 1, 'the external figure caption must be preserved once');
  const beforeAt = result.markdown.indexOf('Before table narrative.');
  const imageAt = result.markdown.indexOf(`![](${repaired.asset})`);
  const captionAt = result.markdown.indexOf(caption);
  const afterAt = result.markdown.indexOf('After table narrative.');
  assert.ok(beforeAt < imageAt && imageAt < captionAt && captionAt < afterAt, 'surrounding body and caption order must be preserved');
  assert.deepEqual(result.warnings, []);

  const ordinaryCaption = 'Table 1. Model parameters.';
  const ordinaryMarkdown = `Before.\n\n${html}\n\n${ordinaryCaption}\n\nAfter.`;
  const ordinaryCalls = [];
  const ordinary = await recoverFigureLayout(
    { markdown: ordinaryMarkdown, images: [asset(imagePath)] },
    [layoutEntry([{ ...tableBlock, blocks: [tableBody, captionBlock(ordinaryCaption, [96, 450, 496, 460], 'table_caption')] }], [595, 793], 12)],
    { renderPdfRegion: async request => { ordinaryCalls.push(request); return region; } }
  );
  assert.equal(ordinaryCalls.length, 0, 'ordinary Table N tables must remain HTML');
  assert.equal(ordinary.markdown, ordinaryMarkdown);
  assert.equal(ordinary.repairedGroups.length, 0);

  const mismatchedMarkdown = `Before.\n\n${html.replace('a1', 'z9')}\n\n${caption}\n\nAfter.`;
  const mismatchCalls = [];
  const mismatch = await recoverFigureLayout(
    { markdown: mismatchedMarkdown, images: [asset(imagePath)] },
    [layoutEntry([tableBlock], [595, 793], 12)],
    { renderPdfRegion: async request => { mismatchCalls.push(request); return region; } }
  );
  assert.equal(mismatchCalls.length, 0, 'a caption must not consume a nearby but different HTML table');
  assert.equal(mismatch.markdown, mismatchedMarkdown);
  assert.ok(mismatch.warnings.some(warning => warning.includes('could not be matched safely')));

  const serializedHtml = '<table>\n<tr>\n<td colspan="2"> Alpha&nbsp;label </td>\n<td><eq>R_{s}</eq></td>\n</tr>\n</table>';
  const serializedMarkdown = '<table> <tr> <td colspan = \'2\'>Alpha label</td> <td> $R_{s}$ </td> </tr> </table>';
  const serializedCaption = 'Fig. 13. A heatmap table.';
  const serializedBody = {
    type: 'table_body',
    bbox,
    lines: [{ bbox, spans: [{ type: 'table', image_path: imagePath, html: serializedHtml }] }]
  };
  const serializedTable = { type: 'table', bbox: [96, 55, 496, 460], blocks: [
    serializedBody,
    captionBlock(serializedCaption, [96, 450, 496, 460], 'table_caption')
  ] };
  const serializedCalls = [];
  const serialized = await recoverFigureLayout(
    { markdown: `Before.\n\n${serializedMarkdown}\n\n${serializedCaption}\n\nAfter.`, images: [asset(imagePath)] },
    [layoutEntry([serializedTable], [595, 793], 12)],
    { renderPdfRegion: async request => { serializedCalls.push(request); return { data: region, mime: 'image/png' }; } }
  );
  assert.equal(serializedCalls.length, 1, 'equivalent eq/Markdown math and insignificant table serialization differences must match');
  assert.ok(serialized.repairedGroups.some(group => group.kind === 'figure-table-restored'));
  assert.equal((serialized.markdown.match(/<table\b/gi) || []).length, 0);
  const changedValueCalls = [];
  const changedValue = await recoverFigureLayout(
    { markdown: `Before.\n\n${serializedMarkdown.replace('Alpha label', 'Beta label')}\n\n${serializedCaption}\n\nAfter.`, images: [asset(imagePath)] },
    [layoutEntry([serializedTable], [595, 793], 12)],
    { renderPdfRegion: async request => { changedValueCalls.push(request); return region; } }
  );
  assert.equal(changedValueCalls.length, 0, 'normalization must preserve table cell values');
  assert.ok(changedValue.markdown.includes('Beta label'));
  assert.ok(changedValue.markdown.includes('<table>'));
  const changedSpanCalls = [];
  const changedSpan = await recoverFigureLayout(
    { markdown: `Before.\n\n${serializedMarkdown.replace("colspan = '2'", "colspan = '3'")}\n\n${serializedCaption}\n\nAfter.`, images: [asset(imagePath)] },
    [layoutEntry([serializedTable], [595, 793], 12)],
    { renderPdfRegion: async request => { changedSpanCalls.push(request); return region; } }
  );
  assert.equal(changedSpanCalls.length, 0, 'normalization must preserve cell-span attributes');
  assert.ok(changedSpan.markdown.includes("colspan = '3'"));

  const failedCalls = [];
  const failedSvgCalls = [];
  const failed = await recoverFigureLayout(
    { markdown, images: [asset(imagePath)] },
    [layoutEntry([tableBlock], [595, 793], 12)],
    {
      renderPdfRegion: async request => { failedCalls.push(request); throw new Error('source crop unavailable'); },
      renderSvg: async () => { failedSvgCalls.push(true); return { data: Buffer.from('guessed-svg'), mime: 'image/png' }; }
    }
  );
  assert.equal(failedCalls.length, 1);
  assert.equal(failedSvgCalls.length, 0, 'a failed source crop must not be replaced with an SVG reconstruction');
  assert.equal(failed.markdown, markdown, 'the original table must remain when PDF crop rendering fails');
  assert.ok(failed.warnings.some(warning => warning.includes('source crop unavailable')));
}

async function testGeometricPanelLabelBeforeImageReferenceIsRemovedLocally() {
  const names = ['panel-a.png', 'panel-b.png'];
  const caption = 'Fig. 3. (a) First panel; (b) second panel.';
  const nextCaption = 'Fig. 4. An independent single image.';
  const firstPanel = imageBlock(names[0], [48, 55, 544, 351], 'image', [
    textBlock('a', [296, 355, 305, 364], 'image_caption'),
    captionBlock(caption, [48, 700, 546, 720], 'image_caption')
  ]);
  const secondPanel = imageBlock(names[1], [48, 368, 546, 693], 'image');
  const nextImage = imageBlock('next-image.png', [80, 735, 520, 775], 'image', [
    textBlock('a', [90, 724, 100, 734], 'image_caption'),
    captionBlock(nextCaption, [80, 780, 520, 798], 'image_caption')
  ]);
  const markdown = [
    'The article a in this body sentence must remain.',
    'Fig. 2. Previous figure caption.',
    'a',
    imageRef(names[0]),
    imageRef(names[1]),
    caption,
    'a',
    imageRef('next-image.png'),
    nextCaption,
    'Closing body sentence remains.'
  ].join('\n\n');
  const result = await recoverFigureLayout(
    { markdown, images: [...names, 'next-image.png'].map(name => asset(name)) },
    [layoutEntry([firstPanel, secondPanel, nextImage], [600, 820], 5)],
    { renderPdfRegion: async () => Buffer.from('figure-with-local-labels') }
  );

  assert.ok(result.repairedGroups.some(group => group.kind === 'two-panel-figure' && /Fig\. 3\./.test(group.caption)));
  const repaired = result.repairedGroups.find(group => group.kind === 'two-panel-figure' && /Fig\. 3\./.test(group.caption));
  const compositeAt = result.markdown.indexOf(`![](${repaired.asset})`);
  const previousCaptionAt = result.markdown.indexOf('Fig. 2. Previous figure caption.');
  assert.ok(!/^[ \t]*a[ \t]*$/m.test(result.markdown.slice(previousCaptionAt, compositeAt)),
    'the geometrically attached single-letter label before the first image ref must not become an orphan page');
  assert.ok(result.markdown.includes('Fig. 2. Previous figure caption.'));
  assert.ok(result.markdown.includes('The article a in this body sentence must remain.'));
  assert.ok(result.markdown.includes(`\n\na\n\n![](images/next-image.png)\n\n${nextCaption}`),
    'a standalone label owned by the next ungrouped figure must remain');
  assert.ok(result.markdown.includes('Closing body sentence remains.'));
}

function makeCrossPageFlowchartFixture(options = {}) {
  const imagePaths = Array.from({ length: 10 }, (_, index) => `flowchart-fragment-${index + 1}.jpg`);
  const positions = [
    [75, 105, 105, 140], [445, 105, 475, 140], [75, 250, 105, 285], [445, 250, 475, 285],
    [75, 430, 105, 465], [445, 430, 475, 465], [75, 620, 105, 655], [445, 620, 475, 655],
    [240, 250, 270, 280], [240, 450, 270, 480]
  ];
  const labels = [
    ['METHODOLOGICAL FRAMEWORK', [155, 57, 387, 74], 'title'],
    ['Heatwave Surface Urban Heat Island Interaction', [85, 75, 456, 89], 'title'],
    ['DATA SOURCES', [120, 100, 200, 112], 'title'],
    ['STEP 1: HEATWAVE IDENTIFICATION', [79, 169, 275, 181], 'title'],
    ['STEP 2: SUHI ANALYSIS', [79, 310, 255, 321], 'title'],
    ['STEP 3: ENERGY BALANCE', [282, 310, 469, 320], 'title'],
    ['STEP 4: ATMOSPHERIC COMPOSITES', [79, 445, 257, 455], 'title'],
    ['STEP 5: BOUNDARY LAYER ANALYSIS', [293, 445, 447, 463], 'title'],
    ['STEP 6: CASE STUDY', [141, 589, 382, 599], 'title'],
    ['OVERALL GOAL:', [97, 658, 159, 668], 'title'],
    ['• ERA5, satellite and station data', [117, 112, 300, 122], 'text'],
    ['• Compare conditions before, during and after heatwaves', [117, 123, 350, 133], 'text']
  ];
  const previousBlocks = [
    ...labels.map(([text, bbox, type]) => textBlock(text, bbox, type)),
    ...imagePaths.map((imagePath, index) => imageBlock(imagePath, positions[index], 'image'))
  ];
  if (options.longBody) previousBlocks.push(textBlock('Ordinary body paragraph. '.repeat(24), [35, 300, 509, 350]));
  if (options.table) previousBlocks.push({
    type: 'table', bbox: [70, 350, 470, 520], blocks: [{ type: 'table_body', bbox: [70, 350, 470, 520], lines: [] }]
  });
  if (options.independentFigure) previousBlocks.push(captionBlock(
    'Fig. 3. An independent chart on the same source page.', [36, 35, 510, 50]
  ));
  if (options.smallEnvelope) {
    const shrink = node => {
      if (!node || typeof node !== 'object') return;
      if (Array.isArray(node.bbox)) node.bbox = [195, 260, 220, 290];
      for (const line of node.lines || []) {
        if (Array.isArray(line.bbox)) line.bbox = [195, 260, 220, 290];
        for (const span of line.spans || []) if (Array.isArray(span.bbox)) span.bbox = [195, 260, 220, 290];
      }
      for (const child of node.blocks || []) shrink(child);
    };
    previousBlocks.forEach(shrink);
  }

  const flowchartCaption = options.nonWorkflowCaption
    ? 'Fig. 1. Land cover map of the study area.'
    : 'Fig. 1. Flowchart of the methodology for this study.';
  const mapCaption = 'Fig. 2. Land use and land cover map of the study area.';
  const mapPath = 'next-page-map.jpg';
  const nextBlocks = [imageBlock(mapPath, [43, 86, 497, 385], 'image', [
    captionBlock(flowchartCaption, [186, 56, 356, 65]),
    captionBlock(mapCaption, [38, 394, 504, 402])
  ])];
  if (options.tableAfterMap) nextBlocks.push({
    type: 'table', bbox: [40, 440, 500, 600], blocks: [{
      type: 'table_body', bbox: [40, 440, 500, 600],
      lines: [{ bbox: [40, 440, 500, 600], spans: [{ type: 'table', html: '<table><tr><td>Station</td></tr></table>' }] }]
    }]
  });
  const pages = [
    { page_idx: 3, page_size: [544, 742], preproc_blocks: previousBlocks, para_blocks: previousBlocks },
    { page_idx: 4, page_size: [544, 742], preproc_blocks: nextBlocks, para_blocks: nextBlocks }
  ];
  const markdownParts = ['Narrative before the workflow must remain.'];
  for (let index = 0; index < labels.length; index++) {
    const [text] = labels[index];
    markdownParts.push(text.startsWith('STEP') || text === 'METHODOLOGICAL FRAMEWORK' || text === 'OVERALL GOAL:'
      ? `## ${text}` : text);
    if (index < imagePaths.length) markdownParts.push(imageRef(imagePaths[index]));
  }
  for (let index = labels.length; index < imagePaths.length; index++) markdownParts.push(imageRef(imagePaths[index]));
  if (options.interleavedImage) markdownParts.push(imageRef('unmapped-independent-image.jpg'));
  if (options.duplicateCaption) markdownParts.unshift(flowchartCaption);
  markdownParts.push(
    flowchartCaption,
    imageRef(mapPath),
    mapCaption,
    '<table><tr><td>Station</td><td>Period</td></tr></table>',
    'Narrative after the map and table must remain.'
  );
  const markdown = markdownParts.join('\n\n');
  return {
    imagePaths,
    labels: labels.map(([text]) => text),
    flowchartCaption,
    mapCaption,
    mapPath,
    markdown,
    pages,
    assets: [...imagePaths, mapPath, ...(options.interleavedImage ? ['unmapped-independent-image.jpg'] : [])]
      .map(imagePath => asset(imagePath))
  };
}

async function testCrossPageFlowchartRestoresOnlyTheDominantSourceRegion() {
  const fixture = makeCrossPageFlowchartFixture({ tableAfterMap: true });
  const pdfCalls = [];
  const svgCalls = [];
  const crop = Buffer.from('original-pdf-flowchart-region');
  const result = await recoverFigureLayout(
    { markdown: fixture.markdown, images: fixture.assets },
    [layoutPagesEntry(fixture.pages)],
    {
      renderPdfRegion: async request => { pdfCalls.push(request); return crop; },
      renderSvg: async () => { svgCalls.push(true); return { data: Buffer.from('svg reconstruction'), mime: 'image/png' }; }
    }
  );

  const repaired = result.repairedGroups.find(group => group.kind === 'cross-page-flowchart');
  assert.ok(repaired, 'a uniquely captioned workflow occupying the previous page should be restored');
  assert.equal(repaired.page, 3);
  assert.equal(repaired.renderMethod, 'pdf-region');
  assert.equal(pdfCalls.filter(request => request.pageIndex === 3).length, 1,
    'the fragmented source workflow must be restored with one original-PDF ROI');
  const request = pdfCalls.find(item => item.pageIndex === 3);
  assert.deepEqual(request.bbox, [69, 51, 481, 674]);
  assert.deepEqual(request.pageSize, [544, 742]);
  assert.equal(svgCalls.length, 0, 'flowcharts must never be guessed by SVG reconstruction');
  assert.equal(result.images.at(-1).data.toString(), crop.toString());
  assert.equal((result.markdown.match(/Fig\. 1\. Flowchart of the methodology for this study\./g) || []).length, 1);
  assert.ok(result.markdown.includes(fixture.mapCaption), 'the following page map caption must remain');
  assert.ok(result.markdown.includes(imageRef(fixture.mapPath)), 'the following page map image must remain');
  assert.ok(result.markdown.includes('<table><tr><td>Station</td><td>Period</td></tr></table>'),
    'the following page table must remain unchanged');
  assert.ok(result.markdown.includes('Narrative before the workflow must remain.'));
  assert.ok(result.markdown.includes('Narrative after the map and table must remain.'));
  const cropAt = result.markdown.indexOf(`![](${repaired.asset})`);
  const captionAt = result.markdown.indexOf(fixture.flowchartCaption);
  assert.ok(cropAt >= 0 && cropAt < captionAt);
  assert.equal(result.markdown.slice(cropAt + `![](${repaired.asset})`.length, captionAt).trim(), '',
    'OCR labels must not remain duplicated between the restored image and its caption');
  assert.ok(!result.markdown.includes('METHODOLOGICAL FRAMEWORK'));
  assert.ok(!result.markdown.includes('OVERALL GOAL:'));
  assert.deepEqual(result.warnings, []);
}

async function testCrossPageFlowchartFailsClosedForBodyTablesOtherFiguresAndAmbiguousCaptions() {
  const mutations = [
    ['long body text', { longBody: true }],
    ['a table on the candidate page', { table: true }],
    ['an independent prior-page figure caption', { independentFigure: true }],
    ['a non-workflow caption', { nonWorkflowCaption: true }],
    ['a non-dominant visual envelope', { smallEnvelope: true }],
    ['an interleaved unowned image reference', { interleavedImage: true }],
    ['a duplicate Markdown caption occurrence', { duplicateCaption: true }]
  ];
  for (const [reason, options] of mutations) {
    const fixture = makeCrossPageFlowchartFixture(options);
    const calls = [];
    const result = await recoverFigureLayout(
      { markdown: fixture.markdown, images: fixture.assets },
      [layoutPagesEntry(fixture.pages)],
      { renderPdfRegion: async request => { calls.push(request); return Buffer.from('must-not-render'); } }
    );
    assert.equal(result.markdown, fixture.markdown, `${reason} must keep all original Markdown`);
    assert.equal(result.repairedGroups.some(group => group.kind === 'cross-page-flowchart'), false,
      `${reason} must not trigger cross-page flowchart recovery`);
    assert.equal(calls.length, 0, `${reason} must not request an original-PDF crop`);
  }
}

async function testCrossPageFlowchartRequiresSourcePdfAndKeepsOriginalOnFailure() {
  const fixture = makeCrossPageFlowchartFixture();
  let svgCalls = 0;
  const failed = await recoverFigureLayout(
    { markdown: fixture.markdown, images: fixture.assets },
    [layoutPagesEntry(fixture.pages)],
    {
      renderPdfRegion: async () => { throw new Error('source ROI unavailable'); },
      renderSvg: async () => { svgCalls++; return { data: Buffer.from('guessed SVG'), mime: 'image/png' }; }
    }
  );
  assert.equal(failed.markdown, fixture.markdown);
  assert.equal(failed.repairedGroups.some(group => group.kind === 'cross-page-flowchart'), false);
  assert.equal(svgCalls, 0, 'a missing source ROI must never fall back to an invented SVG flowchart');
  assert.ok(failed.warnings.some(warning => warning.includes('source ROI unavailable') && warning.includes('original blocks were kept')));

  let unavailableSvgCalls = 0;
  const unavailable = await recoverFigureLayout(
    { markdown: fixture.markdown, images: fixture.assets },
    [layoutPagesEntry(fixture.pages)],
    { renderSvg: async () => { unavailableSvgCalls++; return { data: Buffer.from('guessed SVG'), mime: 'image/png' }; } }
  );
  assert.equal(unavailable.markdown, fixture.markdown);
  assert.equal(unavailableSvgCalls, 0, 'cross-page flowchart recovery requires an original-PDF callback');
  assert.ok(unavailable.warnings.some(warning => warning.includes('original PDF-region renderer is unavailable')));
}

async function runUnitRegressions() {
  await testFigureCaptionedTableUsesOriginalPdfCrop();

  await testGeometricPanelLabelBeforeImageReferenceIsRemovedLocally();
  await testCrossPageFlowchartRestoresOnlyTheDominantSourceRegion();
  await testCrossPageFlowchartFailsClosedForBodyTablesOtherFiguresAndAmbiguousCaptions();
  await testCrossPageFlowchartRequiresSourcePdfAndKeepsOriginalOnFailure();

  await testThreePanelContinuationKeepsGeometryAndBody();
  await testOrdinaryThreeIndependentFiguresStaySeparate();

  await testNestedCropDeduplication();
  await testDeduplicatedCropDoesNotCreateMissingReferenceWarning();
  await testNestedCropPreservesBodyMath();
  await testPdfRegionUsesTightImageAndPanelLabelBounds();
  await testDenseGridUsesCaptionHorizontalFrameOnly();
  await testEscapedCaptionMapsToItsOwnFigureNumber();
  await testCaptionFallbackRejectsWrongFigureNumber();
  await testCancelledPdfRegionDoesNotStartSvgFallback();
  await testPdfRegionFailureWarnsWhenSvgFallbackSucceeds();
  await testRealMissingMarkdownReferenceStillWarns();
  await testDenseTextAndImagesPreserveNearbyContent();
  await testSixPanelsKeepLabelsBodyAndRepeatedExternalAsset();
  await testMixedSpanPanelGridUsesOneOriginalPdfRegion();
  await testMixedSpanRejectsOrdinaryThreeFigureRowAndInterleavedBody();
  await testMixedChartAndMapPanelsWithoutBodyBarrier();
  await testIndependentFiguresAreNotGrouped();
  await testMissingMetadataAndAssetsPreserveOriginal();

  console.log('Figure layout regressions passed: captioned figure tables, local panel labels, crop deduplication, tight PDF ROIs, cancellation, dense OCR, missing references, mixed six panels, pagination, and safe fallbacks.');
}

runUnitRegressions().catch(error => { console.error(error); process.exitCode = 1; });
