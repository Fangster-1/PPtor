'use strict';

const { app, BrowserWindow } = require('electron');
const fs = require('node:fs');
const path = require('node:path');
const assert = require('node:assert/strict');
const { createPdfRegionRenderer } = require('../src/main/core/pdf-region');
const { createCancelSignal } = require('../src/main/core/async');
const fixture = path.join(__dirname, 'fixtures', 'multimodal-synthetic-two-page.pdf');
const output = require('./test-output')('pdf-region');
fs.mkdirSync(output, { recursive: true });
app.setPath('userData', path.join(output, 'electron-data'));
app.disableHardwareAcceleration();
app.on('window-all-closed', () => {});

function pngSize(data) {
  assert.equal(data.subarray(0, 8).toString('hex'), '89504e470d0a1a0a');
  return [data.readUInt32BE(16), data.readUInt32BE(20)];
}

app.whenReady().then(async () => {
  const initialWindows = BrowserWindow.getAllWindows().length;
  const signal = createCancelSignal();
  const cancelled = createPdfRegionRenderer(fixture, { signal });
  signal.cancel();
  await assert.rejects(cancelled.inspect(), error => error.cancelled);
  await cancelled.dispose();
  assert.equal(BrowserWindow.getAllWindows().length, initialWindows);

  const renderer = createPdfRegionRenderer(fixture);
  const samples = [];
  try {
    const document = await renderer.inspect();
    assert.equal(document.pageCount, 2);
    for (const page of document.pages) {
      const [width, height] = page.pageSize;
      const bounds = [[0, 0, width, height], [0, 0, width / 2, height / 2], [width / 3, height / 3, width, height]];
      for (const [index, bbox] of bounds.entries()) {
        const image = await renderer.render({ pageIndex: page.pageIndex, bbox, pageSize: page.pageSize });
        const size = pngSize(image);
        assert.ok(Math.max(...size) <= 2400);
        assert.ok(Math.abs(size[0] / size[1] - (bbox[2] - bbox[0]) / (bbox[3] - bbox[1])) < 0.02);
        fs.writeFileSync(path.join(output, `page-${page.pageIndex + 1}-crop-${index}.png`), image);
        samples.push({ page: page.pageIndex + 1, bbox, size });
      }
      assert.equal(renderer.stats().pageRenderCount, page.pageIndex + 1, 'three crops reuse one page render');
    }
    fs.writeFileSync(path.join(output, 'report.json'), JSON.stringify({ ok: true, samples, ...renderer.stats() }, null, 2));
    console.log('PDF region passed: 2 pages, 6 crops, 2 page renders, cancellation and window disposal.');
  } finally {
    await renderer.dispose();
    assert.equal(BrowserWindow.getAllWindows().length, initialWindows);
  }
}).then(() => app.exit(0)).catch(error => { console.error(error); app.exit(1); });
