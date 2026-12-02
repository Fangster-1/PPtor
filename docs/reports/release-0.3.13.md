# PPtor 0.3.13 发布验收

> 历史记录：文中涉及的独立聊天窗口已在 0.2.0 移除；以下内容仅代表 0.3.13 当时的结果。

历史记录：当前发布版本已统一为 [0.1.1](release-0.1.1.md)，功能不变；此文保留原构建的版本与测试事实。

日期：2026-10-22（Asia/Shanghai）。平台：Windows x64。此版本包含英文论文转中文的组图恢复、双语图注分页、未完成论文补译及加载优化，并完成项目整理与便携版重打包。

## 交付

| 项目 | 结果 |
| --- | --- |
| 程序 | `PPtor-0.3.13-portable.exe`（已由 0.1.1 替代） |
| 大小 | 102,299,282 字节，约 97.56 MiB |
| SHA-256 | `dfa9ad628190c09d31c38d3bf676770f0cbd46eceb423180f9f296ffd7a9d578` |
| 校验文件 | [历史 SHA-256](../../test-out/release-0.3.13/portable.sha256) |
| 包内容 | 60 个源码/资源文件与工作区一致；直接依赖及 PDF.js 引擎校验通过 |
| 签名 | 未作发布者数字签名；校验和只用于确认文件内容 |
| 运行时 | Electron 44.7.2、Node.js 24.21.0、Chromium 152.0.7977.149 |

包校验记录已另存为 [本版本快照](../../test-out/release-0.3.13/packaged-integrity.json)，不依赖未来可能被新版本覆盖的 dist 报告。交付摘要见 [历史交付记录](../../test-out/release-0.3.13/verification.json)。

## 整理结果

- 用户说明统一为英文论文 PDF 翻译成简体中文并重新排版，明确图内文字通常保留英文、组图恢复条件、补译与强行重翻的区别。
- 当前版本同步至包配置、锁文件、README、变更记录和发布文档；旧报告保留原版本事实，清楚标为历史记录。
- 共享组图材料移至 `scripts/fixtures/split-figure.js`；补译测试改名为 `partial-retry-regression.js`；组图、页尾边界与包校验具有 npm 命令入口，CI 加入组图导出和边界检查。
- 删除重复测试说明和冗长英文注释，关键函数与边界只保留简短中文注释。提示词、正则和测试材料中的代码文本不作为注释删除。未改动第三方依赖源码与许可证。
- 删除旧 EXE、已验证的解包程序、构建调试文件、重复组图样张和 Electron 测试缓存，共 1849 个文件、684.73 MiB。这是删除文件总量，不是扣除新包与新测试后的净磁盘变化。
- 保留源代码、回归测试、历史报告、最终样张、私有文献、真实配置、成果缓存及译文。对 697 个真实数据文件核对完整路径、大小和修改时间，未发现变化；没有将此核对表述为逐文件内容哈希验证。

清理记录：[第一阶段](../../test-out/release-0.3.13/cleanup-intermediate.json)、[发布后清理](../../test-out/release-0.3.13/cleanup-final.json)、[数据保留核对](../../test-out/release-0.3.13/data-preservation.json)。旧版 EXE 在新包通过验收后删除；旧包哈希与一致性记录保留在 0.3.12 测试目录。

## 验证结果

| 检查 | 结果 |
| --- | --- |
| 完整离线回归 | 19 个脚本通过；[日志](../../test-out/release-0.3.13/core.log) |
| 组图与中文混排 | 原 PDF 裁切、中文/双语 PDF、HTML、Word 结构和图注同页通过；[报告](../../test-out/release-0.3.13/native/figure-mixed-layout/report.json) |
| 页尾中文图注 | 0/10/20/30 mm 四个位置均通过；[报告](../../test-out/release-0.3.13/native/figure-caption-boundary/report.json) |
| 宽表与公式排版 | 通过；[报告](../../test-out/release-0.3.13/native/layout/layout-regression.json) |
| 公式截图恢复 | 八份 Word 导出，重试及原文回退通过；[报告](../../test-out/release-0.3.13/native/formula-capture/report.json) |
| PDF.js 区域渲染 | 两页、六次裁切、同页缓存、取消与窗口释放通过；[报告](../../test-out/release-0.3.13/native/pdf-region/report.json) |
| 视觉处理与界面回放 | 通过；[处理报告](../../test-out/release-0.3.13/native/multimodal/report.json)、[流程报告](../../test-out/release-0.3.13/native/multimodal-flow/report.json) |
| 独立聊天窗口 | 通过；[日志](../../test-out/release-0.3.13/chat.log) |
| 最终便携 EXE | 40/40 项通过，版本 0.3.13、packaged=true；[报告](../../test-out/release-0.3.13/portable/report.json) |
| 依赖审计 | 运行依赖 0 项；全依赖 8 项中危、0 项高危、0 项严重。未在整理时自动升级依赖；[记录](../../test-out/release-0.3.13/audit-all.json) |

便携程序中的渲染器就绪记录为 603 ms，从 Electron 进程启动计时，不包含启动器解压全过程，也不代表冷启动或可移动盘性能。

本次源码改动以整理为主，上一轮 87 个本地文献用例与 Microsoft Word 实际分页验证的范围见 [源码审查记录](source-audit-20261022.md)，不计作本版本重新执行的测试。本轮未上传私人论文或调用真实翻译接口；固定响应与结构检查不能替代真实译文、在线 MinerU 解析质量验收。

## 交付目录

`dist` 保留当前便携 EXE、SHA-256、包一致性报告及版本摘要。`win-unpacked` 已在验证后删除，需要重跑包内一致性检查时先重新构建。现有 `dist/config`、`dist/cache`、`dist/translated` 和历史 `release` 运行数据均保留。
