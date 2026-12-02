# 测试指南

## 离线回归

```powershell
npm test
```

`scripts/verify.js` 顺序执行 19 个回归脚本，使用临时目录、模拟接口和固定响应。失败立即返回非零退出码；每个子脚本有 120 秒上限。`npm run verify` 是同一入口。模型目录与门禁也可单独运行 `npm run model:check`。

| 检查范围 | 主要脚本 |
| --- | --- |
| 生命周期、配置、凭据与任务身份 | `lifecycle-regression.js`、`runtime-regression.js` |
| 图形、段落、结构、完整性与解析质量 | `figure-small-group-regression.js`、`figure-layout-regression.js`、`structure-regression.js`、`document-structure-safety-regression.js`、`integrity-regression.js`、`parser-quality-regression.js` |
| 翻译数值、公式、表格与一般模块 | `translation-quality-regression.js`、`selftest.js` |
| 导出、恢复与成果提交 | `export-regression.js`、`recovery-regression.js`、`pipeline-commit-regression.js`、`partial-retry-regression.js` |
| 视觉通道接入与缓存隔离 | `multimodal-integration-regression.js` |
| 模型名检测与失效门禁 | `model-catalog-regression.js`、`model-gate-regression.js` |
| 桌宠界面与拖拽 | `pet-ui-regression.js`、`pet-drag-regression.js` |

## 原生 Electron 验收

```powershell
$env:ELECTRON_RUN_AS_NODE = $null
$env:PPTOR_TEST_OUTPUT_ROOT = Join-Path $PWD ('test-out/native-' + (Get-Date -Format 'yyyyMMdd-HHmmss'))
npm run pdf:check
npm run layout:check
npm run formula:check
npm run figure:layout
npm run figure:boundary -- --input="$env:PPTOR_TEST_OUTPUT_ROOT/figure-mixed-layout/组图混排-bilingual.html"
npm run multimodal:check
npm run multimodal:flow
npm run model:flow
npm run smoke
```

| 入口 | 验收内容 |
| --- | --- |
| `pdf:check` | 实际 PDF.js worker、文本层、六次区域渲染、同页缓存、取消和窗口释放 |
| `layout:check` | PDF/Word、长公式、宽表、跨页短表、溢出拒绝与 TeX 回退 |
| `formula:check` | 六份公式图片导出；另验证持续失败最多三次截图、其他错误一次后回退原文，共八份 Word |
| `figure:check` | 组图单元回归：3/4/5 子图、嵌套坐标、独立图表边界与复杂布局 |
| `figure:layout` | 从真实合成 PDF 裁图，再导出中文/双语 PDF、HTML 和 DOCX，检查像素位置和图注 |
| `figure:boundary` | 读取上一步双语 HTML，以四种页尾位置验证中文图注和图片同页 |
| `multimodal:check` | 本地视觉挑战、逐页结构、重试、检查点与裁切 |
| `multimodal:flow` | UI → preload → IPC → pipeline 的固定响应回放 |
| `model:flow` | 启动检测失效 → 气泡/菜单提示 → 翻译被拒 → 重新配置后恢复 |
| `smoke` | 桌宠、托盘、任务状态、导出与窗口生命周期 |

以上 PDF、排版、公式、视觉与模型目录套件在 `PPTOR_TEST_OUTPUT_ROOT` 下创建各自的子目录；省略此变量时，每个命令创建时间和进程号组成的新批次。输出已非空会拒绝运行，换一个批次重试即可，不会删除旧测试或用户数据。smoke 使用隔离临时目录；发布验收用下面的显式输出参数。

```powershell
powershell -File scripts/run-native-smoke.ps1 `
  -Executable dist/PPtor-0.4.1-portable.exe `
  -OutputDirectory test-out/portable-new-run
```

该脚本最多等待 120 秒，读取 `report.json` 确认结果；输出目录每次换新。便携启动器可能转交子进程运行，因此同时以报告 `ok` 为依据，不能只看启动器退出。需要确认报告的版本与 `packaged: true`。不要将源码版 smoke 报告当作便携版验收。

## 解释测试结果

非零退出码必须调查，不能拿旧报告覆盖失败结果。固定响应验证软件流程，不评估真实模型翻译质量；页数、文本量和几何检查也不能证明 OCR、公式语义或段落顺序全部正确。新学科、扫描件和复杂期刊仍需原文对照。

历史原生排版曾出现 `UnknownVizError` 公式截图失败，0.3.12 发布验收时再次复现。当前实现对这一明确错误最多重试两次，总体仍受 10 秒截图期限约束；耗尽重试、其他错误或不安全尺寸继续回退完整 TeX。`formula:check` 通过故障注入验证恢复行为，不代表已经证明 Chromium 内部故障原因。实际结果见 [发布验收报告](reports/release-0.3.12.md)。

## 真实论文回归

运行 `npm run literature:check` 对本地语料执行离线检查。每次在线测试需显式指定配置目录和本次要提交的论文。

```powershell
.\node_modules\.bin\electron.cmd scripts/literature-live.js --live --smoke --config-root=dist "--input=论文路径.pdf"
```
