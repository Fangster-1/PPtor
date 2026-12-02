# 本地论文翻译与排版回归 · 2026-12-02

## 覆盖范围和结果

使用本地清单内的 68 份英文 PDF，共 1,000 页。逐文件核对 SHA-256 和页数，通过应用的 Electron / PDF.js 入口提取文本，验证语种判断和分段后的原文重组。998 页含文字层。两份 GHSL 数据手册的最后一页没有可提取文字，本地页面渲染均能取得非白像素。另有 15 个标为无效的 PDF 输入，全部按预期被拒绝。

第一轮有 4 项失败，涉及两处缺陷。修复后全量复测 83 个输入，失败数为 0。上述结果验证了输入检查、分段和指定样例的行为。译文质量检查使用校订片段，全量页数仅用于描述原稿覆盖范围。

| 缺陷 | 真实样本 | 回归判据 |
| --- | --- | --- |
| 参考文献之后的正文被继续标为免翻译 | 清单编号 48bf59baf4763120、529c04de31130af3、439f73d2ce426e50 的第 12、13、31 页均有利益冲突声明 | 识别参考文献后的致谢、作者贡献等明确标题，继续翻译声明。HTML/PDF 和 DOCX 共用章节识别。编号参考条目继续保留原文 |
| 波长单位变化未被发现 | 清单编号 3129e12f5e2c9c81 第 1 页的 752 nm 和 812 nm | 接受等义中文单位，对把 812 纳米改为 812 微米的错误译文报错。测试覆盖英美拼写和常见微米符号 |

## XGBoost 原稿对照

原稿为 Chen 与 Guestrin 的 *XGBoost: A Scalable Tree Boosting System*。从第 1 页核对完整摘要，从第 8 页核对表 3 的四行结果并裁取图 10。以固定参考译文调用正式 PDF、Word 导出器。

- 检查 PDF 中的完整中文摘要和表 3 的逐行数值。将每棵树用时与测试 AUC 交换，会触发质量检查失败。另从 Word 文档 XML 核对了 5 行 3 列。
- 图 10 从原稿裁取，坐标轴与图内标签保留英文，图注译为中文。两页中文样张的第二页含 740 × 576 图像，程序检查图与图注同页，渲染抽查可辨两条曲线、图例和坐标轴。原稿裁切坐标及表格结构属于此回归样本的固定输入。
- [中文 PDF 样张](../../test-out/literature-figure-20261202/literature/xgboost-abstract-table3-fig10.pdf) · [Word 样张](../../test-out/literature-figure-20261202/literature/xgboost-abstract-table3-fig10.docx) · [三组双语片段](../../test-out/literature-final-20261202/literature/reference-excerpts.pdf)

## 重跑与交付

`npm run literature:check` 运行全语料。单篇复现使用 `npm run literature:check -- --only=87b526`。论文清单和文件位于本地 test-materials/literature。脚本默认按运行批次新建输出目录。日常 `npm test` 可在缺少本地语料时独立运行。

19 个核心回归脚本通过。构建的 Windows 便携程序通过包一致性核验，实际启动后 40 项原生检查通过。

[修复前记录](../../test-out/literature-before-20261202/literature/report.json) · [修复后全量记录](../../test-out/literature-final-20261202/literature/report.json) · [图 10 专项复验](../../test-out/literature-figure-20261202/literature/report.json) · [便携版验收](../../test-out/literature-after-20261202/portable/report.json) · [当前下载页](https://github.com/Fangster-1/PPtor/releases/latest)

## 单篇在线验收

已获得对同一篇 XGBoost 论文调用配置服务的授权。对现有 dist 便携配置执行预检，应用报告 MinerU 和翻译凭据均解密失败，流程在发出网络请求之前结束。在线模型的实际译稿、耗时和费用仍待验证。[预检记录](../../test-out/literature-online-config-20261202/xgboost-live/report.json)

后续版本使用通用在线测试入口，参数见[测试指南](../testing.md)。
