'use strict';

const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVQIHWP4z8DwHwAFgAI/ScL7jQAAAABJRU5ErkJggg==', 'base64');
const textBlock = (text, bbox, type = 'text') => ({ type, bbox,
  lines: [{ bbox, spans: [{ type: 'text', content: text, bbox }] }] });

function fixture({ nested = false, panels = 4, bodyBarrier = false, tableBarrier = false, incompleteCaption = false, independent = false } = {}) {
  const boxes = panels === 5
    ? [[50, 120, 200, 280], [220, 120, 370, 280], [390, 120, 540, 280], [50, 310, 200, 470], [220, 310, 370, 470]]
    : panels === 3
    ? [[50, 120, 200, 280], [220, 120, 370, 280], [390, 120, 540, 280]]
    : [[50, 120, 280, 280], [310, 120, 540, 280], [50, 310, 280, 470], [310, 310, 540, 470]];
  const bottom = panels === 3 ? 280 : 470;
  const caption = incompleteCaption ? 'Fig. 1. Only panels (a) and (b) are described.'
    : `Fig. 1. Response of the model in panels (a)–(${String.fromCharCode(96 + panels)}).`;
  const names = boxes.map((_box, i) => `images/panel-${i}.png`);
  const blocks = boxes.map((bbox, i) => ({ type: 'image', bbox,
    blocks: [{ type: 'image_body', bbox,
      lines: [{ bbox, spans: [{ type: 'image', image_path: names[i], bbox }] }] },
    textBlock(`(${String.fromCharCode(97 + i)})`, [bbox[0] + 4, bbox[1] + 4, bbox[0] + 22, bbox[1] + 16], 'image_caption')] }));
  const layoutBlocks = nested ? [{ type: 'image', bbox: [50, 120, 540, bottom + 36],
    blocks: [...blocks, textBlock(caption, [50, bottom + 12, 540, bottom + 36], 'image_caption')] }]
    : [...blocks, textBlock(caption, [50, bottom + 12, 540, bottom + 36], 'image_caption')];
  if (bodyBarrier) layoutBlocks.push(textBlock('An unrelated paragraph between panel rows must remain separate.', [50, 285, 540, 305]));
  if (tableBarrier) layoutBlocks.push({ type: 'table', bbox: [50, 285, 540, 305], blocks: [] });
  if (independent) layoutBlocks.push(textBlock('Fig. 2. A separate result belongs to the top row.', [50, 283, 540, 305], 'image_caption'));
  const markdown = ['Body before the figure must remain.', ...names.map((name, i) =>
    `![](${name})\n\n(${String.fromCharCode(97 + i)})`), caption,
  '中文正文边界：图后的内容不能被裁进组图，也不能丢失。',
  '| Variable | Value |\n| --- | --- |\n| $x_i$ | 12.5 |',
  '$$E = mc^2$$', 'Closing body sentence remains.'].join('\n\n');
  const page = { page_idx: 0, page_size: [600, 800], preproc_blocks: layoutBlocks, para_blocks: layoutBlocks };
  return { markdown, images: names.map(name => ({ name, data: PNG, mime: 'image/png' })), meta: {},
    entries: [{ name: 'layout.json', data: Buffer.from(JSON.stringify({ pdf_info: [page] })) }], boxes, caption };
}


module.exports = { fixture, PNG };
