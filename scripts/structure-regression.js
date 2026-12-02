'use strict';
const assert = require('node:assert/strict');
const { checkTranslationQuality, protectNonTextPayloads } = require('../src/main/core/translator');
const { renderMath } = require('../src/main/core/markdown');
const inlineDefinitions = String.raw`\begin{array}{r}{a=\frac{1}{2},b=\frac{3}{4}}\end{array}`;
const wrappedDefinitions = renderMath(inlineDefinitions, false);
assert.ok((wrappedDefinitions.match(/class="katex-base"/g) || []).length > 1);
assert.equal((wrappedDefinitions.match(/class="mfrac"/g) || []).length, 2);
assert.doesNotMatch(wrappedDefinitions, /class="mtable"/);
assert.match(renderMath(inlineDefinitions, true), /mtable/);
assert.match(renderMath(inlineDefinitions, false, false), /begin/);
for (const actualArray of [
  String.raw`\begin{array}{r}a=1\\b=2\end{array}`,
  String.raw`\begin{array}{rl}a&b\end{array}`,
  String.raw`\begin{array}{r}\begin{array}{r}a\\b\end{array}\end{array}`,
  String.raw`\begin{array}{r}\hline a\end{array}`
]) assert.match(renderMath(actualArray, false), /mtable/);
console.log('PASS inline single-cell definition arrays wrap without changing fractions or actual matrices');
const cases = [
  ['heading lost', '## Methods', '方法', false],
  ['heading level changed', '## Methods', '# 方法', false],
  ['heading preserved', '## Methods', '## 方法', true],
  ['distance from sea is not elevation', 'Lakes more than 195 meters from the sea.', '距海平面195米以上的湖泊。', false],
  ['coastal distance retained', 'Lakes more than 195 meters from the sea.', '距海岸超过195米的湖泊。', true],
  ['Chinese phase ordinal', 'The total loss during Phase 2 is defined as:', '第二阶段的总损失定义为：', true],
  ['wrong Chinese phase ordinal', 'The total loss during Phase 2 is defined as:', '第三阶段的总损失定义为：', false],
  ['season month ranges', 'The season is December–February.', '该季节为12月–2月。', true],
  ['amplitude unity', 'The amplitude ratio is close to unity.', '振幅比接近1。', true],
  ['numeric path lengths', 'Routes of length one and length two or three.', '长度为1和长度为2或3的路径。', true],
  ['inline variable formatting', 'The flow into node n at time t.', '时间 $t$ 流入节点 $n$ 的流量。', true],
  ['invented formula', 'The flow into node n at time t.', '时间 $t+1$ 流入节点 $n$ 的流量。', false],
  ['unit language and spacing', 'The sample weighed 12.5 kg.', '样品重12.5千克。', true],
  ['unit change', 'The sample weighed 12.5 kg.', '样品重12.5克。', false],
  ['unit spacing', 'The sample contained 1.25 mg.', '样品含1.25mg。', true],
  ['shared physical unit', 'Elevation medians were 483 and 527 m.', '高程中位数为483米和527米。', true],
  ['shared physical unit wrong', 'Elevation medians were 483 and 527 m.', '高程中位数为483厘米和527米。', false],
  ['parenthesized physical range', 'Precipitation was (1200–1600) mm.', '降水量为（1200–1600毫米）。', true],
  ['temperature degree glyphs', 'Temperature was 20 °C.', '温度为20◦C。', true],
  ['shared precipitation range', 'TAP increased from 700 to 800 mm.', 'TAP从700毫米升至800毫米。', true],
  ['year is not the beginning of a physical range', 'Area rose from 23.59 km in 2000 to 109.44 km in 2020.', '面积从2000年的23.59公里增加到2020年的109.44公里。', true],
  ['Chinese rise verb is not a volume unit', 'The value increased from -5 to -4.', '数值从-5升至-4。', true],
  ['preposed iteration count', 'The maximum was 1000 iterations.', '最大迭代次数1000。', true],
  ['fatality count', 'There were 20,000 fatalities.', '有20000人丧生。', true],
  ['comma list is not a thousand group', 'Buffers were 100, 300, and 500 m.', '缓冲区为100、300和500米。', true],
  ['written corridor count', 'There are eight corridors.', '共有8条廊道。', true],
  ['Chinese written corridor count', 'There are eight corridors and two sites.', '共有八条廊道和两座站点。', true],
  ['Chinese comparative count', 'The two variables were analyzed.', '对二者进行了分析。', true],
  ['indefinite article translated as classifier', 'A sample was selected.', '选择了一个样本。', true],
  ['method stages and contexts', 'The two-stage framework has two major methodological advancements. The first stage is trained, then the second stage is adapted at two different geographical contexts in three ways.', '两阶段框架包含两项主要方法学改进。第一阶段进行训练，随后第二阶段在两个不同地理背景中以三个方面进行适配。', true],
  ['survey people classifier', 'The survey included 834 residents.', '调查包括834名居民。', true],
  ['walking trip count', 'There were 287,096 walking trips.', '共有287096次步行出行。', true],
  ['HTML entities are not quantities', 'Young&#x27;s modulus was 2.10E+11.', '杨氏模量为2.10E+11。', true],
  ['hierarchical section number', '## 5.4.1 Impacts\n\nThe result follows Section 5.4.1.', '## 5.4.1 影响\n\n结果遵循第5.4.1节。', true],
  ['wrong written corridor count', 'There are eight corridors.', '共有9条廊道。', false],
  ['OCR split count noun', 'Farms were distributed across four mu nicipalities.', '农场分布于4个市镇。', true],
  ['OCR split count noun changed', 'Farms were distributed across four mu nicipalities.', '农场分布于3个市镇。', false],
  ['model and descriptor counts', 'Two models use three landscape descriptors.', '两个模型使用三个景观描述符。', true],
  ['model and descriptor counts changed', 'Two models use three landscape descriptors.', '两个模型使用四个景观描述符。', false],
  ['algorithm run count', 'There are 10 algorithm runs.', '共有10次算法运行。', true],
  ['duration is not a run count', 'Continuous 24-hour operation.', '连续运行24小时。', true],
  ['clock without minutes', 'The image was acquired at 10 a.m.', '影像采集于上午10点。', true],
  ['year first calendar date', 'The image was acquired on 2024 July 26.', '影像采集于2024年7月26日。', true],
  ['dated range equivalent', 'From 22 April 2023 to 31 May 2024.', '从2023年4月22日至2024年5月31日。', true],
  ['ordinal day month range', 'Measurements were taken from May 28th to 30th in 2019.', '测量采集于2019年5月28日至30日。', true],
  ['ordinal day month range changed', 'Measurements were taken from May 28th to 30th in 2019.', '测量采集于2019年5月28日至31日。', false],
  ['wrong range endpoint', 'From 22 April 2023 to 31 May 2024.', '从2023年4月22日至2024年5月30日。', false],
  ['subfigure parenthesis', 'Figure 2a presents the estimates.', '图2(a)呈现估计结果。', true],
  ['US numeric calendar date', 'Start Date: 07/26/2024.', '开始日期：2024年7月26日。', true],
  ['European numeric calendar date', 'The scene date was 9.06.2018.', '场景日期为2018年6月9日。', true],
  ['shared month years', 'June in 2019 and June in 2020.', '2019和2020年6月。', true],
  ['permutation count', 'There were 999 permutations.', '共进行999次置换。', true],
  ['percentage near event noun', 'The measurements 5% and 7% were significant.', '测量结果5%和7%显著。', true],
  ['annual rate retained', 'The cost was 12 million per year.', '成本为每年1200万。', true],
  ['annual each year retained', 'The sample is collected each year.', '样品每年采集。', true],
  ['annual rate invented', 'The storage was 12 tons, worth 3 million per year.', '每年储量为12吨，价值每年300万。', false],
  ['mixed-language annual rate invented', 'The storage was 12 tons, worth 3 million per year.', '每年储量为12吨，价值3 million/year。', false],
  ['Unicode minus preserved', 'The effect was −12.5%.', '该效应为-12.5%。', true],
  ['Unicode minus lost', 'The effect was −12.5%.', '该效应为12.5%。', false],
  ['uncertainty preserved', 'The estimate was 12.5 ± 0.3.', '估计值为12.5 +/- 0.3。', true],
  ['uncertainty lost', 'The estimate was 12.5 ± 0.3.', '估计值为12.5和0.3。', false],
  ['OCR decimal spacing', 'The earthquake magnitudes were 5. 0 and 4. 8.', '地震震级分别为5.0和4.8。', true],
  ['OCR decimal changed', 'The earthquake magnitudes were 5. 0 and 4. 8.', '地震震级分别为5.0和4.9。', false],
  ['attached scientific reference', 'Table5 shows the reconstructed system.', '表5展示了重建系统。', true],
  ['alphanumeric scientific level', 'GEDI Level 2A data and cluster C1 were used.', '使用GEDI 2A级数据与第1簇。', true],
  ['qualified month year', 'The June heatwave in 2018 was compared with June in 2019 and June in 2020.', '2018年6月的热浪与2019年6月和2020年6月进行比较。', true],
  ['month range variants', 'The minimum occurred from March to July and blooms occurred in August–October.', '最低值发生在3月至7月，藻华发生在8–10月。', true],
  ['observation count ellipsis', 'There were 530 valid satellite observations, 114 measurements (~3%) and 30 (~1%).', '共有530次有效卫星观测、114次测量（约3%）和30次（约1%）。', true],
  ['observation count noun follows pair', 'There were 114 (~3%) and 30 (~1%) measurements.', '共有114次（约3%）和30次（约1%）测量。', true],
  ['satellite identifier is not an event count', 'Sentinel-2 observations provide evidence.', 'Sentinel-2观测提供证据。', true],
  ['Chinese written calendar months', 'The period is March to July.', '期间为三月至七月。', true],
  ['year before percent list', 'The shares were 28.64% in 2000 and 33.00% in 2020.', '占比在2000年为28.64%，2020年为33.00%。', true],
  ['capital modal may', 'May cause a temperature increase.', '可能导致温度升高。', true],
  ['month sparse list is not full range', 'Samples were taken in March and July.', '样品采集于3月至7月。', false],
  ['day first range', 'The period was 5 July to 22 July 2024.', '期间为2024年7月5日至22日。', true],
  ['cross month range', 'The period was October 24 to November 4, 2024.', '期间为2024年10月24日至11月4日。', true],
  ['reference before year is not decimal', 'Table 3. 2020 results.', '表3. 2020年结果。', true],
  ['defined annual climate abbreviation', 'MAP is the major predictor.', '年均降水量（MAP）是主要预测因子。', true],
  ['HTML row lost', '<table><tr><td>Forest</td></tr><tr><td>Lake</td></tr></table>', '<table><tr><td>森林</td></tr></table>', false],
  ['HTML column lost', '<table><tr><td>Forest</td><td>Lake</td></tr></table>', '<table><tr><td>森林</td></tr></table>', false],
  ['merged cell changed', '<table><tr><td colspan="2">Forest</td></tr></table>', '<table><tr><td>森林</td></tr></table>', false],
  ['HTML values swapped', '<table><tr><td>10</td><td>20</td></tr></table>', '<table><tr><td>20</td><td>10</td></tr></table>', false],
  ['Markdown values swapped', '| Forest | Lake |\n| --- | --- |\n| 10 | 20 |', '| 森林 | 湖泊 |\n| --- | --- |\n| 20 | 10 |', false],
  ['Markdown row lost', '| Type | Value |\n| --- | --- |\n| Forest | High |\n| Lake | Low |', '| 类型 | 数值 |\n| --- | --- |\n| 森林 | 高 |', false],
  ['HTML table preserved', '<table><tr><td colspan="2">Forest</td></tr><tr><td>10</td><td>20</td></tr></table>', '<table><tr><td colspan="2">森林</td></tr><tr><td>10</td><td>20</td></tr></table>', true]
];
let failed = 0;
for (const [name, source, output, expected] of cases) {
  try { assert.equal(checkTranslationQuality(source, output).ok, expected); console.log(`PASS ${name}`); }
  catch { failed++; console.error(`FAIL ${name}`); }
}
const code = 'The function `print(x)` is used.\n\n```python\nprint("hello")\n```';
const protectedCode = protectNonTextPayloads(code);
try { assert.doesNotMatch(protectedCode.text, /print\(/); assert.equal(protectedCode.restore(protectedCode.text), code); console.log('PASS code is protected'); }
catch { failed++; console.error('FAIL code is protected'); }
const { extractTitle } = require('../src/main/core/text');
assert.equal(extractTitle('# 第11届国际会议\n\n# 交通数据采集'), '交通数据采集');
const { renderMarkdown, bondFiguresAndCaptions, isolateBlockElements } = require('../src/main/core/markdown');
const { normalizeTableCaptionOrder } = require('../src/main/core/markdown');
const reversedCaption = 'Pollutantloadandreductionratebeforeandafterreconstruction. Table5\n\n<table><tr><td>COD</td></tr></table>';
assert.match(normalizeTableCaptionOrder(reversedCaption), /^Table 5\. Pollutantload/);
assert.match(normalizeTableCaptionOrder('改造前后的污染物负荷及削减率。表 5\n\n<table><tr><td>COD</td></tr></table>'), /^表 5\. 改造/);
const ordinaryReference = 'The comparison is described in Table 5\n\n<table><tr><td>COD</td></tr></table>';
assert.equal(normalizeTableCaptionOrder(ordinaryReference), ordinaryReference);
const panels = 'A\n![](a.png)\n\nB\n![](b.png)\n\nC\n![](c.png)\n\nFig. 1. Results';
const grouped = renderMarkdown(bondFiguresAndCaptions(isolateBlockElements(panels)));
assert.equal((grouped.match(/class="figure"/g) || []).length, 1);
assert.match(grouped, /class="[^"]*figure-row/);
console.log('PASS conference title and bare-letter panels');
assert.equal(require('../src/main/core/chunker').isTranslatable('<table><tr><td>1.25</td><td>3.75</td></tr></table>'), false);
assert.equal(checkTranslationQuality('The condition $x>0$ holds when $y<1$.', '当 $y<1$ 时，条件 $x>0$ 成立。').ok, true);
assert.equal(checkTranslationQuality('First $x>0$.\n\nSecond $y<1$.', '第一 $y<1$。\n\n第二 $x>0$。').ok, false);
const numbers = protectNonTextPayloads('The result is 12.5%, with 42 samples.', { numbers: true });
assert.doesNotMatch(numbers.text, /12\.5|\b42\b/);
assert.equal(numbers.restore(numbers.text), 'The result is 12.5%, with 42 samples.');
console.log('PASS numeric-only tables, inline math grammar and numeric payloads');
const scaled = protectNonTextPayloads('The cost was 2 million dollars.', { numbers: true });
assert.doesNotMatch(scaled.text, /million|2000000/);
assert.equal(scaled.restore(scaled.text), 'The cost was 2000000 dollars.');
assert.equal(checkTranslationQuality('The cost was 2 million.', '成本为2万。').ok, false);
console.log('PASS strict retry protects the entire scaled quantity');
const groupedQuantity = protectNonTextPayloads('The limit was 28, 683 units.', { numbers: true });
assert.equal((groupedQuantity.text.match(/PPTOR_NUM_/g) || []).length, 1);
assert.equal(groupedQuantity.restore(groupedQuantity.text), 'The limit was 28,683 units.');
const date = protectNonTextPayloads('Collected on April 23, 2012.', { numbers: true });
assert.doesNotMatch(date.text, /April|2012/);
assert.equal(date.restore(date.text), 'Collected on April 23, 2012.');
console.log('PASS strict retry keeps calendar dates together');
for (const rows of [2, 5, 13]) for (const columns of [2, 4, 9]) {
  const grid = `<table><tr>${Array.from({ length: columns }, (_, c) => `<th>Feature ${c}</th>`).join('')}</tr>${Array.from({ length: rows }, (_, r) => `<tr>${Array.from({ length: columns }, (_, c) => `<td>${r * columns + c + 0.25}</td>`).join('')}</tr>`).join('')}</table>`;
  assert.equal(checkTranslationQuality(grid, grid.replace(/Feature/g, '特征')).ok, true);
  assert.equal(checkTranslationQuality(grid, grid.replace(/<td>[\d.]+<\/td>/, '')).ok, false);
}
for (const [word, number] of [['four', 4], ['seven', 7], ['twelve', 12]]) {
  assert.equal(checkTranslationQuality(`The evaluation uses stage ${word}.`, `评估使用第${number}阶段。`).ok, true);
  assert.equal(checkTranslationQuality(`The evaluation uses stage ${word}.`, `评估使用第${number + 1}阶段。`).ok, false);
}
console.log('PASS table dimension matrix and general scientific number cases');
for (const caption of ['Fig. 4. Comparison', '图 4：比较']) {
  const panelsWithText = `![](a.png)\n\n(a) First result 12.5%.\n\n![](b.png)\n\n(b) Second result 23.5%.\n${caption}`;
  const output = renderMarkdown(bondFiguresAndCaptions(isolateBlockElements(panelsWithText)));
  assert.equal((output.match(/class="figure"/g) || []).length, 1);
  assert.match(output, /First result 12\.5%/);
  assert.match(output, /Second result 23\.5%/);
  const before = renderMarkdown(bondFiguresAndCaptions(isolateBlockElements(`${caption}\n\n![](a.png)\n\n(a) First result 12.5%.\n\n![](b.png)\n\n(b) Second result 23.5%.`)));
  assert.equal((before.match(/class="figure"/g) || []).length, 1);
  assert.match(before, /First result 12\.5%/);
  assert.match(before, /Second result 23\.5%/);
}
console.log('PASS described subpanels stay with their shared figure caption');
const { inferHtmlTableHeaderRows } = require('../src/main/core/markdown');
const header = '<tr><td>Alpha</td><td>Beta</td><td>Gamma</td></tr>';
const data = Array.from({ length: 20 }, (_, i) => `<tr><td>S${i}</td><td>${i + .25}</td><td>${i + .5}</td></tr>`).join('');
assert.equal(inferHtmlTableHeaderRows(`<table>${header}${data}</table>`), 1);
assert.equal(inferHtmlTableHeaderRows(`<table>${data}</table>`), 0);
assert.equal(inferHtmlTableHeaderRows('<table><tr><td>Alpha</td><td>Beta</td></tr><tr><td>A</td><td>B</td></tr></table>'), 0);
assert.equal(inferHtmlTableHeaderRows('<table><tr><td rowspan="2">Time period</td><td colspan="3">Identification rate</td></tr><tr><td>0.1</td><td>0.2</td><td>0.3</td></tr><tr><td>1-2</td><td>0.5</td><td>0.6</td><td>0.7</td></tr></table>'), 2);
assert.equal(inferHtmlTableHeaderRows('<table><tr><td rowspan="35">Group A</td><td colspan="3">Results</td></tr><tr><td>0.1</td><td>0.2</td><td>0.3</td></tr></table>'), 0);
for (const count of [2, 3, 4, 5, 6, 8]) {
  const pieces = Array.from({ length: count }, (_, i) => `![](panel${i}.png)\n\n${String.fromCharCode(97 + i)}) Panel ${i + 1}.`);
  const withHeads = pieces.join('\n\n## Smith et al.: Running page header\n\n') + '\n\nFig. 2. Combined result';
  const html = renderMarkdown(bondFiguresAndCaptions(isolateBlockElements(withHeads)));
  assert.equal((html.match(/class="figure"/g) || []).length, 1);
  assert.equal((html.match(/<img\b/g) || []).length, count);
  assert.doesNotMatch(html, /Running page header/);
  assert.match(html, new RegExp(`Panel ${count}`));
}
const separate = renderMarkdown(bondFiguresAndCaptions(isolateBlockElements('![](one.png)\n\nFig. 1. Independent\n\n![](two.png)\n\nFig. 2. Independent')));
assert.equal((separate.match(/class="figure"/g) || []).length, 2);
console.log('PASS generic table-header inference, split-panel matrix and independent figures');
const { inlineMarkdownImages } = require('../src/main/core/assets');
const { attachImageLayout } = require('../src/main/core/parser');
for (const columns of [2, 3, 4]) {
  const count = columns * 2;
  const images = Array.from({ length: count }, (_, i) => ({ name: `images/p${i}.png`, data: Buffer.from(`panel-${i}`) }));
  const items = images.map((image, i) => ({ type: 'image', img_path: image.name, page_idx: 2, bbox: [(i % columns) * 200, Math.floor(i / columns) * 180, (i % columns) * 200 + 150, Math.floor(i / columns) * 180 + 120] }));
  attachImageLayout(images, [{ name: 'paper_content_list.json', data: Buffer.from(JSON.stringify(items)) }]);
  const columnFirst = Array.from({ length: columns }, (_, c) => [c, c + columns]).flat();
  const input = columnFirst.map(i => `![](${images[i].name})`).join('\n\n') + '\n\nFig. 3. Panels';
  const embedded = String(inlineMarkdownImages(input, images));
  const decoded = [...embedded.matchAll(/src="data:image\/png;base64,([^"]+)"/g)].map(match => Buffer.from(match[1], 'base64').toString());
  assert.deepEqual(decoded, images.map((_, i) => `panel-${i}`));
  assert.match(embedded, new RegExp(`data-pptor-columns="${columns}"`));
  const rendered = renderMarkdown(bondFiguresAndCaptions(isolateBlockElements(embedded)));
  assert.equal((rendered.match(/class="figure"/g) || []).length, 1);
  assert.match(rendered, new RegExp(`grid-template-columns:repeat\\(${columns},`));
  const noMetadata = images.map(({ layout, ...image }) => image);
  const unchanged = String(inlineMarkdownImages(input, noMetadata));
  assert.deepEqual([...unchanged.matchAll(/base64,([^)]*)/g)].map(match => Buffer.from(match[1], 'base64').toString()), columnFirst.map(i => `panel-${i}`));
}
console.log('PASS spatial panel order and original grid columns across three layouts');
const marker = protectNonTextPayloads('The method is $x^2$ with 14 measurements.', { numbers: true });
const statistic = protectNonTextPayloads('The value was 32.7 ± 20.4 g (mean ± SD).');
assert.doesNotMatch(statistic.text, /mean\s*±\s*SD/);
assert.equal(statistic.restore(statistic.text), 'The value was 32.7 ± 20.4 g (mean ± SD).');
const months = protectNonTextPayloads('Surveys were conducted between April and June. The final visit was March. May cause a change.', { numbers: true });
assert.doesNotMatch(months.text, /April|June|March/);
assert.match(months.text, /May cause/);
assert.equal(months.restore(months.text), 'Surveys were conducted between April and June. The final visit was March. May cause a change.');
assert.throws(() => months.restore(months.text.replace(/\[\[PPTOR_DATE_\d+\]\]/, '')), /保留/);
assert.equal(marker.restore(marker.text.replace(/(\[\[PPTOR_NUM_\d+)\]\]/g, '$1]')), 'The method is $x^2$ with 14 measurements.');
assert.throws(() => marker.restore(marker.text.replace(/\[\[PPTOR_NUM_\d+\]\]/g, '')), /保留/);
process.exitCode = failed ? 1 : 0;
