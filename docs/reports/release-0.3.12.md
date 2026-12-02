# PPtor 0.3.12 发布验收

> 历史记录：文中涉及的论文问答与文献测试入口已在 0.2.0 移除；以下内容仅代表 0.3.12 当时的结果。

日期：2026-10-22（Asia/Shanghai）。平台：Windows x64。最终程序已经实际启动并完成隔离验收。

此文是 0.3.12 历史记录。0.3.13 发布后，旧 EXE 已清理，原包校验和与一致性报告保存在该版本测试目录；当前交付见 [0.1.1 发布报告](release-0.1.1.md)。

## 交付

| 项目 | 结果 |
| --- | --- |
| 程序 | `PPtor-0.3.12-portable.exe`（历史版本，已清理） |
| 大小 | 102,295,365 字节，约 97.56 MiB |
| SHA-256 | `9dce7e636ed9d4859749f54bfdfafb6c16ad69f40d0413dc7b0b33ee0270563e` |
| 校验文件 | [历史 SHA-256](../../test-out/release-0.3.12/portable.sha256) |
| 包一致性 | [历史包报告](../../test-out/release-0.3.12/packaged-integrity.json)，60 个源码/资源文件匹配 |
| 签名 | 未进行发布者数字签名；哈希用于确认文件内容 |
| 包内运行时 | Electron 44.7.2、Node.js 24.21.0、Chromium 152.0.7977.149 |

版本已统一到包配置、锁文件、README、变更记录和当前发布说明。构建使用锁定依赖，未自动升级或降级构建工具链。

## 验证结果

| 验证 | 结果与证据 |
| --- | --- |
| 完整离线回归 | 17 个回归脚本通过；`test-out/release-0.3.12/core-final.log` |
| 原生 PDF.js | 通过；`test-out/release-0.3.12/pdf-region/report.json` |
| 原生 PDF / Word 排版 | 修复后通过；`test-out/release-0.3.12/fixed/layout/layout-regression.json` |
| 公式故障恢复 | 8 份 Word：6 份公式图片成功，持续错误与其他错误各 1 份保留原文；[报告](../../test-out/release-0.3.12/final/formula-capture/report.json) |
| 原生视觉处理与流程回放 | 通过；`test-out/release-0.3.12/fixed/multimodal/report.json`、`fixed/multimodal-flow/report.json` |
| 聊天窗口 | 通过；`test-out/release-0.3.12/chat-check-fixed.log` |
| 真实文献 | [87/87 输入通过](../../test-out/release-0.3.12/literature/report.json)，68 份英文 PDF 共 1,000 页、3 份英文 DOCX、16 份无效反例；Unicode 路径与重复导入检查通过 |
| 最终便携 exe | [40/40 项通过](../../test-out/release-0.3.12/portable-final-smoke/report.json)，`version: 0.3.12`、`packaged: true` |
| 依赖审计 | 运行依赖 0 项；全依赖 8 项中危、0 项高危、0 项严重；审计记录在 `test-out/release-0.3.12/audit-*.json` |

全依赖的 8 项中危记录来自 electron-builder 的构建工具依赖链，根提示涉及 sprintf-js 的精度参数拒绝服务问题。没有据此执行会改变构建工具版本的自动修复；也不能用运行依赖的 0 项结果概括整个工具链安全性。

初次排版验收再次遇到 `UnknownVizError`。新增最小故障注入测试先确认失败，再将该错误限定为最多三次截图尝试，整体仍受 10 秒期限约束。其他错误不重试；尺寸限制和完整 TeX 回退保留。复测包含自然截图、一次注入错误、持续错误及其他错误，均符合预期，并检查窗口释放。没有宣称已证明 Chromium 内部错误原因。

一轮候选便携检查启动早于最终打包完成，并误传了不包含 `source.md` 的外部材料目录，因此失败。该记录位于 `portable-smoke/`，不计入最终验收。最终打包进程返回 0 后重新生成哈希，使用默认隔离材料启动最终 exe，结果以 `portable-final-smoke/` 为准。

## 项目整理

删除可再生成的冗余文件共约 **1,025.72 MiB**：重复文献渲染中间结果、旧合成测试目录、Python 字节码、旧版 exe 与校验和，以及校验完成后的解包程序目录。该数字是删除文件总量，不是扣除本次新包和新测试报告后的净磁盘变化。

保留当前完整测试结果；历史文献验收保留总报告与六张联系表，故障复现报告、日志和代表性导出样本归入 `test-out/literature-evidence-20261022`。私有文献库和原始来源保持不动。`test-out/release-0.3.12/literature` 中与审计目录重复的页面/裁切文件已清理，只保留 `report.json`；完整原始副本保留在 `test-out/audit-20261022-literature`。

对真实配置、缓存、译文、历史运行数据与私有文献共 **697 个文件**，比较整理前后的完整路径、大小和修改时间，未发现变化。这是文件状态核对，不声称对每个保留文件重新做了内容哈希。清理明细与核对结果分别为 `test-out/release-0.3.12/cleanup.json`、`data-preservation.json`。

技术说明集中到 [文档索引](../README.md)：用户说明、架构、开发、测试、发布各司其职；上一次文献测试移入历史报告，保留其 0.3.11 版本事实。原生测试使用新批次目录，不再重置已有输出。

## 验收范围

本轮没有上传私人文献或调用收费翻译接口。视觉流程采用固定响应，真实文献验证导入、文本、分段、检索及抽样渲染；没有评价真实模型译文、MinerU 在线解析或问答答案的语义准确率。

交付目录保留便携 exe、哈希、包一致性报告和发布验证摘要。为减少重复程序文件，已删除 `dist/win-unpacked`；再次运行包内一致性检查前需要重新构建。`dist/config`、`dist/cache`、`dist/translated` 和历史 `release` 运行数据继续保留。
