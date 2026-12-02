'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');

const translator = require('../src/main/core/translator');
const CONFIG = {
  baseUrl: 'https://offline.invalid/v1',
  apiKey: 'test-only',
  model: 'translation-quality-test',
  sourceLang: 'en',
  targetLang: 'zh',
  maxRetries: 3,
  concurrency: 1
};

function setFetchMock(responses) {
  let calls = 0;
  const requests = [];
  global.fetch = async (url, options) => {
    assert.match(String(url), /^https:\/\/offline\.invalid\//);
    requests.push(JSON.parse(options.body));
    const supplied = responses[calls++];
    const response = typeof supplied === 'function' ? supplied(requests.at(-1)) : supplied;
    assert.ok(response, 'unexpected mocked translation request');
    return {
      ok: true,
      status: 200,
      text: async () => JSON.stringify({
        choices: [{
          finish_reason: response.finishReason || 'stop',
          message: { content: response.content }
        }]
      })
    };
  };
  return { requests, calls: () => calls };
}

async function initCache(root, name) {
  const dir = path.join(root, name);
  await fs.mkdir(dir, { recursive: true });
  await translator.initCache(dir);
  return dir;
}

async function run() {
  for (const unit of ['nm', 'nanometres', 'nanometers']) {
    assert.equal(translator.checkTranslationQuality('Peaks at 752 ' + unit + ' and 812 ' + unit + '.', '峰位为 752 纳米和 812 纳米。').ok, true);
    assert.equal(translator.checkTranslationQuality('Peaks at 752 ' + unit + ' and 812 ' + unit + '.', '峰位为 752 纳米和 812 微米。').ok, false);
  }
  for (const unit of ['μm', 'µm', 'um', 'micrometres']) {
    assert.equal(translator.checkTranslationQuality('A width of 20 ' + unit + '.', '宽度为 20 微米。').ok, true);
  }
  const temp = await fs.mkdtemp(path.join(os.tmpdir(), 'pptor-translation-quality-'));
  const oldFetch = global.fetch;
  try {
    for (const [source, target] of [
      ['Sediment export ranged from 0 to 7957.57 t/ha, averaging 22.65 t/ha.', '泥沙输出量在0到7957.57吨/公顷之间，平均为22.65吨/公顷。'],
      ['These two scenarios have consistent patterns.', '这两种情景的模式一致。'],
      ['The three alternatives were compared.', '比较了这三种备选方案。']
    ]) {
      assert.equal(translator.checkTranslationQuality(source, target).ok, true);
    }
    assert.equal(translator.checkTranslationQuality('Sediment export was 22.65 t/ha.', '泥沙输出量为22.65公斤/公顷。').ok, false);
    assert.equal(translator.checkTranslationQuality('These two scenarios have consistent patterns.', '这三种情景的模式一致。').ok, false);
    for (const [source, target] of [
      ['The model combines two-dimensional maps and three dimensional measurements.', '模型结合二维地图和三维测量。'],
      ['A one-dimensional model was compared with a 3D model.', '比较了一维模型和三维模型。'],
      ['Measurements used four plots across three parks at three selected times.', '测量在三个公园的四个样地进行，选取三个时间点。'],
      ['The authors declare that they have no known competing financial interests or personal relationships that could have appeared to influence the work reported in this paper.', '作者声明，他们没有已知的可能影响本文报道工作的财务利益或个人关系。']
    ]) assert.equal(translator.checkTranslationQuality(source, target).ok, true, source);
    assert.equal(translator.checkTranslationQuality('The model used three-dimensional data.', '模型使用二维数据。').ok, false);
    assert.equal(translator.checkTranslationQuality('Measurements used four plots across three parks at three selected times.', '测量在三个公园的五个样地进行，选取三个时间点。').ok, false);
    assert.equal(translator.checkTranslationQuality('The study evaluates urban geometry, canopy structure, radiation, soil moisture, wind and temperature. '.repeat(8), '研究评估城市几何。').ok, false);
    const definitionText = 'Grain for Green (GFG). Quality of Life (QOL). State of the Art (SOTA). Integrated Valuation of Ecosystem Services and Trade-offs (InVEST). Nash-Sutcliffe efficiency (NSE). QOL (Quality of Life). Alice visited the country (China). Wrong name (XYZ).';
    const expanded = translator.extractDocumentDefinitions([{ content: definitionText }]).abbreviations;
    for (const abbreviation of ['GFG', 'QOL', 'SOTA', 'InVEST', 'NSE']) {
      assert.ok(expanded.some(term => term.endsWith(`(${abbreviation})`)), abbreviation);
    }
    assert.ok(!expanded.some(term => /\(China\)|\(XYZ\)/.test(term)));
    assert.equal(translator.checkTranslationQuality('# A decade of Sentinel-2 observations', '# 十年Sentinel-2观测').ok, true);
    assert.equal(translator.checkTranslationQuality('The observations span two decades.', '观测跨越20年。').ok, true);
    assert.equal(translator.checkTranslationQuality('The observations span three decades.', '观测跨越三十年。').ok, true);
    assert.equal(translator.checkTranslationQuality('The sample included 25 plots.', '样本包括二十五个样地。').ok, true);
    assert.equal(translator.checkTranslationQuality('The sample included 25 plots.', '样本包括三十五个样地。').ok, false);
    assert.equal(translator.checkTranslationQuality('The observations span two decades.', '观测跨越10年。').ok, false);
    for (const [source, target] of [
      ['The Sentinel-2 mission collects satellite observations.', '哨兵-2任务收集卫星观测。'],
      ['The lagoon comprises two sub-basins.', '潟湖由两个子潟湖组成。'],
      ['Three nested domains were used in the model.', '模型采用三个嵌套域。'],
      ['The dam is located in Three Gorges.', '大坝位于三峡。'],
      ['The response includes both near-ground humidity and vertical redistribution.', '响应包括近地湿度和垂直再分配两种途径。'],
      ['The periods were compared between the periods 2016–2021 and 2022–2025, corresponding to pre- and postchange regimes.', '比较2016–2021和2022–2025两个时期，这两个时期分别对应变化前后。']
    ]) assert.equal(translator.checkTranslationQuality(source, target).ok, true, source);
    assert.equal(translator.checkTranslationQuality('The temperature was -2 degrees.', '温度为2度。').ok, false);
    assert.equal(translator.checkTranslationQuality('The lagoon comprises two sub-basins.', '潟湖由三个子潟湖组成。').ok, false);
    assert.equal(translator.checkTranslationQuality('The response includes both near-ground humidity and vertical redistribution.', '响应包括近地湿度和垂直再分配三种途径。').ok, false);
    assert.equal(translator.checkTranslationQuality('The periods were compared between the periods 2016–2021 and 2022–2025.', '比较2016–2021和2022–2026两个时期。').ok, false);
    assert.equal(translator.checkTranslationQuality('Both scales and all profiles were evaluated.\n\nThe response was observed.', '两种尺度和所有轮廓进行了评估。\n\n观察响应时另有两个参数。').ok, false);
    await initCache(temp, 'table-template');
    const tableSource = '# Results\n\n<table><tr><th>Type</th><th>Value</th></tr><tr><td rowspan="2">Forest</td><td>123.456</td></tr><tr><td>789.123</td></tr></table>';
    const tableMock = setFetchMock([request => {
      const prompt = request.messages.find(message => message.role === 'user').content;
      assert.doesNotMatch(prompt, /123\.456|789\.123|<table|rowspan/);
      const payload = JSON.parse(prompt.slice(prompt.indexOf('{')));
      return { content: JSON.stringify({ body: payload.body.replace('Results', '结果'), cells: payload.cells.map(cell => ({ Type: '类型', Value: '数值', Forest: '森林' })[cell]) }) };
    }]);
    const tableTranslation = await translator.translateSegments([{ id: 0, content: tableSource, translatable: true }], CONFIG);
    assert.equal(tableMock.calls(), 1);
    assert.equal(tableTranslation.get(0), tableSource.replace('Results', '结果').replace('Type', '类型').replace('Value', '数值').replace('Forest', '森林'));
    assert.equal(tableTranslation.failedIds, undefined);
    await initCache(temp, 'table-structure-repair');
    const repairMock = setFetchMock([
      { content: JSON.stringify({ body: '# 结果\n\n[[PPTOR_TABLE_1]]', cells: ['类型'] }) },
      request => {
        const prompt = request.messages.find(message => message.role === 'user').content;
        assert.match(request.messages[0].content, /表格文字译文结构不完整/);
        const payload = JSON.parse(prompt.slice(prompt.indexOf('{')));
        return { content: JSON.stringify({ body: payload.body.replace('Results', '结果'), cells: payload.cells.map(cell => ({ Type: '类型', Value: '数值', Forest: '森林' })[cell]) }) };
      }
    ]);
    const repaired = await translator.translateSegments([{ id: 0, content: tableSource, translatable: true }], CONFIG);
    assert.equal(repairMock.calls(), 2);
    assert.equal(repaired.failedIds, undefined);
    assert.equal(repaired.metrics.qualityRetries, 1);
    const unitPayload = translator.prepareTranslationPayload('<table><tr><td>Electricity consumption</td><td>10,000 kWh</td><td>10,000 CNY</td></tr></table>');
    const unitInput = JSON.parse(unitPayload.input);
    assert.deepEqual(unitInput.cells, ['Electricity consumption']);
    const restoredUnits = unitPayload.restore(JSON.stringify({ body: unitInput.body, cells: ['用电量'] }));
    assert.match(restoredUnits, /10,000 kWh/);
    assert.match(restoredUnits, /10,000 CNY/);
    await initCache(temp, 'table-json-negotiation');
    let negotiationCalls = 0;
    const unsupportedConfig = { ...CONFIG, model: 'json-negotiation-test' };
    global.fetch = async (_url, options) => {
      const request = JSON.parse(options.body);
      if (++negotiationCalls === 1) {
        assert.deepEqual(request.response_format, { type: 'json_object' });
        return new Response(JSON.stringify({ error: { message: 'response_format is not supported' } }), { status: 400 });
      }
      assert.equal(request.response_format, undefined);
      const user = request.messages.find(message => message.role === 'user').content;
      const payload = JSON.parse(user.slice(user.indexOf('{')));
      return new Response(JSON.stringify({ choices: [{ message: { content: JSON.stringify({ body: payload.body.replace('Results', '结果'), cells: payload.cells.map(cell => ({ Type: '类型', Value: '数值', Forest: '森林' })[cell]) }) }, finish_reason: 'stop' }] }));
    };
    const negotiated = await translator.translateSegments([{ id: 0, content: tableSource, translatable: true }], unsupportedConfig);
    assert.equal(negotiationCalls, 2);
    assert.equal(negotiated.failedIds, undefined);

    await initCache(temp, 'long-table-batches');
    const longTable = '<table><tr><th>Measurement</th><th>Value</th></tr>' + Array.from({ length: 240 }, (_, i) => `<tr><td>Measurement ${i}</td><td>${i + .25}</td></tr>`).join('') + '</table>';
    const translateCells = request => {
      const prompt = request.messages.find(message => message.role === 'user').content;
      const payload = JSON.parse(prompt.slice(prompt.indexOf('{')));
      assert.ok(payload.cells.length <= 80);
      if (payload.cells.length > 40) assert.ok(request.max_tokens > 768, 'cell text must count toward the output budget');
      return { content: JSON.stringify({ body: payload.body, cells: payload.cells.map(cell => cell.replace(/Measurement/g, '测量').replace(/Value/g, '数值')) }) };
    };
    const longMock = setFetchMock(Array.from({ length: 4 }, () => translateCells));
    const longResult = await translator.translateSegments([{ id: 6, content: longTable, translatable: true }], CONFIG);
    assert.equal(longMock.calls(), 4);
    assert.equal(longResult.failedIds, undefined);
    assert.equal(longResult.get(6), longTable.replace(/Measurement/g, '测量').replace(/Value/g, '数值'));

    const truncSource = 'The proposed method improves prediction accuracy across several independent benchmark datasets. '.repeat(3);
    await initCache(temp, 'length');
    const lengthMock = setFetchMock([{ content: '局部译文尚未结束', finishReason: 'length' }]);
    const truncated = await translator.translateSegments(
      [{ id: 1, content: truncSource, translatable: true }], CONFIG
    );
    assert.equal(truncated.get(1), truncSource);
    assert.deepEqual(truncated.failedIds, [1]);
    assert.equal(lengthMock.calls(), 1, 'length response must not be retried with the same token budget');
    assert.equal(translator.cacheStats().entries, 0, 'truncated output must not be cached');

    const numericSource = ('The result was 12.5%, p < 0.01, with n = 42 across all cases. ').repeat(3);
    await initCache(temp, 'quality-failures');
    setFetchMock([
      { content: '第一版不完整译文，数字均丢失。' },
      { content: '第二版仍不完整，也遗漏数据。' }
    ]);
    const invalid = await translator.translateSegments(
      [{ id: 2, content: numericSource, translatable: true }], CONFIG
    );
    assert.equal(invalid.get(2), numericSource, 'two failed quality checks must fall back to the source');
    assert.deepEqual(invalid.failedIds, [2]);
    assert.equal(translator.cacheStats().entries, 0, 'quality failures must not pollute the cache');

    const formulaSource = 'The response is $\\beta_2$ and the loss is $$L = x^2$$.';
    const protectedMath = translator.protectNonTextPayloads(formulaSource);
    assert.equal((protectedMath.text.match(/PPTOR_MATH_/g) || []).length, 2);
    assert.equal(protectedMath.restore(protectedMath.text), formulaSource);
    assert.equal(
      translator.checkTranslationQuality('The response is $\\beta_2$ within the model.', '模型的响应为 $\\beta$。').ok,
      false,
      'changed inline formula content must fail quality validation'
    );
    assert.throws(() => protectedMath.restore(protectedMath.text.replace('PPTOR_MATH_0001', 'PPTOR_MATH_0002')));
    assert.throws(() => protectedMath.restore(protectedMath.text.replace('PPTOR_MATH_0001', 'PPTOR_MATH_0001 PPTOR_MATH_0001')));

    const collisionSource = 'Keep [[PPTOR_MATH_0001]] as source text beside $x$. ';
    const collision = translator.protectNonTextPayloads(collisionSource);
    assert.equal(collision.restore(collision.text), collisionSource, 'a source placeholder collision must survive restoration');
    assert.throws(() => collision.restore(collision.text + ' [[PPTOR_MATH_9999]]'), /引入了原文中不存在的占位符/);
    assert.doesNotMatch(translator.previousContextTail('Prior formula $x_i$ and citation (Smith et al., 2021).'), /PPTOR_/);

    assert.equal(
      translator.checkTranslationQuality('A result was reported [1].', '研究报告了该结果。').ok,
      false,
      'a missing single numeric citation must fail quality validation'
    );
    assert.equal(
      translator.checkTranslationQuality('First [1], then [2].', '先后为 [2]、[1]。').ok,
      false,
      'numeric citation order must be preserved'
    );
    const legalCitation = 'The method follows (Smith et al., 2021) and Jones et al. (2020).';
    const protectedCitations = translator.protectNonTextPayloads(legalCitation);
    assert.equal((protectedCitations.text.match(/PPTOR_CIT_/g) || []).length, 2);
    assert.equal(protectedCitations.restore(protectedCitations.text), legalCitation);
    assert.equal(
      translator.checkTranslationQuality(legalCitation, '方法参考 (Smith et al., 2021)，并沿用 Jones et al. (2020)。').ok,
      true,
      'valid author-year citations must remain accepted'
    );

    const changedNumbers = '该研究发现提升了 15.2%，p < 0.05，涉及 24 名受试者，并报告效果稳健。';
    const numericPaper = 'The study found a 12.5% increase, p < 0.01, in 42 subjects and reported that this effect remains robust across all subsamples and experimental settings.';
    assert.equal(translator.checkTranslationQuality(numericPaper, changedNumbers).ok, false);
    const equalNumbers = '该研究报告提升 12.5%，p < 0.01，样本量为 42，并发现该效果在各项实验设置中保持稳健。';
    assert.equal(translator.checkTranslationQuality(numericPaper, equalNumbers).ok, true);

    const ventilationTitle = '# Under the coupling effects of topography and building morphology: Assessment of urban ventilation environment and optimization of ventilation corridors';
    const translatedVentilationTitle = '# 地形与建筑形态耦合作用下：城市通风环境评估与通风廊道优化';
    assert.equal(translator.checkTranslationQuality(ventilationTitle, translatedVentilationTitle).ok, true);
    assert.equal(translator.checkTranslationQuality(ventilationTitle, '# 城市通风').ok, false);
    assert.equal(translator.checkTranslationQuality(ventilationTitle, '## 地形与建筑形态耦合作用下：通风环境评估与通风廊道优化').ok, false);
    assert.equal(translator.checkTranslationQuality(ventilationTitle.slice(2), translatedVentilationTitle).ok, false);
    assert.equal(translator.checkTranslationQuality(`${ventilationTitle}\nA continuation line remains part of this body segment.`, translatedVentilationTitle).ok, false);
    const buildingMorphologyTitle = '## Building morphology and microclimate interactions';
    assert.equal(translator.checkTranslationQuality(buildingMorphologyTitle, '## 构建大学校园空间类型的形态—微气候相互作用').ok, false);
    assert.equal(translator.checkTranslationQuality(buildingMorphologyTitle, '## 大学校园空间类型的建筑形态—微气候相互作用').ok, true);

    const numericEquivalenceCases = [
      ['spelled-out cropping-cycle count matches Chinese', 'Field surveys covered two cropping cycles at the same sites.', '实地调查覆盖了两个种植周期。', true],
      ['spelled-out farms count matches Chinese', 'The study sampled seven farms and revisited eight farms.', '研究调查了七个农场，并重新访问了八个农场。', true],
      ['changed spelled-out farm count is still rejected', 'The study sampled seven farms across the region.', '研究调查了九个农场。', false],
      ['spelled-out soil-property count matches Chinese', 'Two soil properties were measured at each site.', '在每个地点测量了两个土壤属性。', true],
      ['spelled-out PCA-axis count matches Chinese', 'The first two PCA axes explained most of the variance.', '前两个主成分分析轴解释了大部分方差。', true],
      ['accented author name is not the month March', 'Marília B. Lion contributed to the study.', 'Marília B. Lion 为本研究作出了贡献。', true],
      ['lowercase modal may influence is not a month', 'The changes may influence local activity.', '这些变化可能影响当地活动。', true],
      ['lowercase modal may provide is not a month', 'The findings may provide useful evidence.', '这些发现可能提供有用的证据。', true],
      ['sentence-initial modal May facilitate is not a month', 'May facilitate adaptation under future climate conditions.', '这可能有助于适应未来气候条件。', true],
      ['May and June remains a real month pair', 'Field work took place in May and June.', '野外工作于5月和6月进行。', true],
      ['in May remains a real month reference', 'Sampling in May covered all study sites.', '5月的采样覆盖了所有研究地点。', true],
      ['May 2019 remains a real month-year reference', 'The May 2019 result was reported.', '报告了2019年5月的结果。', true],
      ['changed May date remains rejected', 'The May 2019 result was reported.', '报告了2019年6月的结果。', false],
      ['changed month in a date remains rejected', 'The October 2016 result was reported.', '报告了2016年11月的结果。', false],
      ['July 2021 month formatting', 'The July 2021 heatwave affected 42 regions with lasting effects across the study area.', '2021 年 7 月的热浪影响了 42 个地区，并对研究区域产生了持续影响。', true],
      ['calendar day formatting', 'The event occurred on June 29, 2021, and was recorded across several independent weather stations.', '该事件发生于 2021 年 6 月 29 日，并在多个独立气象站进行了记录。', true],
      ['calendar range formatting', 'The observation period ran from July 1–31, 2021, and covered all study locations.', '观测期为 2021 年 7 月 1 日至 31 日，覆盖了所有研究地点。', true],
      ['calendar range with repeated month', 'The observation period ran from July 1–31, 2021, and covered all study locations.', '观测期为 2021 年 7 月 1 日至 7 月 31 日，覆盖了所有研究地点。', true],
      ['year and percentage must not become a range', 'China’s urbanization rate rose from 17.9% in 1978 to 64.7% in 2021, reflecting a major long-term transition.', '中国城镇化率从 1978 年的 17.9% 升至 2021 年的 64.7%，反映了长期转型。', true],
      ['year and share must not become a range', 'The LL share increased from 7.71% in 2012 to 15.63% in 2022 across the study region.', '研究区域内 LL 类型占比从 2012 年的 7.71% 上升至 2022 年的 15.63%。', true],
      ['population context does not relabel a year', 'More than half of the world’s population lives in cities, and the share is projected to reach nearly 70% by 2050.', '全球一半以上人口居住在城市，预计到 2050 年这一比例将接近 70%。', true],
      ['decade wording', 'The policy has been discussed since the 1990s and remains relevant to current planning.', '自 20 世纪 90 年代以来，这项政策一直受到讨论，并且仍与当前规划相关。', true],
      ['future decade formatting', 'Projections suggest that compound heatwaves will dominate after the 2020s.', '预测表明，复合热浪将在 2020 年代之后成为主导。', true],
      ['future decade formatting', 'Projections suggest that compound heatwaves will dominate after the 2030s.', '预测表明，复合热浪将在 2030 年代之后成为主导。', true],
      ['2030 seconds remain a duration', 'The timer recorded 2030 seconds after the event.', '事件发生后，计时器记录了 2030 秒。', true],
      ['future decade cannot become seconds', 'Projections suggest that compound heatwaves will dominate after the 2030s.', '预测表明，复合热浪将在 2030 秒之后成为主导。', false],
      ['seconds suffix is not a decade', 'The sensor recorded a 1000s interval during the independent field observation.', '传感器在独立现场观测期间记录了 1000 秒的间隔。', true],
      ['AM/PM clocks accept Chinese zero-minute times', 'Urban nighttime economic activities occur between 6:00 PM and 6:00 AM.', '城市夜间经济活动发生在下午 6 点至次日上午 6 点。', true],
      ['PM time cannot become AM', 'The activity began at 6:00 PM after the offices closed.', '活动在办公室关闭后的上午 6 点开始。', false],
      ['clock minutes must remain exact', 'The meeting begins at 6:15 PM after the briefing.', '简报后，会议于下午 6 点20分开始。', false],
      ['population magnitude', 'The population exceeded 86 million and continued to grow during the study period.', '研究期间人口超过 8600 万，并持续增长。', true],
      ['population context with explicit people unit', 'The population exceeded 86 million and continued to grow during the study period.', '研究期间人口超过 8600 万人，并持续增长。', true],
      ['explicit people unit', 'The region had 86 million people and supported a large urban population.', '该地区有 8600 万人，拥有庞大的城市人口。', true],
      ['people count remains a people unit', 'The region recorded 4.03 million people during the study period.', '研究期间该地区记录了 403 万人。', true],
      ['people count cannot become an event count', 'The region recorded 4.03 million people during the study period.', '研究期间该地区记录了 403 万人次。', false],
      ['nighttime trips as event count', 'The region recorded 4.03 million nighttime trips during the study period.', '研究期间该地区记录了 403 万人次夜间出行。', true],
      ['visits as event count', 'The site received 12 visits during the observation period.', '观测期间该地点发生了 12 次访问。', true],
      ['repetitions and runs as event counts', 'Each scenario was run with 100 repetitions and 100 runs.', '每个情景均进行了 100 次重复和 100 次运行。', true],
      ['bootstrap experiments as event counts', 'The evaluation used 25 bootstrap experiments.', '评估进行了 25 次 bootstrap 实验。', true],
      ['bootstrapping experiments as event counts', 'The evaluation used 25 bootstrapping experiments.', '评估进行了 25 次 bootstrap 实验。', true],
      ['event metrics as event counts', 'The frequency increased at a rate of 0.20 events per decade.', '频率以每十年 0.20 次的速率增加。', true],
      ['iterations as event counts', 'The analysis used 1,000 iterations.', '分析使用了 1,000 次迭代。', true],
      ['bootstrap model realizations as event counts', 'The analysis used 10 bootstrap model realizations.', '分析使用了 10 次 bootstrap 模型实现。', true],
      ['changed bootstrap realization count', 'The analysis used 10 bootstrap model realizations.', '分析使用了 100 次 bootstrap 模型实现。', false],
      ['counted times as an event count', 'A total of 3 times were recorded during the measurement.', '测量期间共记录了 3 次。', true],
      ['multiplicative times remain a ratio', 'The measured value was 2 times as large as the baseline.', '测量值是基线的 2 倍。', true],
      ['multiplicative times cannot become event counts', 'The measured value was 2 times as large as the baseline.', '测量值是基线的 2 次。', false],
      ['times that ratio remains a multiplier', 'The average value was 20 times that of the marine area.', '平均值是海域的 20 倍。', true],
      ['times that ratio cannot become event counts', 'The average value was 20 times that of the marine area.', '平均值是海域的 20 次。', false],
      ['decreasing to times remains a multiplier', 'The mean was decreasing to 3.27 times in 2010.', '均值在 2010 年降至 3.27 倍。', true],
      ['decreasing to times cannot become event counts', 'The mean was decreasing to 3.27 times in 2010.', '均值在 2010 年降至 3.27 次。', false],
      ['spelled-out ratio twice cannot become a count', 'The value was twice as high as the baseline.', '该值是基线的 2 次。', false],
      ['a later generic event does not classify a duration', 'The timer lasted 2030 seconds after the event.', '事件发生后，计时器持续了 2030 秒。', true],
      ['event count cannot become people', 'The region recorded 4.03 million nighttime trips during the study period.', '研究期间该地区记录了 403 万人夜间出行。', false],
      ['event count scale must remain exact', 'The region recorded 4.03 million nighttime trips during the study period.', '研究期间该地区记录了 40.3 万人次夜间出行。', false],
      ['visits cannot become a people count', 'The site received 12 visits during the observation period.', '观测期间该地点有 12 人访问。', false],
      ['area magnitude with same unit', 'The city covers 55,900 km² and contains several densely populated districts.', '该市面积为 5.59 万平方公里，包含多个高密度城区。', true],
      ['ordinal edition', 'The method follows the 2nd Edition of the design code and its stated procedures.', '该方法遵循设计规范第 2 版及其中规定的程序。', true],
      ['LCZ and ERA identifiers', 'LCZ1 was compared with LCZ2 using ERA5 data across the full domain.', '研究使用 ERA 5 数据，在整个区域内比较了 LCZ 1 和 LCZ 2。', true],
      ['LCZ range typography', 'LCZ1–3 showed consistent patterns across the study area.', 'LCZ 1-3 在研究区域内表现出一致的模式。', true],
      ['LCZ range with repeated code', 'LCZ 1–LCZ 3 showed consistent patterns across the study area.', 'LCZ1–3 在研究区域内表现出一致的模式。', true],
      ['DBJ identifier spacing', 'The calculation follows DBJ 15- 51-2020 and its relevant technical provisions.', '计算遵循 DBJ 15-51-2020 及其相关技术规定。', true],
      ['strict thousands and percent spacing', 'The estimate was 55,900 samples, with a 19.0% increase over the baseline.', '估计样本数为 55900，与基线相比增加了 19.0 %。', true],
      ['range dash typography', 'The measured values ranged from 1–3 across all tested scenarios.', '所有测试情景中的测量值范围均为 1-3。', true],
      ['exact large decimal', 'The exact estimate was 9007199254740993.123456789 and remained stable across the independent sample.', '精确估计值为 9007199254740993.123456789，在独立样本中保持稳定。', true],
      ['changed exact large decimal', 'The exact estimate was 9007199254740993.123456789 and remained stable across the independent sample.', '精确估计值为 9007199254740993.123456788，在独立样本中保持稳定。', false],
      ['negative zero sign preservation', 'The estimate was -0 and remained unchanged across the full independent sample.', '该估计值为 0，并在整个独立样本中保持不变。', false],
      ['changed urbanization percentage', 'China’s urbanization rate rose from 17.9% in 1978 to 64.7% in 2021, reflecting a major long-term transition.', '中国城镇化率从 1978 年的 17.9% 升至 65.7%，反映了长期转型。', false],
      ['changed population magnitude', 'The population exceeded 86 million and continued to grow during the study period.', '研究期间人口超过 8800 万，并持续增长。', false],
      ['both is not a cardinal count', 'Both variables were measured.', '二者均被测量。', true],
      ['both trials may be expressed as two trials', 'The model was independently evaluated in both trials.', '该模型在两个试验中进行了独立评估。', true],
      ['observation values retain the event count', 'We analyzed 360 observations across 12 sites.', '我们分析了12个地点的360个观测值。', true],
      ['clinical observation results retain the event count', 'The clinical experiment evaluates 360 observations using a blinded protocol.', '该临床实验使用盲法方案评估了360项观察结果。', true],
      ['observation values cannot change count', 'We analyzed 360 observations across 12 sites.', '我们分析了12个地点的361个观测值。', false],
      ['both academic and industry remain an optional pair', 'Both academia and industry contributed to the study.', '学术界和工业界均为研究作出了贡献。', true],
      ['trip number label is not a trip count', 'There were 2 trips. Trip 2 used a different route.', '共有2次出行。出行2使用了不同路线。', true],
      ['spaced inline binary equality may be restated once', 'The condition $X _ { i } = 1$ is used.', '使用条件 $X _ { i } = 1$；若包含则为1。', true],
      ['inline equality does not authorize a changed value', 'The condition $X_i=1$ is used.', '使用条件 $X_i=1$；若包含则为2。', false],
      ['percent stays separate from the following shared unit', 'At 1 km, and 17.2% at 2 km, the result changed.', '在1公里时结果发生变化，在2公里时为17.2%。', true],
      ['late month range preserves every month', 'The effect increased from late August to December.', '效果从8月下旬至12月逐步增强。', true],
      ['English month year range matches Chinese order', 'The combined green-blue spaces in June summertime 2018-2020 had lower cooling effects.', '2018-2020年六月夏季，绿蓝复合空间的降温效果较低。', true],
      ['unqualified months stay unqualified beside a year range', 'The model used rainfall for JJAS (June, July, August, September) from 2015 to 2020.', '模型使用了2015年至2020年JJAS（6月、7月、8月、9月）的降雨数据。', true],
      ['month year change remains visible', 'The October 2016 result was reported.', '报告了2019年10月的结果。', false],
      ['CNY to ten-thousand CNY preserves magnitude', 'The contract cost was 10,000 CNY.', '合同成本为1万元。', true],
      ['escaped identifier underscore is preserved', 'The grant ID is GXWD\\_20201231165807007-20200810223326001.', '资助编号为GXWD_20201231165807007-20200810223326001。', true],
      ['identifier underscore cannot disappear', 'The grant ID is GXWD\\_20201231165807007-20200810223326001.', '资助编号为GXWD20201231165807007-20200810223326001。', false],
      ['changed measurement', 'The measured value was 12.5% and remained stable across the full sample.', '测量值为 15.2%，并在整个样本中保持稳定。', false],
      ['changed p operator', 'The result was significant at p < 0.01 across the independent study sample.', '该结果在独立研究样本中达到显著性，p <= 0.01。', false],
      ['changed p value', 'The result was significant at p < 0.01 across the independent study sample.', '该结果在独立研究样本中达到显著性，p < 0.05。', false],
      ['negative sign preservation', 'The model reported 2021 and -0.5 for the two independent measures.', '模型报告的两个独立测量值分别为 2021 和 0.5。', false],
      ['scaled negative sign preservation', 'The net change was -86 million people across the full independent sample.', '整个独立样本的净变化为 8600 万人。', false],
      ['negative range endpoint preservation', 'The interval ranged from -1–3 across the full independent sample.', '该区间在整个独立样本中的范围为 1–3。', false],
      ['century ordinal suffixes', 'Since the late 19th and 20th centuries, planning approaches have continued into the 21st century across many regions.', '自 19 世纪末和 20 世纪以来，规划方法在许多地区延续至 21 世纪。', true],
      ['spelled count with spatial-scale modifiers', 'Analysis was conducted at two spatial scales.', '分析在两个空间尺度上进行。', true],
      ['spatial-scale count cannot be reduced', 'Analysis was conducted at two spatial scales.', '分析在单一空间尺度上进行。', false],
      ['spelled count with main-reason modifiers', 'Three main reasons motivated the method choice.', '选择该方法有三个主要原因。', true],
      ['main-reason count cannot change', 'Three main reasons motivated the method choice.', '选择该方法有两个主要原因。', false],
      ['custom acronym noun count', 'Five ESs were analyzed.', '分析了五种ESs。', true],
      ['custom acronym noun count is generic', 'Seven QRSs were observed.', '观察到七个QRSs。', true],
      ['custom acronym noun count cannot change', 'Five ESs were analyzed.', '分析了六种ESs。', false],
      ['dual scale means two scales', 'A dual-scale framework was used.', '采用了双尺度框架。', true],
      ['dual scale can be translated as double scale', 'A dual-scale framework was used.', '采用了双重尺度框架。', true],
      ['dual-scale phrase cannot become one scale', 'A dual-scale framework was used.', '采用了单尺度框架。', false],
      ['both scales maps to the explicit pair', 'Both scales were evaluated independently.', '对两个尺度分别进行了评估。', true],
      ['both scales count cannot be omitted', 'Both scales were evaluated independently.', '对各个尺度分别进行了评估。', false],
      ['dual variables do not imply two', 'Dual-variable optimization was applied.', '采用了两个变量进行优化。', false],
      ['training iterations retain event-count unit', 'The model used 500 training iterations.', '该模型进行了500次训练迭代。', true],
      ['training modifier without event noun is not an event count', 'The model used 500 training data points.', '该模型使用了500个训练数据点。', true],
      ['arbitrary training quantity cannot become an event count', 'The model used 500 training data points.', '该模型使用了500次。', false],
      ['explicit to-range typography', 'The study period extended from 2012 to 2022 across all counties in the analysis.', '研究期覆盖 2012—2022 年，涉及分析中的所有县。', true],
      ['negative to-range endpoint preserved', 'The study period extended from -2012 to 2022 across all counties in the analysis.', '研究期覆盖 2012—2022 年，涉及分析中的所有县。', false],
      ['to-range endpoint changed', 'The study period extended from 2012 to 2022 across all counties in the analysis.', '研究期覆盖 2012—2023 年，涉及分析中的所有县。', false],
      ['changed date endpoint', 'The observation period ran from July 1–31, 2021, and covered all study locations.', '观测期为 2021 年 7 月 1 日至 30 日，覆盖了所有研究地点。', false],
      ['wrong area unit', 'The city covers 55,900 km² and contains several densely populated districts.', '该市面积为 5.59 万平方米，包含多个高密度城区。', false],
      ['unrequested unit conversion', 'The material weighed 2 million kg and was measured with calibrated equipment.', '该材料重 200 万克，并使用经过校准的设备进行了测量。', false],
      ['changed LCZ identifier', 'LCZ1 was compared with LCZ2 using ERA5 data across the full domain.', '研究使用 ERA 5 数据，在整个区域内比较了 LCZ 2 和 LCZ 2。', false],
      ['changed LCZ range endpoint', 'LCZ1–3 showed consistent patterns across the study area.', 'LCZ 1-4 在研究区域内表现出一致的模式。', false],
      ['table label added', '<table><tr><td>35.2</td><td>30.7</td></tr></table>', '表 6 制冷数据如下：<table><tr><td>35.2</td><td>30.7</td></tr></table>', false]
    ];
    for (const [label, source, translated, expected] of numericEquivalenceCases) {
      const result = translator.checkTranslationQuality(source, translated);
      assert.equal(result.ok, expected, `${label}: ${result.reason || 'accepted'}`);
    }
    const mayModalSource = 'The changes may influence local activity. May facilitate adaptation under future climate conditions.';
    for (const [source, translated, expected] of [
      ['Sampling covered April, May and June.', '采样覆盖4月、5月和6月。', true],
      ['Sampling covered April, May and June.', '采样覆盖4月和6月。', false],
      ['Sampling covered May or June.', '采样覆盖5月或6月。', true],
      ['Sampling covered May or June.', '采样覆盖6月。', false],
      ['Sampling covered March and July.', '采样覆盖3月和7月。', true],
      ['Sampling covered between March and July.', '采样覆盖3月至7月。', true]
    ]) assert.equal(translator.checkTranslationQuality(source, translated).ok, expected, source);
    const mayModalPayload = translator.prepareTranslationPayload(mayModalSource, true);
    assert.doesNotMatch(mayModalPayload.input, /PPTOR_DATE_/, 'unqualified modal may phrases must not be hidden as dates');
    assert.equal(mayModalPayload.restore(mayModalPayload.input), mayModalSource);
    for (const monthSource of ['Sampling in May covered all sites.', 'The May 2019 result was reported.', 'Field work took place in May and June.']) {
      assert.match(translator.prepareTranslationPayload(monthSource, true).input, /PPTOR_DATE_/, `explicit month context must remain protected: ${monthSource}`);
    }

    const contextSegments = [
      { id: 'title', content: '# A dual-scale framework for ecosystem service stability', translatable: false },
      { id: 'definitions', content: 'Resistance of ecosystem services (RES) describes the ability of services to resist environmental disturbances. Ecosystem service multifunctionality (ESM) represents the capacity to provide multiple services.', translatable: false },
      { id: 'metric', content: 'The landscape pattern (LP) includes the contagion metric. A high contagion implies continuous vegetation cover and intact habitats, which supports species dispersal.', translatable: false }
    ];
    const documentContext = translator.buildDocumentContext(contextSegments);
    assert.match(documentContext, /论文标题：A dual-scale framework for ecosystem service stability/);
    assert.match(documentContext, /Resistance of ecosystem services \(RES\)/);
    assert.match(documentContext, /Ecosystem service multifunctionality \(ESM\)/);
    assert.match(documentContext, /A high contagion implies continuous vegetation cover and intact habitats/);
    assert.doesNotMatch(documentContext, /resilience of ecosystem services|renewable energy/i);
    assert.match(translator.buildDocumentContext(contextSegments, 'Contagion remained high.'), /landscape pattern \(LP\)/);
    const documentDefinitions = translator.extractDocumentDefinitions(contextSegments);
    assert.equal(translator.contentUsesDocumentTerms('RES remained stable.', documentDefinitions).usesDocumentTerms, true);
    assert.equal(translator.contentUsesDocumentTerms('Contagion remained high.', documentDefinitions).usesDocumentTerms, true);
    assert.equal(translator.contentUsesDocumentTerms('An unrelated paragraph about sampling.', documentDefinitions).usesDocumentTerms, false);
    const reverseDefinitionContext = translator.buildDocumentContext([
      { id: 'reverse-title', content: '# A field methods paper', translatable: false },
      { id: 'reverse-definition', content: 'RES (resistance of ecosystem services) was used in the analysis.', translatable: false }
    ]);
    assert.match(reverseDefinitionContext, /resistance of ecosystem services \(RES\)/i);
    const diseaseContext = translator.buildDocumentContext([
      { id: 'disease-title', content: '# Contagion patterns in infectious disease transmission', translatable: false },
      { id: 'disease-definition', content: 'Contagion refers to the spread of infection between hosts.', translatable: false }
    ], 'Contagion rates were measured in the cohort.');
    const diseaseDefinitions = translator.extractDocumentDefinitions([
      { id: 'disease-title', content: '# Contagion patterns in infectious disease transmission', translatable: false },
      { id: 'disease-definition', content: 'Contagion refers to the spread of infection between hosts.', translatable: false }
    ]);
    assert.match(diseaseContext, /spread of infection between hosts/i);
    assert.doesNotMatch(diseaseContext, /landscape pattern|vegetation cover|intact habitats/i);
    assert.equal(translator.contentUsesDocumentTerms('Contagion rates were measured in the cohort.', diseaseDefinitions).usesDocumentTerms, true);
    assert.notEqual(
      translator.cacheKey(CONFIG, 'same content', 'same prior segment', 'paper context A'),
      translator.cacheKey(CONFIG, 'same content', 'same prior segment', 'paper context B'),
      'cache identity must include document context as well as previous-segment context'
    );

    const contagionSource = 'Contagion exerted a positive influence on vegetation and intact habitat patches.';
    const contagionSegment = { id: 50, content: contagionSource, translatable: true };
    const contagionDocSegments = [...contextSegments, contagionSegment];
    const contagionDocumentContext = translator.buildDocumentContext(contagionDocSegments, contagionSource);
    const correctContagionTranslation = '蔓延度对植被和完整栖息地斑块产生了积极影响。';
    const wrongContagionTranslation = '传染性对植被和完整栖息地斑块产生了积极影响。';
    assert.equal(translator.checkTranslationQuality(contagionSource, correctContagionTranslation, contagionDocumentContext).ok, true);
    assert.equal(translator.checkTranslationQuality(contagionSource, 'Contagion指标对植被和栖息地斑块产生了积极影响。', contagionDocumentContext).ok, true);
    assert.equal(translator.checkTranslationQuality(contagionSource, wrongContagionTranslation, contagionDocumentContext).ok, false);
    assert.equal(translator.checkTranslationQuality(
      'Contagion affects vegetation and habitats.',
      '传染性影响植被与栖息地。',
      'This ecology paper discusses vegetation cover and habitats.'
    ).ok, true, 'ecology words alone must not trigger without an explicit landscape-pattern context');
    assert.equal(translator.checkTranslationQuality(
      'Contagion rates were measured in the infectious disease cohort.',
      '该感染性疾病队列测量了传染性指标。',
      diseaseContext
    ).ok, true, 'medical contagion meaning must remain available');
    assert.equal(translator.checkTranslationQuality(
      'Financial contagion spread across credit markets.',
      '金融传染性在信用市场间扩散。',
      'This finance paper studies financial contagion across credit markets.'
    ).ok, true, 'financial contagion meaning must remain available');

    await initCache(temp, 'landscape-contagion-retry');
    assert.equal(translator.rememberValidatedTranslation(CONFIG, contagionSource, wrongContagionTranslation, '', contagionDocumentContext), false,
      'a contextually wrong model response must not enter the cache');
    const contagionRetryRequests = setFetchMock([
      { content: wrongContagionTranslation },
      { content: wrongContagionTranslation }
    ]);
    const contagionRetryResult = await translator.translateSegments(
      [contagionSegment], CONFIG, { documentSegments: contagionDocSegments }
    );
    assert.deepEqual(contagionRetryResult.failedIds, [50]);
    assert.equal(contagionRetryResult.get(50), contagionSource);
    assert.equal(contagionRetryRequests.calls(), 2, 'normal and strict retry must both reject the contextual mistranslation');
    for (const request of contagionRetryRequests.requests) {
      assert.match(request.messages.find(message => message.role === 'system').content, /景观指标术语消歧/);
    }

    const contagionCacheDir = await initCache(temp, 'landscape-contagion-cache-hit');
    const contagionCacheKey = translator.cacheKey(CONFIG, contagionSource, '', contagionDocumentContext);
    await fs.writeFile(path.join(contagionCacheDir, 'translate-cache.json'), JSON.stringify({ [contagionCacheKey]: wrongContagionTranslation }), 'utf8');
    await translator.initCache(contagionCacheDir);
    const contagionCacheRequests = setFetchMock([{ content: correctContagionTranslation }]);
    const contagionCacheResult = await translator.translateSegments(
      [contagionSegment], CONFIG, { documentSegments: contagionDocSegments }
    );
    assert.equal(contagionCacheRequests.calls(), 1, 'the contextual quality gate must reject a bad cache hit');
    assert.equal(contagionCacheResult.failedIds, undefined);
    assert.equal(contagionCacheResult.get(50), correctContagionTranslation);

    await initCache(temp, 'document-context');
    const contextRequests = setFetchMock([
      { content: '# 双尺度框架下的生态系统服务稳定性' },
      { content: '生态系统服务抵抗力（RES）表示抵抗环境扰动的能力。生态系统服务多功能性（ESM）表示同时提供多种服务的能力。' },
      { content: '高水平的景观蔓延指标表示连续植被覆盖和完整栖息地，并有助于物种扩散。' },
      { content: 'RES 和 ESM 均在这两个尺度上进行了评估。' }
    ]);
    const contextTranslations = await translator.translateSegments([
      { id: 10, content: '# A dual-scale framework for ecosystem service stability', translatable: true },
      { id: 11, content: 'Resistance of ecosystem services (RES) describes the ability of services to resist environmental disturbances. Ecosystem service multifunctionality (ESM) represents the capacity to provide multiple services.', translatable: true },
      { id: 12, content: 'A high contagion implies continuous vegetation cover and intact habitats, which supports species dispersal.', translatable: true },
      { id: 13, content: 'RES and ESM were evaluated at both scales.', translatable: true }
    ], { ...CONFIG, concurrency: 1 });
    assert.equal(contextTranslations.failedIds, undefined);
    for (const request of contextRequests.requests) {
      const system = request.messages.find((message) => message.role === 'system').content;
      assert.match(system, /A dual-scale framework for ecosystem service stability/);
      assert.match(system, /Resistance of ecosystem services \(RES\)/);
      assert.match(system, /Ecosystem service multifunctionality \(ESM\)/);
      assert.match(system, /A high contagion implies continuous vegetation cover and intact habitats/);
    }
    const finalSystem = contextRequests.requests.at(-1).messages.find((message) => message.role === 'system').content;
    assert.match(finalSystem, /前文摘录/);
    assert.match(finalSystem, /A high contagion implies continuous vegetation cover/);
    assert.doesNotMatch(contextRequests.requests.at(-1).messages.find((message) => message.role === 'user').content, /A high contagion implies/);

    await initCache(temp, 'document-context-strict-retry');
    const strictContextRequests = setFetchMock([
      { content: '方法 VBM（Variable Baseline Method）已定义。' },
      { content: '估计值为 43 个样本。' },
      request => {
        const user = request.messages.find(message => message.role === 'user').content;
        const marker = user.match(/\[\[PPTOR_NUM_\d+\]\]/)?.[0];
        assert.ok(marker, 'strict numeric retry must receive a protected number marker');
        return { content: `估计值为 ${marker} 个样本。` };
      }
    ]);
    const strictContextResult = await translator.translateSegments([
      { id: 20, content: '# Variable baseline method evaluation', translatable: false },
      { id: 21, content: 'The method is called VBM (Variable Baseline Method).', translatable: true },
      { id: 22, content: 'The estimate was 42 samples.', translatable: true }
    ], { ...CONFIG, concurrency: 1 });
    assert.equal(strictContextResult.failedIds, undefined);
    assert.equal(strictContextRequests.calls(), 3);
    const strictRequests = strictContextRequests.requests.slice(-2);
    for (const request of strictRequests) {
      const system = request.messages.find((message) => message.role === 'system').content;
      assert.match(system, /Variable baseline method evaluation/);
      assert.match(system, /Variable Baseline Method \(VBM\)/);
      assert.match(system, /前文摘录/);
      assert.match(system, /The method is called VBM/);
    }
    assert.match(strictRequests[1].messages.find((message) => message.role === 'user').content, /PPTOR_NUM_/);

    await initCache(temp, 'document-context-table-batches');
    const tableBatchRequests = setFetchMock([request => {
      const prompt = request.messages.find(message => message.role === 'user').content;
      const payload = JSON.parse(prompt.slice(prompt.indexOf('{')));
      return { content: JSON.stringify({ body: payload.body, cells: payload.cells.map(cell => cell.replace(/^Indicator/, '指标')) }) };
    }, request => {
      const prompt = request.messages.find(message => message.role === 'user').content;
      const payload = JSON.parse(prompt.slice(prompt.indexOf('{')));
      return { content: JSON.stringify({ body: payload.body, cells: payload.cells.map(cell => cell.replace(/^Indicator/, '指标')) }) };
    }]);
    const largeContextTable = `<table>${Array.from({ length: 81 }, (_, index) => `<tr><td>Indicator ${index + 1}</td></tr>`).join('')}</table>`;
    const tableBatchResult = await translator.translateSegments([
      { id: 30, content: '# Landscape indicator definitions', translatable: false },
      { id: 31, content: 'The framework is called LIF (Landscape Indicator Framework).', translatable: false },
      { id: 32, content: largeContextTable, translatable: true }
    ], { ...CONFIG, concurrency: 1 });
    assert.equal(tableBatchResult.failedIds, undefined);
    assert.equal(tableBatchRequests.calls(), 2, '81 table cells should use two batches');
    for (const request of tableBatchRequests.requests) {
      const system = request.messages.find((message) => message.role === 'system').content;
      assert.match(system, /Landscape indicator definitions/);
      assert.match(system, /Landscape Indicator Framework \(LIF\)/);
    }

    const naturalParenthetical = 'The policy changed (In 2021, the German ministry issued new guidance) and affected 42 regions.';
    await initCache(temp, 'natural-parenthetical');
    const protectedNaturalText = translator.protectNonTextPayloads(naturalParenthetical);
    assert.doesNotMatch(protectedNaturalText.text, /PPTOR_CIT_/);
    const naturalMock = setFetchMock([{ content: '政策改变了（2021 年，德国能源部发布了新指南），并影响了 42 个地区。' }]);
    const naturalResult = await translator.translateSegments(
      [{ id: 3, content: naturalParenthetical, translatable: true }], CONFIG
    );
    const userPrompt = naturalMock.requests[0].messages.find((message) => message.role === 'user').content;
    assert.match(userPrompt, /In 2021, the German ministry issued new guidance/);
    assert.equal(naturalResult.get(3), '政策改变了（2021 年，德国能源部发布了新指南），并影响了 42 个地区。');

    const cacheDir = await initCache(temp, 'invalid-hit');
    const cacheSource = 'The study found 12.5%, p < 0.01, in 42 subjects and confirms the result across all samples.';
    const cacheConfig = { ...CONFIG };
    const key = translator.cacheKey(cacheConfig, cacheSource, '');
    const stale = '研究发现 15.2%，p < 0.05，涉及 24 名受试者并确认该结果。';
    await fs.writeFile(path.join(cacheDir, 'translate-cache.json'), JSON.stringify({ [key]: stale }), 'utf8');
    await translator.initCache(cacheDir);
    const cacheMock = setFetchMock([{ content: '研究发现 12.5%，p < 0.01，涉及 42 名受试者并确认该结果。' }]);
    const refreshed = await translator.translateSegments(
      [{ id: 4, content: cacheSource, translatable: true }], cacheConfig
    );
    assert.equal(cacheMock.calls(), 1, 'an invalid cached translation must be translated again');
    assert.notEqual(refreshed.get(4), stale);
    const savedCache = JSON.parse(await fs.readFile(path.join(cacheDir, 'translate-cache.json'), 'utf8'));
    assert.notEqual(savedCache[key], stale, 'invalid cached content must be replaced');

    await initCache(temp, 'cancel');
    global.fetch = (_url, options) => new Promise((_resolve, reject) => {
      options.signal.addEventListener('abort', () => reject(new Error('aborted')), { once: true });
    });
    const handlers = new Set();
    const signal = {
      cancelled: false,
      addCancelHandler(handler) {
        handlers.add(handler);
        return () => handlers.delete(handler);
      },
      cancel() {
        this.cancelled = true;
        for (const handler of [...handlers]) handler();
      }
    };
    const pending = translator.translateSegments(
      [{ id: 5, content: 'This translation request must still respond to cancellation.', translatable: true }],
      CONFIG,
      { signal }
    );
    setTimeout(() => signal.cancel(), 20);
    await assert.rejects(pending, /已取消/);

    console.log('translation-quality-regression: all checks passed');
  } finally {
    global.fetch = oldFetch;
    await fs.rm(temp, { recursive: true, force: true });
  }
}

run().catch((err) => {
  console.error(err.stack || err);
  process.exitCode = 1;
});
