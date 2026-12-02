'use strict';

const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const { app, BrowserWindow } = require('electron');
const { imageSize } = require('image-size');
const { assertVisionCapability, translatePdf } = require('../src/main/core/multimodal');
const { reassemble } = require('../src/main/core/chunker');

const outputDir = require('./test-output')('multimodal');
const fixturePath = path.join(outputDir, 'synthetic-multimodal.pdf');
const originalRandomInt = crypto.randomInt;
const api = { baseUrl: 'https://api.xiaomimimo.com/v1', apiKey: 'test-only-secret', model: 'mimo-v2.6-flash', thinking: 'off', targetLang: 'zh' };
let responseMode = 'success';
let truncatedChallenges = 0;
let pageTruncationPending = true;
const requests = [];

function pdfString(value) {
  return String(value).replace(/\\/g, '\\\\').replace(/\(/g, '\\(').replace(/\)/g, '\\)');
}

function createSyntheticPdf() {
  const content = [
    'BT /F1 18 Tf 72 744 Td (' + pdfString('Impact of rainfall on habitat') + ') Tj',
    '0 -36 Td (' + pdfString('The study observed 12 plots with p < 0.05.') + ') Tj',
    '0 -36 Td (' + pdfString('Table 1. Observation counts') + ') Tj',
    '0 -36 Td (' + pdfString('Group    Count') + ') Tj',
    '0 -25 Td (' + pdfString('Control    360 observations') + ') Tj',
    '0 -36 Td (' + pdfString('Figure 1. Sampling locations') + ') Tj ET',
    'BT /F1 10 Tf 72 440 Td (' + pdfString('Region    Total') + ') Tj 0 -24 Td (' + pdfString('North') + ') Tj ET',
    'q 0.15 0.42 0.72 rg 360 430 180 90 re f Q',
    'BT /F1 10 Tf 370 495 Td (' + pdfString('(a) Control') + ') Tj ET',
    'BT /F1 10 Tf 450 455 Td (' + pdfString('(b) Proposed') + ') Tj ET'
  ].join('\n');
  const objects = [
    '<< /Type /Catalog /Pages 2 0 R >>',
    '<< /Type /Pages /Kids [3 0 R] /Count 1 >>',
    '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Resources << /Font << /F1 5 0 R >> >> /Contents 4 0 R >>',
    `<< /Length ${Buffer.byteLength(content, 'ascii')} >>\nstream\n${content}\nendstream`,
    '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>'
  ];
  let body = '%PDF-1.4\n';
  const offsets = [0];
  for (let i = 0; i < objects.length; i += 1) {
    offsets.push(Buffer.byteLength(body, 'ascii'));
    body += `${i + 1} 0 obj\n${objects[i]}\nendobj\n`;
  }
  const xrefOffset = Buffer.byteLength(body, 'ascii');
  body += `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n`;
  for (const offset of offsets.slice(1)) body += `${String(offset).padStart(10, '0')} 00000 n \n`;
  body += `trailer\n<< /Size ${objects.length + 1} /Root 1 0 R >>\nstartxref\n${xrefOffset}\n%%EOF\n`;
  return Buffer.from(body, 'ascii');
}

function mockPageResponse() {
  return {
    pageNumber: 1,
    pageComplete: true,
    blocks: [
      { type: 'heading', source: 'Impact of rainfall on habitat', translated: '降雨对栖息地的影响', bbox: [80, 35, 920, 95], layout: { order: 0, headingLevel: 1 } },
      { type: 'paragraph', source: 'The study observed 12 plots with p < 0.05.', translated: '研究观察了 12 个样地，p < 0.05。', bbox: [80, 95, 920, 150], layout: { order: 1 } },
      { type: 'caption', source: 'Table 1. Observation counts', translated: '表 1. 观测数', bbox: [80, 145, 450, 165], layout: { order: 2, captionOf: 'table-1' } },
      { type: 'table', source: '| Group | Count |\n| --- | --- |\n| Control | 360 observations |', translated: '| 组别 | 数量 |\n| --- | --- |\n| 对照组 | 360个观测值 |', bbox: [80, 165, 450, 250], layout: { order: 3, groupId: 'table-1' } },
      { type: 'caption', source: 'Figure 1. Sampling locations', translated: '图 1. 采样位置', bbox: [100, 200, 700, 235], layout: { order: 4, groupId: 'figure-1', captionOf: 'figure-1' } },
      { type: 'figure', source: '', translated: '', bbox: [550, 275, 720, 400], layout: { order: 5, groupId: 'figure-1' } },
      { type: 'figure', source: '', translated: '', bbox: [720, 275, 900, 440], layout: { order: 6, groupId: 'figure-1' } },
      { type: 'table', source: '<table><tr><th rowspan="2">Region</th><th>Total</th></tr><tr><td>North</td></tr></table>', translated: '<table><tr><th rowspan="2">区域</th><th>总计</th></tr><tr><td>北部</td></tr></table>', bbox: [80, 400, 500, 510], layout: { order: 7, groupId: 'merged-table-1' } }
    ]
  };
}

function isChallengeRequest(request) {
  return request.messages.some(message => {
    const content = message.content;
    const text = Array.isArray(content)
      ? content.filter(part => part.type === 'text').map(part => part.text).join('\n')
      : String(content || '');
    return text.includes('eight digit code shown in the image');
  });
}

function installFetchMock() {
  global.fetch = async (_url, options) => {
    const request = JSON.parse(options.body);
    requests.push(request);
    const messages = request.messages || [];
    const prompt = messages.flatMap(message => Array.isArray(message.content)
      ? message.content.filter(part => part.type === 'text').map(part => part.text)
      : [String(message.content || '')]).join('\n');
    const imageParts = messages.flatMap(message => Array.isArray(message.content) ? message.content : [])
      .filter(part => part.type === 'image_url' && /^data:image\/png;base64,/.test(part.image_url?.url || ''));
    assert.ok(imageParts.length === 1, 'each mocked request must carry exactly one local PNG image');
    assert.ok(!prompt.includes('31415926'), 'the challenge answer must not appear in prompt text');
    let content;
    let responseFields = {};
    if (/eight digit code shown in the image/i.test(prompt)) {
      if (responseMode === 'explicit-unsupported') {
        return { ok: false, status: 422, text: async () => JSON.stringify({ error: { message: 'This model does not support image input.' } }) };
      }
      if (responseMode === 'auth401') {
        return { ok: false, status: 401, text: async () => JSON.stringify({ error: { message: 'Invalid API key' } }) };
      }
      if (responseMode === 'payment-required') {
        return { ok: false, status: 402, text: async () => JSON.stringify({ error: { message: 'Insufficient balance for image input' } }) };
      }
      if (responseMode === 'format-error') {
        return { ok: false, status: 400, text: async () => JSON.stringify({ error: { message: 'Invalid image_url format: expected image/png or image/jpeg' } }) };
      }
      if (responseMode === 'network-error') throw new Error('mock network unavailable');
      if (responseMode === 'truncated-once' && truncatedChallenges++ === 0) {
        content = '';
        responseFields = { finishReason: 'length', usage: { completion_tokens: 128, reasoning_tokens: 33 } };
      } else {
        content = responseMode === 'fail' ? '00000000' : '31415926';
      }
    } else {
      assert.match(prompt, /PDF\.js native text layer/i);
      if (pageTruncationPending) {
        pageTruncationPending = false;
        content = '';
        responseFields = { finish_reason: 'length', usage: { completion_tokens: 12000 } };
      } else {
        let page = mockPageResponse();
        if (request.model === 'mimo-whole-page') {
          page = { pageNumber: 1, pageComplete: true, blocks: [{ type: 'figure', source: '', translated: '', bbox: [0, 0, 1000, 1000], layout: { order: 0 } }] };
        } else if (request.model === 'mimo-large-crop-complete') {
          page = {
            ...page,
            blocks: [
              ...page.blocks,
              { type: 'figure', source: '', translated: '', bbox: [0, 0, 1000, 850], layout: { order: 8 } },
              { type: 'paragraph', source: '(a) Control', translated: '(a) 对照', bbox: [600, 285, 700, 305], layout: { order: 9 } },
              { type: 'paragraph', source: '(b) Proposed', translated: '(b) 提出方案', bbox: [735, 335, 850, 355], layout: { order: 10 } }
            ]
          };
        }
        const fenced = `\`\`\`json\n${JSON.stringify(page)}\n\`\`\``;
        content = request.model === 'mimo-prose' ? `Page transcription follows:\n${fenced}` : fenced;
      }
    }
    return {
      ok: true,
      status: 200,
      text: async () => JSON.stringify({ ...responseFields, choices: [{ message: { content } }] })
    };
  };
}

fs.mkdirSync(outputDir, { recursive: true });
app.setPath('userData', path.join(outputDir, 'electron-data'));
app.disableHardwareAcceleration();
app.on('window-all-closed', () => {});
crypto.randomInt = () => 31415926;
installFetchMock();

app.whenReady().then(async () => {
  const initialWindows = BrowserWindow.getAllWindows().length;
  try {
    fs.writeFileSync(fixturePath, createSyntheticPdf());
    await assert.rejects(
      assertVisionCapability({ ...api, baseUrl: 'https://open.bigmodel.cn/api/paas/v4', model: 'glm-4-flash' }),
      error => error?.kind === 'unsupported_multimodal'
    );

    responseMode = 'fail';
    await assert.rejects(
      assertVisionCapability({ ...api, model: 'glm-4-flash' }),
      error => error?.kind === 'vision_unverified'
    );
    responseMode = 'explicit-unsupported';
    await assert.rejects(
      assertVisionCapability({ ...api, model: 'qwen-text-unknown' }),
      error => error?.kind === 'unsupported_multimodal' && /该模型\/当前API不支持多模态图片输入/.test(error.message)
    );
    responseMode = 'auth401';
    responseMode = 'success';
    await assertVisionCapability({ ...api, model: 'CaseSensitiveVision' });
    responseMode = 'explicit-unsupported';
    await assert.rejects(assertVisionCapability({ ...api, model: 'casesensitivevision' }),
      error => error?.kind === 'unsupported_multimodal', 'case-sensitive model names must not share a capability result');
    responseMode = 'auth401';
    await assert.rejects(
      assertVisionCapability({ ...api, model: 'auth-error-model' }),
      error => error?.kind === 'vision_unverified'
    );
    responseMode = 'payment-required';
    await assert.rejects(
      assertVisionCapability({ ...api, model: 'paid-vision-model' }),
      error => error?.kind === 'insufficient_quota'
        && /HTTP 402/.test(error.message)
        && /Insufficient balance for image input/.test(error.message)
    );
    responseMode = 'success';
    await assertVisionCapability({ ...api, model: 'paid-vision-model' });
    responseMode = 'network-error';
    await assert.rejects(
      assertVisionCapability({ ...api, model: 'network-error-model' }),
      error => error?.kind === 'vision_unverified'
    );
    responseMode = 'format-error';
    await assert.rejects(
      assertVisionCapability({ ...api, model: 'format-error-model' }),
      error => error?.kind === 'vision_unverified'
    );
    responseMode = 'truncated-once';
    truncatedChallenges = 0;
    const start = requests.length;
    await assertVisionCapability(api);
    const challengeAttempts = requests.slice(start).filter(isChallengeRequest);
    assert.equal(challengeAttempts.length, 2, 'a length-truncated visual challenge should retry once');
    assert.equal(challengeAttempts[0].max_tokens, 128);
    assert.equal(challengeAttempts[1].max_tokens, 512);
    for (const request of challengeAttempts) assert.deepEqual(request.thinking, { type: 'disabled' });
    const challengeCalls = requests.filter(isChallengeRequest).length;
    responseMode = 'success';
    await assertVisionCapability(api);
    assert.equal(requests.filter(isChallengeRequest).length, challengeCalls,
    'verified capability should use the in-memory TTL cache');

    const progressEvents = [];
    const checkpointDir = path.join(outputDir, `checkpoints-${process.pid}`);
    const result = await translatePdf({
      pdfPath: fixturePath,
      workDir: outputDir,
      translateConfig: api,
      checkpointDir,
      onProgress: event => progressEvents.push(event)
    });
    const translatedMarkdown = reassemble(result.segments, result.translations);
    assert.equal(result.parsed.meta.pageCount, 1);
    assert.equal(result.parsed.meta.blockCount, 8);
    assert.equal(result.parsed.images.length, 3);
    assert.ok(Array.isArray(result.parsed.meta.qualityWarnings));
    assert.equal(result.parsed.meta.timingsMs.parse, 0);
    assert.ok(result.parsed.meta.timingsMs.translate > 0);
    const firstTranslate = progressEvents.findIndex(event => event.stage === 'translate');
    assert.ok(firstTranslate >= 0 && progressEvents.slice(firstTranslate).every(event => event.stage === 'translate'),
      'progress must not return to parse after page translation begins');
    const translatePercentages = progressEvents.slice(firstTranslate).map(event => event.percent);
    assert.ok(translatePercentages.every((value, index) => index === 0 || value >= translatePercentages[index - 1]),
      'multimodal page progress must be monotonic');
    assert.ok(result.parsed.meta.pages[0].nativeText.visualCoveredTextItems >= 2,
      'native text inside PDF figure crops is preserved as pixels rather than required as body text');
    const pageAttempts = requests.filter(request => !isChallengeRequest(request));
    assert.equal(pageAttempts.length, 2, 'a length-truncated page response should retry once with a larger budget');
    assert.equal(pageAttempts[0].max_tokens, 12000);
    assert.equal(pageAttempts[1].max_tokens, 24000);
    for (const request of pageAttempts) assert.deepEqual(request.thinking, { type: 'disabled' }, 'pagewise translation should follow the selected model thinking setting');
    const cachedRequests = requests.length;
    await translatePdf({ pdfPath: fixturePath, workDir: outputDir, translateConfig: api, checkpointDir });
    assert.equal(requests.length, cachedRequests, 'validated page checkpoints avoid another model request');
    await translatePdf({ pdfPath: fixturePath, workDir: outputDir, translateConfig: api, checkpointDir, useCache: false });
    assert.ok(requests.length > cachedRequests, 'explicit retranslation bypasses page checkpoints');
    assert.match(translatedMarkdown, /降雨对栖息地的影响/);
    assert.match(translatedMarkdown, /研究观察了 12 个样地，p < 0\.05。/);
    assert.ok(translatedMarkdown.indexOf('表 1. 观测数') < translatedMarkdown.indexOf('| 组别 | 数量 |'),
      'a table caption must precede its header rows');
    assert.match(translatedMarkdown, /\| 对照组 \| 360个观测值 \|/);
    assert.match(translatedMarkdown, /<table><tbody><tr><th rowspan="2">区域<\/th>/);
    assert.ok(result.parsed.meta.qualityWarnings.some(warning => /合并单元格表格/.test(warning)));
    const captionIndex = translatedMarkdown.indexOf('图 1. 采样位置');
    assert.ok(translatedMarkdown.indexOf('multimodal-figure-p0001-b005.png') < captionIndex &&
      translatedMarkdown.indexOf('multimodal-figure-p0001-b006.png') < captionIndex,
    'captionOf must keep every panel together before the shared caption');
    const cropped = result.parsed.images.find(image => image.name.includes('multimodal-figure'))?.data;
    assert.ok(cropped, 'figure panels must remain original-PDF crops');
    const cropSize = imageSize(cropped);
    assert.ok(cropSize.width > 0 && cropSize.height > 0 && cropSize.width < 960 && cropSize.height < 2400,
      'figure block must be a real cropped PDF page region');
    assert.ok(result.parsed.images.some(image => image.name.includes('multimodal-table')),
      'merged tables must retain an original-PDF crop beside the translated table');
    for (const image of result.parsed.images) fs.writeFileSync(path.join(outputDir, image.name), image.data);
    fs.writeFileSync(path.join(outputDir, 'translated.md'), translatedMarkdown, 'utf8');

    await assert.rejects(
      translatePdf({ pdfPath: fixturePath, workDir: outputDir, translateConfig: { ...api, model: 'mimo-prose' } }),
      error => /模型响应异常或已截断/.test(error?.message || '')
    );
    await assert.rejects(
      translatePdf({ pdfPath: fixturePath, workDir: outputDir, translateConfig: { ...api, model: 'mimo-whole-page' } }),
      error => /未覆盖 PDF 原生文本/.test(error?.message || '')
    );
    const largeCropResult = await translatePdf({
      pdfPath: fixturePath,
      workDir: outputDir,
      translateConfig: { ...api, model: 'mimo-large-crop-complete' }
    });
    assert.ok(largeCropResult.parsed.meta.qualityWarnings.some(warning => /覆盖超过82%/.test(warning)),
      'a legitimate large visual crop should be preserved with a warning instead of failing the page');

    const report = {
      status: 'ok',
      fixture: path.basename(fixturePath),
      pages: result.parsed.meta.pageCount,
      blocks: result.parsed.meta.blockCount,
      crops: result.parsed.images.map(image => ({ name: image.name, ...imageSize(image.data), bytes: image.data.length })),
      mockedRequests: requests.length,
      challengePromptExcludedAnswer: true,
      capabilityCacheHit: true
    };
    fs.writeFileSync(path.join(outputDir, 'report.json'), JSON.stringify(report, null, 2), 'utf8');
    assert.equal(BrowserWindow.getAllWindows().length, initialWindows, 'all hidden PDF and Canvas windows must be disposed');
    console.log(`multimodal-regression: ${JSON.stringify(report)}`);
  } catch (error) {
    const report = { status: 'failed', error: error.message || String(error) };
    fs.writeFileSync(path.join(outputDir, 'report.json'), JSON.stringify(report, null, 2), 'utf8');
    console.error(`multimodal-regression: ${error.stack || report.error}`);
    process.exitCode = 1;
  } finally {
    crypto.randomInt = originalRandomInt;
    app.quit();
  }
}).catch(error => {
  crypto.randomInt = originalRandomInt;
  console.error(`multimodal-regression: ${error.message || error}`);
  process.exitCode = 1;
  app.quit();
});
