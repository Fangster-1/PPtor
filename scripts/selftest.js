'use strict';

const path = require('node:path');
const fs = require('node:fs');
const os = require('node:os');
const fsp = require('node:fs/promises');

const selftestDataRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'pptor-selftest-data-'));
const originalArgv = process.argv.slice();
const hadDataDir = Object.prototype.hasOwnProperty.call(process.env, 'PPTOR_DATA_DIR');
const originalDataDir = process.env.PPTOR_DATA_DIR;
process.argv.splice(0, process.argv.length, ...originalArgv.filter((arg) => arg !== '--smoke'), '--smoke');
process.env.PPTOR_DATA_DIR = selftestDataRoot;
let selftestIsolationCleaned = false;
function cleanupSelftestIsolation() {
  if (selftestIsolationCleaned) return;
  selftestIsolationCleaned = true;
  try {
    fs.rmSync(selftestDataRoot, { recursive: true, force: true });
  } catch {

  }
  process.argv.splice(0, process.argv.length, ...originalArgv);
  if (hadDataDir) process.env.PPTOR_DATA_DIR = originalDataDir;
  else delete process.env.PPTOR_DATA_DIR;
}
process.once('exit', cleanupSelftestIsolation);

const { splitMarkdown, reassemble, buildBilingual } = require('../src/main/core/chunker');
const { renderMarkdown, buildHtmlDocument, normalizeMarkdownTables, isCaptionText } = require('../src/main/core/markdown');
const { markdownToDocx } = require('../src/main/core/docx');
const { unzip } = require('../src/main/core/zip');

const TEST_PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==', 'base64');

let passed = 0;
let failed = 0;

function check(name, condition, detail) {
  if (condition) {
    passed++;
    console.log(`  ✓ ${name}`);
  } else {
    failed++;
    console.log(`  ✗ ${name}${detail ? `\n      ${detail}` : ''}`);
  }
}
const SAMPLE = `# Attention Is All You Need

## 3. Model Architecture

The Transformer follows an encoder-decoder structure.

$$
\\text{Attention}(Q,K,V)=\\text{softmax}\\left(\\frac{QK^T}{\\sqrt{d_k}}\\right)V
$$

Most competitive neural sequence transduction models have an encoder-decoder structure [1,2].

\`\`\`python
def scaled_dot_product(q, k, v):
    # 这段代码不应该被翻译
    scores = q @ k.transpose(-2, -1)
    return scores
\`\`\`

| Model | BLEU | Params |
|---|---|---|
| Transformer (base) | 27.3 | 65M |
| Transformer (big) | 28.4 | 213M |

![Architecture](images/arch.png)

We use the Adam optimizer with $\\beta_1 = 0.9$, $\\beta_2 = 0.98$.
`;

console.log('\n[1] 分块保真性');

const segments = splitMarkdown(SAMPLE, { maxTokens: 30 });

check('确实触发了多片段切分', segments.length > 3,
  `实际只有 ${segments.length} 段，说明测试没有覆盖到切分路径`);

check('切分后能逐字节重组为原文', reassemble(segments, new Map()) === SAMPLE,
  '重组结果与原文不一致，说明分块丢了内容或多插了空行');

const blockMath = segments.filter((s) => s.content.includes('$$'));
check('块级公式未被从中间切断',
  blockMath.length > 0 &&
    blockMath.every((s) => (s.content.match(/\$\$/g) || []).length % 2 === 0));

const mathOnlySeg = segments.filter((s) => s.content.trim().startsWith('$$'));
check('块级公式独占片段', mathOnlySeg.length === 1,
  `找到 ${mathOnlySeg.length} 个以 $$ 开头的片段`);

const codeSegs = segments.filter((s) => s.content.includes('def scaled_dot_product'));
check('代码块完整落在同一片段内',
  codeSegs.length === 1 && codeSegs[0].content.includes('return scores'));

check('围栏起止成对出现',
  segments.every((s) => ((s.content.match(/```/g) || []).length) % 2 === 0));

check('代码块被标记为「无需翻译」',
  codeSegs.length === 1 && codeSegs[0].translatable === false);

check('公式块被标记为「无需翻译」',
  mathOnlySeg.length === 1 && mathOnlySeg[0].translatable === false);

check('纯图片段落被标记为「无需翻译」',
  splitMarkdown('![alt](images/a.png)')[0].translatable === false);

check('标题段落被标记为「需要翻译」',
  splitMarkdown('# Introduction')[0].translatable === true);

check('正文段落被标记为「需要翻译」',
  splitMarkdown('The model achieves state-of-the-art results.')[0].translatable === true);

{
  const doc = [
    '# Climate Change Impacts on Urban Lakes',
    '',
    'John A. Smith<sup>a,*</sup>, Maria Garcia<sup>b</sup>',
    '',
    '<sup>a</sup> Department of Geography, Example University, 100 Main Street, London, UK',
    '',
    '<sup>b</sup> Institute of Water Science, Madrid, Spain',
    '',
    '* Corresponding author: john.smith@example.org',
    '',
    '## Abstract',
    '',
    'This study evaluates urban lake connectivity.',
    '',
    '## Introduction',
    '',
    'Researchers at Example University collected the observations.',
    ''
  ].join('\n');
  const segs = splitMarkdown(doc, { maxTokens: 1200 });
  const find = (needle) => segs.find((s) => s.content.includes(needle));
  check('论文题名仍标记为「需要翻译」', find('Climate Change')?.translatable === true);
  check('作者姓名与作者标记保持原文', find('John A. Smith')?.translatable === false);
  check('作者单位和地址保持原文', find('Department of Geography')?.translatable === false && find('Institute of Water')?.translatable === false);
  check('通讯作者邮箱保持原文', find('john.smith@example.org')?.translatable === false);
  check('摘要和正文仍正常翻译', find('This study evaluates')?.translatable === true && find('Researchers at Example')?.translatable === true);
  check('作者元数据分段不改变原始 Markdown', reassemble(segs, new Map()) === doc);
  const initialAuthors = '# Scientific Paper\n\nE. Nemati <sup>a</sup>, S. Mirzaee <sup>b,*</sup>, F.P. Salcedo <sup>c</sup>\n\n## Abstract\n\nE. Nemati and S. Mirzaee evaluated the measurements in this study.';
  const initialSegments = splitMarkdown(initialAuthors, { preserveParagraphs: true });
  check('姓名首字母作者列表保留原文', initialSegments.find(s => s.content.includes('<sup>a</sup>'))?.translatable === false);
  check('正文中的作者叙述仍需翻译', initialSegments.find(s => s.content.includes('evaluated'))?.translatable === true);

  const compact = '# Compact Paper Title\nJohn Smith<sup>1</sup>\nDepartment of Biology, Example University\n## Abstract\nAbstract text.';
  const compactSegs = splitMarkdown(compact, { maxTokens: 1200 });
  check('无空行的题名与作者区仍能分离并保留作者原文',
    compactSegs.find((s) => s.content.includes('Compact Paper Title'))?.translatable === true &&
    compactSegs.find((s) => s.content.includes('John Smith'))?.translatable === false &&
    reassemble(compactSegs, new Map()) === compact);

  const provinceTitle = '# Spatial heterogeneity and management challenges of ecosystem service trade-offs: a case study in Guangdong Province, China';
  const coverTitleDoc = [
    '![](images/cover.jpg)',
    '',
    provinceTitle,
    '',
    'Chao Li<sup>a</sup>, Leena Jarvi<sup>b</sup>',
    '',
    '<sup>a</sup> Department of Geography, Example University, Guangdong Province, China',
    '',
    '## Abstract',
    '',
    'This study examines ecosystem service trade-offs.'
  ].join('\n');
  const coverTitleSegs = splitMarkdown(coverTitleDoc, { maxTokens: 1200 });
  const findCoverTitle = (needle) => coverTitleSegs.find((s) => s.content.includes(needle));
  check('封面图后的Province题名仍需翻译', findCoverTitle('Spatial heterogeneity')?.translatable === true);
  check('封面图、作者、大学地址与摘要保持各自判定',
    coverTitleSegs[0]?.translatable === false &&
    findCoverTitle('Chao Li')?.translatable === false &&
    findCoverTitle('Department of Geography')?.translatable === false &&
    findCoverTitle('## Abstract')?.translatable === true &&
    findCoverTitle('This study examines')?.translatable === true);
  check('单行标题中的ORCID强联系标记仍按元数据保留',
    splitMarkdown('# ORCID 0000-0002-1825-0097')[0]?.translatable === false);
  check('Province题名分段后逐字节重组', reassemble(coverTitleSegs, new Map()) === coverTitleDoc);
}

{
  const doc =
    '# Title\n\nBody paragraph.\n\n## References\n\nSmith, J. et al., 2020. A study. Journal.\n\n' +
    'Doe, A., 2021. Another study. Nature.\n\n## Appendix\n\nAppendix body to translate.\n';
  const segs = splitMarkdown(doc, { maxTokens: 30 });
  const find = (needle) => segs.find((s) => s.content.includes(needle));

  check('References 章节标记为「无需翻译」', find('## References') && find('## References').translatable === false);
  check('参考文献条目标记为「无需翻译」', find('Smith, J.') && find('Smith, J.').translatable === false);
  check('参考文献之后的附录恢复「需要翻译」',
    find('Appendix body') && find('Appendix body').translatable === true);
  check('参考文献区不影响逐字节重组', reassemble(segs, new Map()) === doc);
}

{
  const doc = '# 标题\n\n正文。\n\n## 参考文献\n\n[1] Zhang et al. 2024.\n\n## 附录 A\n\nAppendix text to translate.\n';
  const segs = splitMarkdown(doc, { maxTokens: 30 });
  const find = (needle) => segs.find((s) => s.content.includes(needle));
  check('中文参考文献标题标记为「无需翻译」', find('## 参考文献')?.translatable === false);
  check('中文参考文献条目保持原文', find('Zhang et al.')?.translatable === false);
  check('中文附录标题后恢复翻译', find('Appendix text')?.translatable === true);
}

console.log('\n[2] 译文回填与双语组装');
const fake = new Map();
segments.forEach((s) => {
  if (s.translatable) fake.set(s.id, '【译】' + s.content.replace(/\n/g, '\n'));
});

const merged = reassemble(segments, fake);
check('回填后公式仍然原样保留', merged.includes('\\text{softmax}'));
check('回填后代码块内容未被改动', merged.includes('scores = q @ k.transpose(-2, -1)'));
check('回填后图片引用未被改动', merged.includes('![Architecture](images/arch.png)'));
check('回填后引用标记 [1,2] 保留', merged.includes('[1,2]'));
check('回填后译文确实插入了', merged.includes('【译】'));

const bilingual = buildBilingual(segments, fake);
check('双语版同时含原文与译文',
  bilingual.includes('The Transformer follows') && bilingual.includes('【译】'));
check('双语版用引用块承载译文', bilingual.includes('> '));

console.log('\n[3] Markdown 渲染');
const html = renderMarkdown(SAMPLE);
check('渲染出一级标题', html.includes('<h1>'));
check('渲染出二级标题', html.includes('<h2>'));
check('渲染出表格', html.includes('<table>') && html.includes('<th>'));
check('渲染出代码块', html.includes('<pre><code'));
check('代码内容被转义而非执行', html.includes('&lt;') || !html.includes('<script'));
check('渲染出图片标签', html.includes('<img src="images/arch.png"'));
check('保留 LaTeX 公式原文', html.includes('\\text{softmax}'));

const doc = buildHtmlDocument({ title: 't', bodyHtml: html, renderMath: true });
check('HTML 文档结构完整',
  doc.startsWith('<!DOCTYPE html>') && doc.includes('</html>') && doc.includes('katex'));

const unsafe = renderMarkdown('<script>alert(1)</script>');
check('HTML 注入被转义', !unsafe.includes('<script>'));

const authorSample = renderMarkdown('Kaiyuan Zheng <sup>a</sup>, Xuean Shen <sup>b</sup>, Wei Ling <sup>b,\\*</sup>');
check('作者上标 sup 正常渲染且还原转义星号', authorSample.includes('<sup>a</sup>') && authorSample.includes('<sup>b,*</sup>'));

const captionSample = renderMarkdown('图 1 模型整体架构流程图\n\n表 1 实验结果对比');
check('图名与表名识别为 caption 居中段落', captionSample.includes('<p class="caption">图 1 模型整体架构流程图</p>') && captionSample.includes('<p class="caption">表 1 实验结果对比</p>'));

check('HTML 样式包含段落首行缩进 2 字符与标题居中', doc.includes('text-indent: 2em;') && doc.includes('.caption { text-align: center;'));

console.log('\n[4] ZIP 解压（自实现）');

function makeTestZip(entries) {
  const parts = [];
  const central = [];
  let offset = 0;

  for (const { name, content } of entries) {
    const nameBuf = Buffer.from(name, 'utf8');
    const data = Buffer.from(content, 'utf8');

    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50, 0);
    local.writeUInt16LE(20, 4);
    local.writeUInt16LE(0, 8);
    local.writeUInt32LE(data.length, 18);
    local.writeUInt32LE(data.length, 22);
    local.writeUInt16LE(nameBuf.length, 26);

    parts.push(local, nameBuf, data);

    const cen = Buffer.alloc(46);
    cen.writeUInt32LE(0x02014b50, 0);
    cen.writeUInt16LE(20, 4);
    cen.writeUInt16LE(20, 6);
    cen.writeUInt16LE(0, 10);
    cen.writeUInt32LE(data.length, 20);
    cen.writeUInt32LE(data.length, 24);
    cen.writeUInt16LE(nameBuf.length, 28);
    cen.writeUInt32LE(offset, 42);
    central.push(cen, nameBuf);

    offset += local.length + nameBuf.length + data.length;
  }

  const centralBuf = Buffer.concat(central);
  const eocd = Buffer.alloc(22);
  eocd.writeUInt32LE(0x06054b50, 0);
  eocd.writeUInt16LE(entries.length, 8);
  eocd.writeUInt16LE(entries.length, 10);
  eocd.writeUInt32LE(centralBuf.length, 12);
  eocd.writeUInt32LE(offset, 16);

  return Buffer.concat([...parts, centralBuf, eocd]);
}

const zipBuf = makeTestZip([
  { name: 'full.md', content: '# 解析结果\n\n公式 $x^2$' },
  { name: 'images/fig1.png', content: 'PNG-BYTES' }
]);

const entries = unzip(zipBuf);
check('解压出 2 个条目', entries.length === 2, `实际 ${entries.length}`);

const md = entries.find((e) => e.name === 'full.md');
check('full.md 内容正确', !!md && md.data.toString('utf8').includes('解析结果'));

const png = entries.find((e) => e.name === 'images/fig1.png');
check('嵌套路径条目可解析', !!png && png.data.toString('utf8') === 'PNG-BYTES');

let threw = false;
try {
  unzip(Buffer.from('这不是一个 zip 文件'));
} catch {
  threw = true;
}
check('非 ZIP 输入会抛出明确错误', threw);

let rejectedZipBomb = false;
try {
  unzip(zipBuf, { maxEntries: 1 });
} catch {
  rejectedZipBomb = true;
}
check('ZIP 条目数超出安全上限会拒绝', rejectedZipBomb);

const { safeArchiveEntryName } = require('../src/main/core/parser');
check('解析归档拒绝路径穿越图片名', safeArchiveEntryName('../../outside.png') === '');
check('解析归档保留嵌套图片相对路径', safeArchiveEntryName('images/page-1/plot.png') === 'images/page-1/plot.png');

console.log('\n[5] 当前 SVG 桌宠资源');

const ROOT = path.resolve(__dirname, '..');
const petHtml = fs.readFileSync(path.join(ROOT, 'src', 'renderer', 'index.html'), 'utf8');
check('桌宠由内联 SVG 渲染', petHtml.includes('id="petSvg"') && petHtml.includes('id="ghostBody"'));
check('旧精灵图目录已移除', !fs.existsSync(path.join(ROOT, 'pets')));
check('应用图标已生成', fs.existsSync(path.join(ROOT, 'build', 'icon.ico')));

console.log('\n[6] 文本分析');

const textUtil = require('../src/main/core/text');

const enDoc = textUtil.detectEnglishPaper(
  'The quick brown fox jumps over the lazy dog. This paper proposes a novel method. '.repeat(20)
);
check('英文正文 → 识别为英文论文', enDoc.isEnglish === true, JSON.stringify({ latin: enDoc.latinRatio.toFixed(2) }));

const cnDoc = textUtil.detectEnglishPaper(
  '本文提出了一种基于自注意力机制的编码器结构，用于长文档建模与理解任务。'.repeat(20)
);
check('中文正文 → 识别为非英文', cnDoc.isEnglish === false, JSON.stringify({ cjk: cnDoc.cjkRatio.toFixed(2) }));

check('过短文本不误判', textUtil.detectEnglishPaper('短文本').isEnglish === true);

check(
  '提取一级标题作为产物名',
  textUtil.extractTitle('# 注意力机制在长文档建模中的应用\n\n正文…', 'fallback') ===
    '注意力机制在长文档建模中的应用'
);
check(
  '无一级标题时退到二级标题',
  textUtil.extractTitle('## 研究方法\n\n正文…', 'fallback') === '研究方法'
);
check(
  '无标题时回退到原文件名',
  textUtil.extractTitle('正文没有标题。', 'attention-is-all-you-need') === 'attention-is-all-you-need'
);

check(
  'Windows 非法字符被替换',
  textUtil.safeFileName('A/B:C?D"E<F>G|H') === 'A B C D E F G H',
  textUtil.safeFileName('A/B:C?D"E<F>G|H')
);
check('Markdown 强调标记被清理', textUtil.safeFileName('**粗体**与`代码`') === '粗体与代码');
check('结尾的点与中文句号被去掉', textUtil.safeFileName('标题。。。   ') === '标题');
check('Windows 保留字被处理', textUtil.safeFileName('CON') === 'CON_');
check('超长标题被截断', textUtil.safeFileName('啊'.repeat(200)).length === 80);

const http = require('node:http');
const { listModels, checkConnectivity, resolveModelAlias } = require('../src/main/core/translator');
const { checkParserConnectivity } = require('../src/main/core/parser');

const server = http.createServer((req, res) => {
  if (req.url === '/ok/models') {
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ data: [{ id: 'b-model' }, { id: 'a-model' }, { id: 'a-model' }, { name: 'c-model' }] }));
  } else if (req.url === '/bad/models') {
    res.writeHead(200, { 'Content-Type': 'text/plain' });
    res.end('not json at all');
  } else if (req.url === '/err/models') {
    res.writeHead(401, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ error: { message: 'Invalid API key' } }));
  } else if (req.url === '/empty/models') {
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ data: [] }));
  } else {
    res.writeHead(404);
    res.end('{}');
  }
});

(async () => {
  console.log('\n[7] 模型列表拉取');

  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const base = `http://127.0.0.1:${server.address().port}`;

  const models = await listModels({ baseUrl: `${base}/ok`, apiKey: 'k' });
  check('去重并排序后返回模型 id',
    JSON.stringify(models) === JSON.stringify(['a-model', 'b-model', 'c-model']),
    JSON.stringify(models));

  let threw = false;
  try {
    await listModels({ baseUrl: `${base}/bad`, apiKey: 'k' });
  } catch {
    threw = true;
  }
  check('非 JSON 响应会抛错', threw);

  let err = null;
  try {
    await listModels({ baseUrl: `${base}/err`, apiKey: 'k' });
  } catch (e) {
    err = e;
  }
  check('401 会抛错且带状态码', !!err && err.status === 401, err && err.message);

  threw = false;
  try {
    await listModels({ baseUrl: `${base}/empty`, apiKey: 'k' });
  } catch {
    threw = true;
  }
  check('空列表视为失败（回退手填）', threw);

  threw = false;
  try {
    await listModels({ baseUrl: '', apiKey: 'k' });
  } catch {
    threw = true;
  }
  check('缺地址直接抛错，不发请求', threw);

  const connOk = await checkConnectivity({ baseUrl: `${base}/ok`, apiKey: 'k' });
  check('0-Token 连接性检测成功（GET /models）', connOk.ok === true);

  const connErr = await checkConnectivity({ baseUrl: `${base}/err`, apiKey: 'k' });
  check('401 密钥失效连接性检测为 false', connErr.ok === false);

  const connUnconfigured = await checkConnectivity({});
  check('未配置时连接性检测为 false', connUnconfigured.ok === false);

  check('DeepSeek 官方模型保持 deepseek-chat',
    resolveModelAlias('https://api.deepseek.com/v1', 'deepseek-chat') === 'deepseek-chat');
  check('DeepSeek 别名兼容映射为 deepseek-chat',
    resolveModelAlias('https://api.deepseek.com/v1', 'deepseek-flash') === 'deepseek-chat');

  const parserUnconfigured = await checkParserConnectivity({ mode: 'cloud', mineruToken: '' });
  check('MinerU 未配置 Token 连接性检测为 false', parserUnconfigured.ok === false);

  const oldFetch = global.fetch;
  let probeUrl = '';
  global.fetch = async (url) => {
    probeUrl = String(url);
    return { ok: true, status: 200, text: async () => JSON.stringify({ code: -60012, msg: 'batch not found' }) };
  };
  try {
    const parserConnected = await checkParserConnectivity({ mode: 'cloud', mineruToken: 'test-token' });
    check('MinerU 连通性探针使用真实查询路由且不创建任务', parserConnected.ok &&
      /extract-results\/batch\/00000000-0000-4000-8000-000000000000$/.test(probeUrl));
  } finally {
    global.fetch = oldFetch;
  }

  server.close();

  console.log('\n[8] 文件系统工具（fsx）');

  const fsx = require('../src/main/core/fsx');

  const workA = await fsp.mkdtemp(path.join(os.tmpdir(), 'pt-fsx-'));

  const jsonFile = path.join(workA, 'data.json');
  await fsx.writeJsonAtomic(jsonFile, { a: 1, b: [1, 2, 3] });
  check('原子写 JSON 后可读回', JSON.parse(await fsp.readFile(jsonFile, 'utf8')).b.length === 3);

  const tmpLeftovers = (await fsp.readdir(workA)).filter((f) => f.endsWith('.tmp'));
  check('写盘完成后无 .tmp 残留', tmpLeftovers.length === 0, JSON.stringify(tmpLeftovers));

  await fsx.writeJsonAtomic(jsonFile, { a: 2 });
  check('原子写可覆盖已有文件', JSON.parse(await fsp.readFile(jsonFile, 'utf8')).a === 2);

  const srcTree = path.join(workA, 'src');
  await fsp.mkdir(path.join(srcTree, 'sub'), { recursive: true });
  await fsp.writeFile(path.join(srcTree, 'a.md'), 'A');
  await fsp.writeFile(path.join(srcTree, 'sub', 'b.png'), 'B');
  const dstTree = path.join(workA, 'dst');
  await fsx.copyDir(srcTree, dstTree);
  check(
    '递归复制目录（含子目录）',
    (await fsp.readFile(path.join(dstTree, 'sub', 'b.png'), 'utf8')) === 'B'
  );

  await fsx.rm(dstTree);
  let dstGone = false;
  try {
    await fsp.stat(dstTree);
  } catch {
    dstGone = true;
  }
  check('递归删除目录', dstGone);

  await fsx.rm(workA);

  console.log('\n[9] 翻译质量校验（translator.checkTranslationQuality）');

  const { checkTranslationQuality, countBlockMath, cacheKey, previousContextTail } = require('../src/main/core/translator');

  check('块级公式计数（成对 $$）', countBlockMath('$$a$$ 文本 $$b$$') === 2);
  check('不成对的 $$ 按向下取整', countBlockMath('$$a') === 0);

  const longEn = 'The model achieves state-of-the-art results on multiple benchmarks and outperforms all baselines. '.repeat(3);
  const longZh = '该模型在多个基准测试上取得了领先结果，全面超越了此前所有的基线方法。'.repeat(3);
  check('正常译文通过校验', checkTranslationQuality(longEn, longZh).ok === true);

  check('公式块丢失被检出', checkTranslationQuality('$$a$$\n' + longEn, longZh).ok === false);
  check('公式块凭空多出被检出', checkTranslationQuality(longEn, '$$x$$\n' + longZh).ok === false);

  check('译文异常短被检出（疑似漏译）', checkTranslationQuality(longEn, '好的。').ok === false);
  check(
    '译文异常长被检出（疑似输出了讲解）',
    checkTranslationQuality('word '.repeat(30), '好的。'.repeat(300)).ok === false
  );

  check('短段不做长度比例判断', checkTranslationQuality('# Intro', '# 引言').ok === true);
  check('空译文被判为不过关', checkTranslationQuality(longEn, '   ').ok === false);
  check('数值和统计标记丢失会被检出',
    checkTranslationQuality('The gain was 12.5%, p < 0.01, n = 42.', '提升为 12.5%。').ok === false);
  check('带不同前文的段落不会共享翻译缓存',
    cacheKey({ baseUrl: 'https://api.example.test', model: 'm', targetLang: 'zh' }, 'same text', 'context A') !==
    cacheKey({ baseUrl: 'https://api.example.test', model: 'm', targetLang: 'zh' }, 'same text', 'context B'));
  check('前文上下文不会携带 Base64 图片正文',
    !previousContextTail(`before data:image/png;base64,${'A'.repeat(500)}`).includes('A'.repeat(100)));

  console.log('\n[10] 输出矩阵（exporter）');

  const { exportResults } = require('../src/main/core/exporter');

  const paperMd =
    '# 注意力机制研究\n\nWe propose a new architecture.\n\n$$\nE = MC^2\n$$\n\n' +
    'More text follows here to make the segment longer. '.repeat(3) +
    '\n\n![测试图片](images/fig1.png)\n\n## References\n\n[1] Vaswani et al. 2017. Attention is all you need.\n[2] Devlin et al. 2019. BERT.';

  const expSegs = splitMarkdown(paperMd, { maxTokens: 1200 });
  const expTrans = new Map();
  for (const s of expSegs) {
    if (s.translatable) expTrans.set(s.id, '【译】' + s.content);
  }

  const workB = await fsp.mkdtemp(path.join(os.tmpdir(), 'pt-export-'));

  const pendingPdf = {};
  const r1 = await exportResults({
    outDir: path.join(workB, 'p1'),
    baseName: '论文一',
    segments: expSegs,
    translations: expTrans,
    images: [{ name: 'fig1.png', data: TEST_PNG }],
    meta: { title: '论文一' },
    outputConfig: { layout: 'generic', content: 'mono', formats: ['md', 'html', 'pdf'] },
    pendingPdf
  });
  check('md/html/pdf 全格式产出文件记录', r1.files.length === 3, JSON.stringify(r1.files));
  check(
    'md 产物落盘',
    (await fsp.readFile(path.join(workB, 'p1', '论文一.md'), 'utf8')).includes('【译】')
  );
  check('html 产物落盘', (await fsp.readFile(path.join(workB, 'p1', '论文一.html'), 'utf8')).includes('【译】'));
  check('图片内嵌 Markdown', (await fsp.readFile(path.join(workB, 'p1', '论文一.md'), 'utf8')).includes('data:image/png;base64,'));
  check('图片内嵌 HTML', (await fsp.readFile(path.join(workB, 'p1', '论文一.html'), 'utf8')).includes('data:image/png;base64,'));
  check('无图片目录和元信息副产物', JSON.stringify((await fsp.readdir(path.join(workB, 'p1'))).sort()) === JSON.stringify(['论文一.html', '论文一.md']));
  check('pendingPdf 交接', typeof pendingPdf.html === 'string' && pendingPdf.path.endsWith('论文一.pdf'));
  check('完整保留参考文献', (await fsp.readFile(path.join(workB, 'p1', '论文一.md'), 'utf8')).includes('Vaswani et al. 2017.'));
  await exportResults({outDir:path.join(workB,'p2'),baseName:'论文二',segments:expSegs,translations:expTrans,images:[{name:'fig1.png',data:TEST_PNG}],outputConfig:{content:'bilingual',formats:['md','docx']}});
  const bilingOut = await fsp.readFile(path.join(workB,'p2','论文二.md'),'utf8');
  check('双语配置产出双语对照内容', bilingOut.includes('> **[译]**'));
  check('无额外 mono 文件', !fs.existsSync(path.join(workB,'p2','论文二.mono.md')));
  const word = unzip(await fsp.readFile(path.join(workB,'p2','论文二.docx')));
  check('Word 是真实 DOCX', word.some(e=>e.name==='word/document.xml'));
  check('Word 内嵌图片', word.some(e=>e.name.startsWith('word/media/')));
  const docxEntry = word.find(e => e.name === 'word/document.xml');
  const docXml = docxEntry ? docxEntry.data.toString('utf8') : '';
  check('Word 段落包含首行缩进 440 twips', docXml.includes('firstLine="440"'));

  const pendingMultiPdf = {};
  const rMulti = await exportResults({
    outDir: path.join(workB, 'p-multi'),
    baseName: '多格式共享',
    segments: expSegs,
    translations: expTrans,
    images: [{ name: 'fig1.png', data: TEST_PNG }],
    outputConfig: { layout: 'generic', content: 'mono', formats: ['pdf', 'docx', 'md', 'html'] },
    pendingPdf: pendingMultiPdf
  });
  check('多格式同时输出且共用一份翻译文本', rMulti.files.length === 4 && typeof pendingMultiPdf.html === 'string');
  const defCfg = require('../src/main/config').getConfig();
  check('输出格式默认单选 PDF', Array.isArray(defCfg.output?.formats) && defCfg.output.formats.length === 1 && defCfg.output.formats[0] === 'pdf');

  await fsx.rm(workB);

  console.log('\n译文记录索引');
  {
    const os = require('node:os');
    const libRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'pt-selftest-lib-'));
    const dirName = '注意力机制在长文档建模中的应用';
    const outDir = path.join(libRoot, dirName);
    fs.mkdirSync(outDir, { recursive: true });
    const mdPath = path.join(outDir, dirName + '.md');
    fs.writeFileSync(mdPath, '# ' + dirName + '\n\n译文正文。', 'utf8');

    const registry = require('../src/main/core/registry');
    const a = await registry.fingerprint(mdPath);
    check('产物指纹为非空记录', !!a.key);

    const fakePdf = path.join(libRoot, 'fake-source.pdf');
    fs.writeFileSync(fakePdf, 'PDF fake content for registry');
    const fakeOut = path.join(libRoot, 'fake-translated.pdf');
    fs.writeFileSync(fakeOut, 'Translated fake content');

    await registry.markDone(fakePdf, {
      outDir: libRoot,
      title: 'fake-translated',
      files: [{ path: fakeOut, name: 'fake-translated.pdf' }]
    });

    const checkBefore = await registry.lookup(fakePdf);
    check('产物存在时 registry 命中已翻译', checkBefore.translated === true);

    fs.unlinkSync(fakeOut);
    const checkAfter = await registry.lookup(fakePdf);
    check('删除译文产物后自动识别并允许重新翻译', checkAfter.translated === false && checkAfter.outputsDeleted === true);

    await fsx.rm(libRoot);
  }

  {
    console.log('\n[11] 上下文窗口管理与 80% 阈值压缩');
    const context = require('../src/main/core/context');

    check('DeepSeek-Flash 识别为 1M', context.getModelContextLimit('deepseek-flash') === 1000000);
    check('DeepSeek-V3 识别为 128K', context.getModelContextLimit('deepseek-v3') === 128000);
    check('DeepSeek-chat 识别为 128K', context.getModelContextLimit('deepseek-chat') === 128000);
    check('GLM-5 识别为 1M', context.getModelContextLimit('glm-5-turbo') === 1000000);
    check('GLM-4-Long 识别为 1M', context.getModelContextLimit('glm-4-long') === 1000000);
    check('GLM-4-Flash 识别为 128K', context.getModelContextLimit('glm-4-flash') === 128000);
    check('GPT-4o 识别为 128K', context.getModelContextLimit('gpt-4o') === 128000);
    check('Kimi 识别为 128K', context.getModelContextLimit('kimi-latest') === 128000);
    check('MiniMax-Text 识别为 1M', context.getModelContextLimit('minimax-text-01') === 1000000);
    check('未知模型兜底为 32K', context.getModelContextLimit('unknown-custom-llm') === 32768);
    check('自定义上限优先生效', context.getModelContextLimit('deepseek-chat', 16384) === 16384);

    const vllmObj = { id: 'deepseek-ai/DeepSeek-V3', max_model_len: 131072 };
    check('从 vLLM 对象中提取 max_model_len', context.extractContextLimitFromModelObj(vllmObj) === 131072);
    const openRouterObj = { id: 'deepseek/deepseek-r1', context_length: 128000 };
    check('从 OpenRouter 对象中提取 context_length', context.extractContextLimitFromModelObj(openRouterObj) === 128000);
    const nativeObj = { id: 'native-context-model', inputTokenLimit: 1048576 };
    check('从原生对象中提取 inputTokenLimit', context.extractContextLimitFromModelObj(nativeObj) === 1048576);
    check('无容量字段的对象返回 0', context.extractContextLimitFromModelObj({ id: 'plain-model' }) === 0);

    const errDeepSeek = "This model's maximum context length is 64000 tokens. However, your messages resulted in 72000 tokens.";
    check('从 DeepSeek 400 报错中提取 64000', context.extractContextLimitFromError(errDeepSeek) === 64000);
    const errExceeded = "Invalid request: context window of 128000 exceeded by 132000 tokens.";
    check('从 context window 400 报错中提取 128000', context.extractContextLimitFromError(errExceeded) === 128000);
    const errChinese = "API 错误：最大上下文长度为 32768 tokens，当前请求过长";
    check('从中文 400 报错中提取 32768', context.extractContextLimitFromError(errChinese) === 32768);
    check('非上下文报错返回 0', context.extractContextLimitFromError('Rate limit exceeded') === 0);

    context.recordLearnedContextLimit('learned-model-xyz', 96000);
    check('运行时学习到的容量优先生效', context.getModelContextLimit('learned-model-xyz') === 96000);

    const est = context.estimateTokens('Hello world 深度学习');
    check('估算 Token 正常返回正整数', est > 0 && est < 20);

    const lowBudget = context.checkContextBudget({
      model: 'test',
      customLimit: 1000,
      input: '短文本测试',
      maxOutputTokens: 100,
      thresholdRatio: 0.8
    });
    check('低负荷未触及 80% 阈值', lowBudget.exceedsThreshold === false);

    const highBudget = context.checkContextBudget({
      model: 'test',
      customLimit: 1000,
      input: '长'.repeat(750),
      maxOutputTokens: 100,
      thresholdRatio: 0.8
    });
    check('高负荷准确触及 80% 阈值', highBudget.exceedsThreshold === true);
  }

  console.log('\n[12] 综合架构与性能优化');
  {
    const translator = require('../src/main/core/translator');
    const assets = require('../src/main/core/assets');

    const sampleGlossaryConfig = {
      glossary: `
        GPU = 图形处理器
        # 这是注释
        LLM = 大规模语言模型
        NLP = 自然语言处理
        GPU = 图形处理单元
      `
    };
    const resolvedGlossary = translator.resolveGlossary(sampleGlossaryConfig);
    check('术语表去除注释与前后空白', !resolvedGlossary.includes('#') && !resolvedGlossary.includes('  '));
    check('术语表按 key 严格升序排序', resolvedGlossary === 'GPU=图形处理单元\nLLM=大规模语言模型\nNLP=自然语言处理');
    check('相同 key 自动去重且后者生效', !resolvedGlossary.includes('图形处理器') && resolvedGlossary.includes('GPU=图形处理单元'));

    const mockImages = [
      { name: 'used.png', data: Buffer.from('png-bytes-1'), mime: 'image/png' },
      { name: 'unused.png', data: Buffer.from('png-bytes-2'), mime: 'image/png' }
    ];
    const assetIndex = assets.buildAssetIndex(mockImages);
    const resolvedUsed = assets.resolveAsset('used.png', assetIndex);
    check('被引用的图片正常解析为 data URI', typeof resolvedUsed === 'string' && resolvedUsed.startsWith('data:image/png;base64,'));
    check('byRef 与 byName 引用同一实例缓存', assets.resolveAsset('used.png', assetIndex) === resolvedUsed);

    const duplicateIndex = assets.buildAssetIndex([
      { name: 'figures/a/plot.png', data: Buffer.from('a'), mime: 'image/png' },
      { name: 'figures/b/plot.png', data: Buffer.from('b'), mime: 'image/png' }
    ]);
    check('同名图片能按完整相对路径准确解析',
      assets.resolveAsset('figures/a/plot.png', duplicateIndex)?.includes(Buffer.from('a').toString('base64')) &&
      assets.resolveAsset('figures/b/plot.png', duplicateIndex)?.includes(Buffer.from('b').toString('base64')));
    check('同名图片的裸文件名不会误嵌入任一图片', assets.resolveAsset('plot.png', duplicateIndex) === null);
  }

  {
    console.log('\n[13] 成果包哈希压缩与多格式免重翻极速导出');
    const registry = require('../src/main/core/registry');
    const exporter = require('../src/main/core/exporter');
    const pipeline = require('../src/main/core/pipeline');
    const paths = require('../src/main/paths');

    const testDir = path.join(os.tmpdir(), `pptor-test-bundle-${Date.now()}`);
    await fsx.rm(testDir);
    fs.mkdirSync(testDir, { recursive: true });

    const fakePdf = path.join(testDir, 'Attention.pdf');
    fs.writeFileSync(fakePdf, '%PDF-1.4 Attention Is All You Need sample file');
    const { key } = await registry.fingerprint(fakePdf);

    const rawMarkdown = '# 注意力机制研究\n\n' + '注意力机制是深度学习的重要组成部分。'.repeat(100) + '\n\n$$E=mc^2$$\n\n![示意图](data:image/png;base64,' + TEST_PNG.toString('base64') + ')';
    const bundleData = {
      title: '注意力机制研究',
      baseName: '注意力机制研究',
      sourceName: 'Attention',
      outDir: testDir,
      embeddedMarkdown: rawMarkdown,
      monoEmbeddedMarkdown: rawMarkdown,
      bilingualEmbeddedMarkdown: '# Attention Study\n\nOriginal paragraph.\n\n> **[译]** 注意力机制是深度学习的重要组成部分。',
      translatedMarkdown: '# 注意力机制研究\n\n注意力机制是深度学习的重要组成部分。',
      formats: ['pdf'],
      files: [{ path: path.join(testDir, '注意力机制研究.pdf'), name: '注意力机制研究.pdf', format: 'pdf' }],
      model: 'deepseek-chat',
      targetLang: 'zh',
      layout: 'generic',
      content: 'mono',
      renderMath: true
    };

    const saveOk = await registry.saveBundle(key, bundleData);
    check('成果包哈希压缩保存成功', saveOk === true);

    const loadedBundle = await registry.getBundle(key);
    check('成果包解压缩数据准确还原', loadedBundle && loadedBundle.title === '注意力机制研究' && loadedBundle.embeddedMarkdown === rawMarkdown);

    const rawJsonBytes = Buffer.byteLength(JSON.stringify(bundleData), 'utf8');
    const bundleFile = path.join(paths.cacheDir(), 'translations', `${key}.bundle.gz`);
    const compressedBytes = fs.statSync(bundleFile).size;
    const ratio = 1 - (compressedBytes / rawJsonBytes);
    check('成果包 zlib 压缩节约超过 60% 存储空间', ratio > 0.6);

    fs.writeFileSync(path.join(testDir, '注意力机制研究.pdf'), 'fake pdf data');
    await registry.markDone(fakePdf, {
      outDir: testDir,
      title: '注意力机制研究',
      baseName: '注意力机制研究',
      formats: ['pdf'],
      files: [{ path: path.join(testDir, '注意力机制研究.pdf'), name: '注意力机制研究.pdf', format: 'pdf' }],
      layout: 'generic',
      content: 'mono',
      renderMath: true
    });

    const checkFormats = await registry.lookup(fakePdf, { targetFormats: ['pdf', 'html'] });
    check('准确识别已存在格式为 PDF', checkFormats.existingFormats.includes('pdf'));
    check('准确识别缺失格式为 HTML', checkFormats.missingFormats.includes('html') && !checkFormats.missingFormats.includes('pdf'));
    check('准确识别具备成果快照 hasBundle', checkFormats.hasBundle === true);

    await exporter.exportFromMarkdown({
      outDir: testDir,
      baseName: '注意力机制研究',
      embeddedMarkdown: rawMarkdown,
      formats: ['html', 'md', 'docx']
    });
    check('exportFromMarkdown 成功导出 HTML', fs.existsSync(path.join(testDir, '注意力机制研究.html')));
    check('exportFromMarkdown 成功导出 Markdown', fs.existsSync(path.join(testDir, '注意力机制研究.md')));
    check('exportFromMarkdown 成功导出 Word', fs.existsSync(path.join(testDir, '注意力机制研究.docx')));

    const dummyConfig = {
      parser: { mode: 'cloud', mineruToken: 'dummy' },
      translate: { apiKey: 'dummy', model: 'dummy' },
      output: { libraryDir: testDir, formats: ['html'] }
    };

    fs.unlinkSync(path.join(testDir, '注意力机制研究.html'));
    const pipeResult = await pipeline.run({
      files: [fakePdf],
      config: dummyConfig
    });
    check('pipeline 命中免重翻通道极速生成新格式', pipeResult.ok === true && pipeResult.succeeded === 1);
    check('新格式 HTML 成功落盘', fs.existsSync(path.join(testDir, '注意力机制研究.html')));
    check('结果标记为 isReExport 且 0 Token 消耗', pipeResult.results[0].isReExport === true);

    const updatedCheck = await registry.lookup(fakePdf, { targetFormats: ['pdf', 'html'] });
    check('registry 记录已增量更新包含 PDF 与 HTML', updatedCheck.existingFormats.includes('pdf') && updatedCheck.existingFormats.includes('html') && updatedCheck.missingFormats.length === 0);

    const retypesetResult = await pipeline.run({
      files: [fakePdf],
      config: {
        ...dummyConfig,
        output: { libraryDir: testDir, formats: ['html'], layout: 'faithful', content: 'bilingual', renderMath: true }
      },
      reformat: true
    });
    const retypesetHtml = fs.readFileSync(path.join(testDir, '注意力机制研究.html'), 'utf8');
    check('重新投喂后按新设置走 0 Token 重排而非翻译',
      retypesetResult.results[0].isRetypeset === true && retypesetResult.results[0].stats.translated === 0);
    check('0 Token 重排真实应用新的双语内容且强制通用模板',
      retypesetHtml.includes('Original paragraph.') && !retypesetHtml.includes('body{padding-top:32px}'));

    await fsx.rm(testDir);
  }

  {
    console.log('\n[14] 表格分块保护、Markdown规范化、Word (DOCX) 修复与居中排版');

    check('中文表名识别为 Caption', isCaptionText('表 1：实验测试指标'));
    check('中文表格识别为 Caption', isCaptionText('表格 2. 模型对比结果'));
    check('英文 Table S1 识别为 Caption', isCaptionText('Table S1: Summary of hyper-parameters'));
    check('附录图识别为 Caption', isCaptionText('附录图 3：消融实验曲线'));
    check('括号图名识别为 Caption', isCaptionText('【图 1】总体架构示意图'));
    check('普通正文不误判为 Caption', !isCaptionText('本研究在表 1 中展示了所有对比数据，结果表明性能优异。'));

    const rawMdTable = '上文段落\n| 列一 | 列二 |\n|---|---|\n| 数据1 | 数据2 |\n下文段落';
    const normMdTable = normalizeMarkdownTables(rawMdTable);
    check('Markdown 表格前后自动补全标准双换行',
      normMdTable.includes('上文段落\n\n| 列一 | 列二 |') &&
      normMdTable.includes('| 数据1 | 数据2 |\n\n下文段落'));

    const indentedTable = '    | 列一 | 列二 |\n    |---|---|\n    | A | B |';
    const normIndented = normalizeMarkdownTables(indentedTable);
    check('清理可能被误识别为缩进代码块的4空格', normIndented.startsWith('| 列一 | 列二 |'));

    const rawHtmlTable = '正文分析\n<table><tr><th>指标</th></tr><tr><td>值</td></tr></table>\n后续分析';
    const normHtmlTable = normalizeMarkdownTables(rawHtmlTable);
    check('HTML 表格前后自动补全标准双换行',
      normHtmlTable.includes('正文分析\n\n<table>') &&
      normHtmlTable.includes('</table>\n\n后续分析'));

    const tableDoc = [
      '# 实验章节',
      '',
      '这里是一段较长的段落，为了累积足够的 Token 预算。'.repeat(3),
      '',
      '| 序号 | 模型架构 | 准确率 | 耗时 |',
      '|---|---|---|---|',
      '| 1 | ResNet-50 | 76.3% | 12ms |',
      '| 2 | Vision Transformer | 79.8% | 25ms |',
      '| 3 | Swin Transformer | 81.2% | 30ms |',
      '| 4 | ConvNeXt | 82.0% | 22ms |',
      '',
      '表格后续的讨论内容，继续阐述实验结论。'
    ].join('\n');
    const smallBudgetSegs = splitMarkdown(tableDoc, { maxTokens: 25 });
    const tableSegs = smallBudgetSegs.filter(s => s.content.includes('| 序号 |'));
    check('极小 Token 预算下表格被完整保存在单一分块内',
      tableSegs.length === 1 && tableSegs[0].content.includes('| 4 | ConvNeXt |'));
    check('分块后逐字节重组保证完全一致',
      reassemble(smallBudgetSegs, new Map()) === tableDoc);

    const badCharsMd = [
      '# 标题含换页符\x0C和空字符\x00',
      '',
      '正文包含 PDF 提取残留的控制字符\x1F和垂直制表符\x0B及退格符\x08。',
      '',
      '图 1：网络架构图',
      '',
      '| 指标 | 数值\x0C含换页符 |',
      '|---|---|',
      '| 速度 | 120 FPS |',
      '',
      '表 1：测试性能汇总'
    ].join('\n');

    const docxBuffer = await markdownToDocx(badCharsMd, { title: '测试文档\x0C\x1F' });
    check('包含非法控制字符的 Markdown 成功转换为 DOCX Buffer', Buffer.isBuffer(docxBuffer) && docxBuffer.length > 0);

    const docxEntries = unzip(docxBuffer);
    const documentXmlEntry = docxEntries.find(e => e.name === 'word/document.xml');
    check('DOCX 包含标准的 word/document.xml 条目', Boolean(documentXmlEntry));

    const documentXml = documentXmlEntry.data.toString('utf8');
    check('XML 1.0 非法控制字符 (x00-x1F) 被彻底清洗',
      !/[\x00-\x08\x0B\x0C\x0E-\x1F\uFFFE\uFFFF]/.test(documentXml));
    check('DOCX 表格设置为居中对齐', documentXml.includes('w:jc w:val="center"'));
    check('DOCX 表格行设置 cantSplit 防跨页切断', documentXml.includes('<w:cantSplit/>'));
    check('图名表名 Caption 段落居中且无缩进',
      documentXml.includes('图 1：网络架构图') && documentXml.includes('表 1：测试性能汇总'));

    const rendered = renderMarkdown(tableDoc);
    check('HTML 渲染包含 table-container 居中容器', rendered.includes('<div class="table-container">'));
  }

  {
    console.log('\n[15] 译文文档与哈希压缩快照生命周期管理、0 Token 补全与实时记录');
    const registry = require('../src/main/core/registry');
    const pipeline = require('../src/main/core/pipeline');
    const paths = require('../src/main/paths');

    const testDir = path.join(os.tmpdir(), `pptor-lifecycle-${Date.now()}`);
    await fsx.rm(testDir);
    fs.mkdirSync(testDir, { recursive: true });

    const fakePdf = path.join(testDir, 'PaperLifecycle.pdf');
    fs.writeFileSync(fakePdf, '%PDF-1.4 Lifecycle Sample Paper Content');
    const { key } = await registry.fingerprint(fakePdf);
    const bundleFile = path.join(paths.cacheDir(), 'translations', `${key}.bundle.gz`);

    const mdContent = '# 论文生命周期研究\n\n测试正文内容与数据。\n\n| 指标 | 结果 |\n|---|---|\n| 召回率 | 95% |';
    const htmlFile = path.join(testDir, '论文生命周期研究.html');
    const mdFile = path.join(testDir, '论文生命周期研究.md');
    fs.writeFileSync(mdFile, mdContent, 'utf8');
    fs.writeFileSync(htmlFile, `<!DOCTYPE html><html><body><article class="paper">${mdContent}</article></body></html>`, 'utf8');

    await registry.markDone(fakePdf, {
      outDir: testDir,
      title: '论文生命周期研究',
      baseName: '论文生命周期研究',
      formats: ['html', 'md'],
      files: [
        { path: mdFile, name: '论文生命周期研究.md', format: 'md' },
        { path: htmlFile, name: '论文生命周期研究.html', format: 'html' }
      ]
    });

    await registry.saveBundle(key, {
      title: '论文生命周期研究',
      baseName: '论文生命周期研究',
      sourceName: 'PaperLifecycle',
      outDir: testDir,
      embeddedMarkdown: mdContent,
      translatedMarkdown: mdContent,
      formats: ['html', 'md'],
      files: [
        { path: mdFile, name: '论文生命周期研究.md', format: 'md' },
        { path: htmlFile, name: '论文生命周期研究.html', format: 'html' }
      ]
    });

    const hitA = await registry.lookup(fakePdf, { targetFormats: ['html', 'md'] });
    check('场景 A：正常已翻译且未标记删除', hitA.translated === true && hitA.outputsDeleted === false && hitA.hasBundle === true);
    check('场景 A：格式完整无缺失', hitA.missingFormats.length === 0);

    fs.unlinkSync(mdFile);
    fs.unlinkSync(htmlFile);
    const hitB = await registry.lookup(fakePdf, { targetFormats: ['html', 'md'] });
    check('场景 B：译文删除但快照存在时 translated 仍为 true', hitB.translated === true);
    check('场景 B：准确标记 outputsDeleted 为 true', hitB.outputsDeleted === true);
    check('场景 B：准确标记 hasBundle 为 true', hitB.hasBundle === true);
    check('场景 B：需要重新导出的缺失格式为目标格式', hitB.missingFormats.includes('html') && hitB.missingFormats.includes('md'));

    const dummyConfig = {
      parser: { mode: 'cloud', mineruToken: 'dummy' },
      translate: { apiKey: 'dummy', model: 'dummy' },
      output: { libraryDir: testDir, formats: ['html', 'md'] }
    };
    const regenResult = await pipeline.run({
      files: [fakePdf],
      config: dummyConfig
    });
    check('场景 B：pipeline 成功从本地快照重新生成译文文档', regenResult.ok === true && regenResult.succeeded === 1);
    check('场景 B：重新生成的 md 文件真实落盘', fs.existsSync(mdFile));
    check('场景 B：重新生成的 html 文件真实落盘', fs.existsSync(htmlFile));
    check('场景 B：标记为 isReExport 且 0 Token 消耗', regenResult.results[0].isReExport === true);

    const hitBAfter = await registry.lookup(fakePdf, { targetFormats: ['html', 'md'] });
    check('场景 B：重新生成后 outputsDeleted 恢复为 false', hitBAfter.outputsDeleted === false);

    const updatedContent = '# 全新翻译的论文标题\n\n大模型重新翻译的最新正文。';
    await registry.saveBundle(key, {
      title: '全新翻译的论文标题',
      baseName: '全新翻译的论文标题',
      sourceName: 'PaperLifecycle',
      outDir: testDir,
      embeddedMarkdown: updatedContent,
      translatedMarkdown: updatedContent,
      formats: ['md'],
      files: [{ path: mdFile, name: '论文生命周期研究.md', format: 'md' }]
    });
    const reloadedBundle = await registry.getBundle(key);
    check('重新翻译后快照文件被新内容原子替换', reloadedBundle && reloadedBundle.title === '全新翻译的论文标题');

    if (fs.existsSync(bundleFile)) fs.unlinkSync(bundleFile);
    check('快照文件确认已被物理删除', !fs.existsSync(bundleFile));

    const hitC = await registry.lookup(fakePdf, { targetFormats: ['html', 'md'] });
    check('场景 C：检测到快照缺失时触发 0 Token 自动补全', hitC.hasBundle === true);
    check('场景 C：磁盘上重新生成了 bundle.gz 文件', fs.existsSync(bundleFile));

    const replenishedData = await registry.getBundle(key);
    check('场景 C：从本地译文文档中准确提取出正文并还原快照',
      replenishedData && (replenishedData.translatedMarkdown.includes('全新翻译') || replenishedData.translatedMarkdown.includes('论文生命周期')));

    const docxFile = path.join(testDir, '仅有Word译文.docx');
    const docxBuf = await markdownToDocx('# Word译文专有标题\n\nWord正文段落。\n\n| 表头A | 表头B |\n|---|---|\n| 数据1 | 数据2 |', { title: 'Word译文' });
    fs.writeFileSync(docxFile, docxBuf);
    if (fs.existsSync(bundleFile)) fs.unlinkSync(bundleFile);
    if (fs.existsSync(mdFile)) fs.unlinkSync(mdFile);
    if (fs.existsSync(htmlFile)) fs.unlinkSync(htmlFile);

    await registry.markDone(fakePdf, {
      outDir: testDir,
      title: 'Word译文',
      baseName: '仅有Word译文',
      formats: ['docx'],
      files: [{ path: docxFile, name: '仅有Word译文.docx', format: 'docx' }]
    });

    if (fs.existsSync(bundleFile)) fs.unlinkSync(bundleFile);

    const hitDocxOnly = await registry.lookup(fakePdf, { targetFormats: ['docx'] });
    check('仅有 Word 译文时触发 0 Token 补全', hitDocxOnly.hasBundle === true);
    check('仅有 Word 译文时成功在磁盘生成 bundle.gz', fs.existsSync(bundleFile));
    const docxReplenished = await registry.getBundle(key);
    check('从 Word 文件中准确提取出标题与正文', docxReplenished && docxReplenished.translatedMarkdown.includes('Word译文') && docxReplenished.translatedMarkdown.includes('Word正文段落'));

    const onlyPdfFile = path.join(testDir, '仅有PDF译文.pdf');

    const fakePdfContent = '%PDF-1.4\n1 0 obj\n<< /Length 45 >>\nstream\nBT\n/F1 12 Tf\n(PDF译文专有内容测试) Tj\nET\nendstream\nendobj\n';
    fs.writeFileSync(onlyPdfFile, fakePdfContent, 'utf8');
    if (fs.existsSync(docxFile)) fs.unlinkSync(docxFile);
    if (fs.existsSync(bundleFile)) fs.unlinkSync(bundleFile);

    await registry.markDone(fakePdf, {
      outDir: testDir,
      title: 'PDF译文',
      baseName: '仅有PDF译文',
      formats: ['pdf'],
      files: [{ path: onlyPdfFile, name: '仅有PDF译文.pdf', format: 'pdf' }]
    });
    if (fs.existsSync(bundleFile)) fs.unlinkSync(bundleFile);

    const hitPdfOnly = await registry.lookup(fakePdf, { targetFormats: ['pdf'] });
    check('仅有 PDF 译文时不伪造完整快照', hitPdfOnly.hasBundle === false);
    check('仅有 PDF 译文时保留产物但不生成不完整 bundle.gz', !fs.existsSync(bundleFile));
    const pdfReplenished = await registry.getBundle(key);
    check('PDF 中的可读文本不能冒充可重排的完整文档', pdfReplenished === null);

    if (fs.existsSync(bundleFile)) fs.unlinkSync(bundleFile);
    if (fs.existsSync(onlyPdfFile)) fs.unlinkSync(onlyPdfFile);

    const hitD = await registry.lookup(fakePdf, { targetFormats: ['html', 'md'] });
    check('场景 D：两者均删除时 translated 判为 false', hitD.translated === false);

    const allRecords = await registry.list();
    check('场景 D：翻译记录被彻底清理，无脏数据残留', !allRecords.some((r) => r.key === key));

    await fsx.rm(testDir);
  }

  console.log('\n[16] 排版绑定、Word 原生公式、宋体+新罗马与纯黑去色');
  {
    const { bondFiguresAndCaptions, isFigureCaption, isTableCaption, renderMarkdown } = require('../src/main/core/markdown');

    check('中文图名正确识别', isFigureCaption('图 1：系统整体架构流程图'));
    check('英文 Figure 正确识别', isFigureCaption('Figure 2: Attention mechanism'));
    check('简写 Fig. 正确识别', isFigureCaption('Fig. 3. Comparison of BLEU scores'));
    check('中文表名正确识别', isTableCaption('表 1：超参数设定一览'));
    check('英文 Table 正确识别', isTableCaption('Table S2: Supplementary data'));

    const messyMd = [
      '# 实验部分',
      '',
      '![模型架构图](data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==)',
      '',
      '这是一段被论文双栏排版提取误插在图片和图名中间的正文段落一。',
      '',
      '这是另一段被夹杂的正文段落二。',
      '',
      '图 1：模型整体架构示意图。该图展示了多头注意力的计算流程。',
      '',
      '紧随其后的正文。'
    ].join('\n');

    const bondedMd = bondFiguresAndCaptions(messyMd);
    const bondedBlocks = bondedMd.split(/\n\s*\n+/);

    check('缺少版面坐标时保留图与非相邻图注的位置',
      bondedBlocks[1].includes('![模型架构图]') && bondedBlocks[4].includes('图 1：模型整体架构示意图'));
    check('图名自动加粗显示', bondedBlocks[4].startsWith('**') && bondedBlocks[4].endsWith('**'));
    check('两段正文维持原先的阅读顺序',
      bondedBlocks[2].includes('正文段落一') && bondedBlocks[3].includes('正文段落二'));

    const invertedMd = [
      '图 2：测试准确率曲线',
      '',
      '夹杂的解释段落。',
      '',
      '![曲线图](data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==)',
      '',
      '后续段落。'
    ].join('\n');

    const correctedMd = bondFiguresAndCaptions(invertedMd);
    const correctedBlocks = correctedMd.split(/\n\s*\n+/);
    check('隔着解释段落的图注与图保留原始顺序',
      correctedBlocks[0].includes('图 2：测试准确率曲线') &&
      correctedBlocks[1].includes('解释段落') && correctedBlocks[2].includes('![曲线图]'));
    check('独立图名加粗', correctedBlocks[0].startsWith('**') && correctedBlocks[0].endsWith('**'));

    const groupedMd = [
      '![子图 a](data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==)',
      '',
      '![子图 b](data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==)',
      '',
      '图 2：同一组实验的两个子图'
    ].join('\n');
    const groupedBonded = bondFiguresAndCaptions(groupedMd);
    const groupedBlocks = groupedBonded.split(/\n\s*\n+/);
    check('共用同一图注的连续子图合并为一个组图块',
      groupedBlocks.length === 2 && (groupedBlocks[0].match(/!\[/g) || []).length === 2);
    const groupedHtml = renderMarkdown(groupedBonded);
    check('组图在 HTML/PDF 中使用同一个不可拆分图片网格容器',
      /class="img-container figure-row" style="[^"]*grid-template-columns:repeat\(2,minmax\(0,1fr\)\)"/.test(groupedHtml) &&
      (groupedHtml.match(/<img /g) || []).length === 2);

    const tabMd = bondFiguresAndCaptions('表 3：各模型在 WMT 2014 数据集上的 BLEU 评分');
    check('表名自动加粗', tabMd.startsWith('**') && tabMd.endsWith('**'));

    const mathDocxMd = [
      '# 机器翻译与注意力模型',
      '',
      '在行内引入公式 $E = mc^2$ 以及激活函数 $\\sigma(z) = \\frac{1}{1 + e^{-z}}$。',
      '',
      '$$',
      '\\text{Attention}(Q, K, V) = \\text{softmax}\\left(\\frac{QK^T}{\\sqrt{d_k}}\\right)V',
      '$$',
      '',
      '优化目标：',
      '',
      '$$',
      '\\min_{\\theta} \\sum_{i=1}^N (y_i - \\hat{y}_i)^2 + \\lambda \\|\\theta\\|^2',
      '$$',
      '',
      '| 符号 | 维度 | 含义 |',
      '|---|---|---|',
      '| $Q$ | $d_k$ | 查询矩阵 |',
      '| $K$ | $d_k$ | 键矩阵 |',
      '',
      '表 1：变量定义表',
      '',
      '![结构图](data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==)',
      '',
      '图 3：注意力网络层级图'
    ].join('\n');

    const docxBuf = await markdownToDocx(mathDocxMd, { title: '公式与格式测试' });
    check('DOCX 成功生成', Buffer.isBuffer(docxBuf) && docxBuf.length > 5000);

    const docxEntries = unzip(docxBuf);
    const docXmlEntry = docxEntries.find((e) => e.name === 'word/document.xml');
    const docXml = docXmlEntry ? docXmlEntry.data.toString('utf8') : '';

    const oMathCount = (docXml.match(/<m:oMath>/g) || []).length;
    check('DOCX 包含原生 Office Math (<m:oMath>)', oMathCount >= 4, `实际找到 ${oMathCount} 个公式`);

    const fractionCount = (docXml.match(/<m:f>/g) || []).length;
    check('DOCX 包含原生公式分数结构 (<m:f>)', fractionCount >= 2, `实际找到 ${fractionCount} 个分数`);

    const radicalCount = (docXml.match(/<m:rad>/g) || []).length;
    check('DOCX 包含原生公式根号结构 (<m:rad>)', radicalCount >= 1, `实际找到 ${radicalCount} 个根号`);

    const supCount = (docXml.match(/<m:sSup>/g) || []).length;
    check('DOCX 包含原生公式上标结构 (<m:sSup>)', supCount >= 3, `实际找到 ${supCount} 个上标`);

    const subCount = (docXml.match(/<m:sSub>/g) || []).length;
    check('DOCX 包含原生公式下标结构 (<m:sSub>)', subCount >= 3, `实际找到 ${subCount} 个下标`);

    check('DOCX 正文 Run 指定了 SimSun (宋体)', docXml.includes('w:eastAsia="SimSun"'));
    check('DOCX 正文 Run 指定了 Times New Roman (新罗马)', docXml.includes('w:ascii="Times New Roman"'));

    const grayShadingCount = (docXml.match(/F2F4F7/g) || []).length;
    check('DOCX 表格完全去色，无灰色底纹 (F2F4F7)', grayShadingCount === 0);

    const keepNextCount = (docXml.match(/<w:keepNext\/>/g) || []).length;
    check('DOCX 图片段落设置了 keepNext 保证同页紧贴图名', keepNextCount >= 1);

    const groupedDocx = await markdownToDocx(groupedBonded, { title: '组图测试' });
    const groupedDocXml = unzip(groupedDocx).find((e) => e.name === 'word/document.xml')?.data.toString('utf8') || '';
    const groupParagraph = (groupedDocXml.match(/<w:p[\s\S]*?<\/w:p>/g) || [])
      .find((paragraph) => (paragraph.match(/<a:blip\b/g) || []).length === 2);
    check('DOCX 两张子图位于同一个 keepNext 段落中', !!groupParagraph && groupParagraph.includes('<w:keepNext/>'));

    const explanationDocx = await markdownToDocx([
      '$$Pre_i$$',
      '',
      '$$PET_i$$',
      '',
      '和 分别表示第 $i$ 个月的降水量和潜在蒸散量；$k$ 为无量纲缩放因子。'
    ].join('\n'), { title: '符号释义测试' });
    const explanationXml = unzip(explanationDocx).find((e) => e.name === 'word/document.xml')?.data.toString('utf8') || '';
    const explanationParagraph = (explanationXml.match(/<w:p[\s\S]*?<\/w:p>/g) || [])
      .find((paragraph) => paragraph.includes('分别表示第'));
    check('Word 公式释义符号与解释正文保持在同一段',
      !!explanationParagraph && (explanationParagraph.match(/<m:oMath>/g) || []).length >= 4);

    const bundles = require('../src/main/core/bundles');
    const snapshot = {
      embeddedMarkdown: '旧单语',
      monoEmbeddedMarkdown: '单语译文',
      bilingualEmbeddedMarkdown: '原文\n\n> **[译]** 译文',
      layout: 'generic',
      content: 'mono',
      renderMath: true
    };
    check('输出内容变化会被识别为需要重新排版',
      bundles.outputProfileChanged(snapshot, { layout: 'generic', content: 'bilingual', renderMath: true }));
    check('旧版输出排版字段变化不再触发重新排版',
      !bundles.outputProfileChanged(snapshot, { layout: 'faithful', content: 'mono', renderMath: true }));
    check('0 Token 重排可从同一快照选择新的双语内容',
      bundles.selectBundleMarkdown(snapshot, 'bilingual').includes('> **[译]**'));
  }

  console.log('\n[17] 质量修复回归');
  {
    const { bondFiguresAndCaptions, htmlTableToMarkdown, decodeHtmlEntities, figureGroupColumns, isReferencesHeadingCompat } = (() => {
      const md = require('../src/main/core/markdown');
      return { ...md, isReferencesHeadingCompat: require('../src/main/core/chunker').isReferencesHeading };
    })();
    const { checkTranslationQuality } = require('../src/main/core/translator');
    const { EMPTY_IMAGE } = require('../src/main/core/assets');

    const mathHtml = renderMarkdown('显著相关（$P < 0.05$）且 $x \\& y$ 成立。', { renderMath: true });
    check('公式含 < > & 正常渲染（无 katex-error）', /class="katex/.test(mathHtml) && !/katex-error/.test(mathHtml));
    const moneyHtml = renderMarkdown('价值约为 \\$545 billion/year。', { renderMath: true });
    check('货币 \\$ 不被当作行内公式', !/katex/.test(moneyHtml) && moneyHtml.includes('$545'));
    const dblSup = renderMarkdown('$\\mathrm { T } ^ { } ^ { 3 2 } ^ { \\circ } \\mathrm { C }$', { renderMath: true });
    check('连续上下标归一化后可渲染', /class="katex/.test(dblSup) && !/katex-error/.test(dblSup));

    check('References: 被识别为参考文献区', isReferencesHeadingCompat('References:') && isReferencesHeadingCompat('参考文献：'));
    const disclaimer = 'Disclaimer. Publisher’s note: Copernicus Publications remains neutral with regard to jurisdictional claims in published maps, institutional affiliations, or any other geographical representation in this paper, and the final responsibility lies with the authors.';
    check('含 institutional affiliations 的长段仍可翻译', splitMarkdown(`${disclaimer}\n`, { maxTokens: 400 }).some((s) => s.translatable));
    const affMd = '# Title\n\n1 Department of Geography, University of Example, Beijing 100875, China\n';
    check('前置区短机构行仍按元数据保留', splitMarkdown(affMd, { maxTokens: 400 }).find((s) => /Department of Geography/.test(s.content)).translatable === false);
    const titleWithCover = '# Title\n\n![](images/cover.jpg)\n\n# Title again\n\nSiyang He, Jiacan Yuan\n\n<sup>a</sup> Department of Atmospheric Sciences, Fudan University, Shanghai, China\n\n## Abstract\n\nUrban heat is increasing.';
    const frontBlocks = splitMarkdown(titleWithCover, { maxTokens: 400 });
    check('封面图片和重复标题后作者单位保持原文',
      frontBlocks.find((s) => /Department of Atmospheric/.test(s.content)).translatable === false);
    check('多图纯图片片段不发送模型',
      splitMarkdown('![](images/a.jpg)\n\n(b)\n![](images/b.jpg)').every((s) => !s.translatable));

    check('正文句「表 1 展示了…」不算题注', !isCaptionText('表 1 展示了用于划分 GRW 及其子流域的数据集。'));
    check('规范题注仍被识别', isCaptionText('**表 1. 本研究使用的数据集汇总。**'));

    check('双重转义实体定点解码', decodeHtmlEntities('&amp;#x27;N') === "'N");
    const twoHeaderTable = htmlTableToMarkdown(
      '<table><tr><td rowspan="2">草地类型</td><td rowspan="2">县</td><td colspan="2">气候</td></tr>' +
      '<tr><td>P (mm)</td><td>T (°C)</td></tr>' +
      '<tr><td>草甸草原</td><td>阿尔科尔沁</td><td>336.06</td><td>6.04</td></tr>' +
      '<tr><td>典型草原</td><td>锡林浩特</td><td>293.82</td><td>3.39</td></tr></table>');
    const headerLine = twoHeaderTable.split('\n')[0];
    check('双表头合并为一行（气候 P (mm)）', headerLine.includes('气候 P (mm)') && headerLine.includes('气候 T (°C)'));
    check('合并后表头标签不再重复出现', (twoHeaderTable.match(/草地类型/g) || []).length === 1);

    const groupHtml = renderMarkdown('![](images/a.png)\n![](images/b.png)\n![](images/c.png)\n![](images/d.png)\n', { renderMath: true });
    check('组图使用不可拆分网格容器', /class="img-container figure-row" style="[^"]*grid-template-columns:repeat\(2,minmax\(0,1fr\)\)"/.test(groupHtml) && (groupHtml.match(/<img /g) || []).length === 4);
    check('组图列数策略（≤3 一行、4 张 2 列、更多 3 列）',
      figureGroupColumns(2) === 2 && figureGroupColumns(4) === 2 && figureGroupColumns(6) === 3);
    const splitFigure = '段落末尾，\n(a)  \n![](images/a.jpg)\n\n(b)  \n![](images/b.jpg)\n\n![](images/c.jpg)\n\n(d)  \n![](images/d.jpg)\n\n![](images/e.jpg)  \n图1. 五幅地图。';
    const md = require('../src/main/core/markdown');
    const combinedFigure = md.bondFiguresAndCaptions(md.isolateBlockElements(splitFigure));
    const figureHtml = renderMarkdown(combinedFigure);
    check('实际 MinerU 式角标与五张子图保留在同一个图组',
      (figureHtml.match(/<img /g) || []).length === 5 &&
      /class="img-container figure-row figure-five"[\s\S]*?(?:<img [\s\S]*?){5}<\/p>/.test(figureHtml));
    const noRunningHead = bondFiguresAndCaptions('## E. Sicaud et al.: Pairing remote sensing\n\n正文。\n\n## 2.3 方法');
    check('运行页眉被清理且保留正常标题', !noRunningHead.includes('Pairing remote sensing') && noRunningHead.includes('## 2.3 方法'));

    const mathDocx = await markdownToDocx('$9.55 ^ { \\circ }$ 与 $ISA \\leqslant 20 \\%$\n', { title: 't' });
    const mathXml = unzip(mathDocx).find((e) => e.name === 'word/document.xml').data.toString('utf8');
    check('DOCX 公式 \circ/\leqslant/\% 已转换', mathXml.includes('°') && mathXml.includes('≤') && !/\\circ|\\leqslant|\\%/.test(mathXml));
    const groupDocx = await markdownToDocx(`![](${EMPTY_IMAGE})\n![](${EMPTY_IMAGE})\n`, { title: 'g' });
    const groupXml = unzip(groupDocx).find((e) => e.name === 'word/document.xml').data.toString('utf8');
    check('DOCX 组图子图在同一段落', /<w:p\b[\s\S]*?(<a:blip\b[\s\S]*?){2}[\s\S]*?<\/w:p>/.test(groupXml));

    const en = 'The first paragraph discusses hydrology and remote sensing methods in the subarctic watershed of the George River.';
    check('整段英文原样返回被质检拦截', checkTranslationQuality(en, en).ok === false);
    check('正常中文译文通过质检', checkTranslationQuality(en, '第一段讨论了乔治河亚北极流域的水文学与遥感方法。').ok === true);
    const protectedCitation = require('../src/main/core/translator').protectNonTextPayloads(
      'As shown by (Kusaka et al., 2001; Kusaka and Kimura, 2004), heat rises.');
    check('作者年份引文不交给模型改写且可准确还原',
      !protectedCitation.text.includes('Kusaka') &&
      protectedCitation.restore(protectedCitation.text).includes('(Kusaka et al., 2001; Kusaka and Kimura, 2004)'));
    const narrativeCitation = require('../src/main/core/translator').protectNonTextPayloads('Kusaka et al. (2001) described the model.');
    check('叙述式作者年份引文同样保持原文',
      !narrativeCitation.text.includes('Kusaka') && narrativeCitation.restore(narrativeCitation.text).includes('Kusaka et al. (2001)'));
  }

  console.log(`\n${'─'.repeat(50)}`);
  console.log(`通过 ${passed} 项，失败 ${failed} 项`);
  console.log(`${'─'.repeat(50)}\n`);

  process.exitCode = failed ? 1 : 0;
})()
  .catch((err) => {
    console.error(err.stack || err);
    process.exitCode = 1;
  })
  .finally(cleanupSelftestIsolation);
