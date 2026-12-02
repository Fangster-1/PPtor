# 移除论文问答功能设计

日期：2026-10-28。范围：PPtor 0.2.0，删除论文问答、问答会话、问答导入和译文库 QA 索引。

## 目标

从项目中完整移除论文问答功能：聊天窗口、问答 IPC、会话存储、文档导入、译文库 QA 文本索引、桌宠/托盘入口、测试、当前文档和历史问答数据。保留 PDF 解析、普通翻译、多模态翻译、导出、翻译记录和翻译文档库。

## 已确认决策

- 直接删除全部问答代码和界面，不保留休眠功能。
- 一并删除问答历史数据、QA 会话文件和译文库 QA 文本索引。
- 输出目录（`translated/`）、翻译记录、翻译缓存、成果快照和模型凭据保留。
- `test-materials/` 私有原始文献保留，不按问答历史删除。
- 版本升级到 `0.2.0`。
- 历史发布报告保留，但注明问答功能已在 0.2.0 移除；当前 README、架构、测试和开发文档不再描述问答。

## 删除的代码

### 主进程

- `src/main/chat/window.js`
- `src/main/chat-smoke.js`
- `src/main/core/qa.js`
- `src/main/core/library.js`
- `src/main/ipc/qa-sessions.js`
- `src/main/ipc/qa-imports.js`
- `src/main/ipc/doc-loader.js`

### 渲染层

- `src/renderer/chat.html`
- `src/renderer/chat.css`
- `src/renderer/chat.js`

### 需要修改的混合文件

- `src/main/main.js`
  - 移除聊天窗口导入、`chat:open`/`qa:open` 动作和聊天窗口可见性联动。
  - 移除托盘/右键菜单中的问答入口。
  - “打开翻译文档库文件夹”改为按 `config.output.libraryDir` 或默认 `translated` 解析，不再依赖 `library.js`。
- `src/main/ipc/index.js`
  - 移除 `qa:*`、`chat:*`、`library:*` handlers。
  - 移除 `qaStore`、`qaImports`、`qaRequests`、`chatWin` 和 `library` 依赖。
  - 保留 `ask-gateway`，继续用于非英文论文的继续/跳过确认。
  - `jobManager` 移除 `qaCreateSession` 依赖。
- `src/main/ipc/job-manager.js`
  - 移除 `qaCreateSession` 参数、翻译后创建问答会话和 `qaSources` 返回值。
- `src/main/ipc/broadcast.js`
  - 只向桌宠广播，移除聊天窗口依赖。
- `src/main/core/pipeline.js`
  - 移除 `library` 导入和两处 `registerWork` 调用；翻译产物和 registry 记录不变。
- `src/main/preload.js`
  - 移除 `chat*`、`qa*`、`onQa*`、`matchLibrary`、`listLibrary` 接口。
- `src/main/config.js`
  - 移除 `chat` 配置键、默认校验和窗口 bounds 校验；已有 `chat` 字段在读取时忽略。
- `src/main/menu.js`
  - 移除“就译文提问…”。
- `src/main/smoke.js`
  - 移除 `qaState` IPC 检查，改用配置或任务 IPC 验证。
- `src/renderer/index.html`
  - 移除“论文问答”菜单项。
- `src/renderer/pet/menu-panel.js`
  - 移除 `menuQaOpen` 绑定。
- `src/renderer/pet/drop.js`
  - 只处理 PDF 翻译；移除译文库匹配、`qaLoadDoc`、`chatToggle` 和问答提示。
  - 非 PDF 拖入显示不支持提示。
- `src/renderer/pet/task.js`
  - 移除结果卡“论文问答”按钮。
- `src/renderer/pet/main.js`
  - 移除帮助文案中的问答说明。
- `src/renderer/pet/wizards.js`
  - 将“翻译和问答都用它”改为只描述翻译。

### 测试

删除：

- `scripts/chat-interaction-regression.js`
- `scripts/document-load-regression.js`
- `scripts/literature-safety-regression.js`
- `scripts/literature-regression.js`
- `scripts/prepare-literature-corpus.py`

修改：

- `scripts/verify.js`：移除已删除脚本，更新套件数量。
- `scripts/lifecycle-regression.js`：移除 chat bounds、QA 会话恢复、QA 当前会话回答、doc-loader 和 QA IPC 测试，保留配置/凭据/任务生命周期。
- `scripts/runtime-regression.js`：移除 QA/library/doc-loader/chat-smoke 文件检查和 library 索引测试，保留翻译、导出和配置检查。
- `scripts/selftest.js`：移除问答检索、library 登记、上下文 QA 压缩和 chat CSS 检查，保留翻译、解析、导出检查。
- `scripts/integrity-regression.js`、`scripts/pet-ui-regression.js`：移除 library/译文拖回问答检查。
- `scripts/multimodal-user-flow-regression.js`：移除 `qaLoadDoc`/`qaState` 断言，保留翻译和多模态导出。
- `scripts/model-catalog-user-flow-regression.js`：移除 `qaLoadDoc`/`qaAsk` 门禁断言，保留翻译门禁和重新配置流程。
- `scripts/package-integrity-check.js`、`package.json`：移除 `chat-smoke` 文件特例和 `chat:check`。
- `scripts/runtime-regression.js` 中 paths 的 `--chat-smoke` 隔离断言删除。

## 数据清理

删除：

- `config/qa-sessions.json`
- `config/library-index/`
- `dist/config/qa-sessions.json`
- `dist/config/library-index/`
- `release/config/qa-sessions.json`
- `release/config/library-index/`
- `test-out/qa-*`
- `test-out` 中含 `chat-smoke-results` 的问答批次
- 含问答断言的旧测试批次（`model-catalog-final2`、`multimodal-live` 等按实际内容判断）
- `docs/reports/literature-testing-20261022.md`

保留：

- `translated.json`、`translated/`、翻译缓存和成果快照
- `release/translated-fixed-20261001`
- `dist/config/settings.json` 和加密凭据
- `test-materials/` 私有原始文献
- 非问答测试证据

## 行为变化

- 桌宠只接受 PDF；Markdown、HTML、DOCX 等不再导入问答。
- 翻译完成后不显示问答按钮。
- 启动、托盘和右键菜单不再出现问答入口。
- 翻译文档库仍可通过菜单打开和更改路径。
- 普通翻译、多模态翻译、缓存复用、补格式和导出行为不变。

## 文档与版本

- `package.json`、`package-lock.json` 版本改为 `0.2.0`。
- README：删除文档问答章节、操作表问答项、隐私说明中的问答内容，更新简介和版本。
- `docs/architecture.md`：删除 QA 模块、会话数据、IPC 和隐私说明中的问答部分。
- `docs/testing.md`：删除 QA/文献测试命令和条目，更新离线套件数量。
- `docs/development.md`：删除 QA 相关目录职责和修改约定。
- `docs/release.md`：更新当前版本和构建产物名称。
- 新增 `docs/reports/release-0.2.0.md`，记录移除范围、数据清理、测试和产物。
- `CHANGELOG.md` 增加 0.2.0 条目。
- 历史发布报告保留，补充“问答功能已在 0.2.0 移除”的说明；不重写历史记录。

## 验收

- 源码和打包文件中不再存在聊天窗口、QA IPC、QA 会话、QA 导入、library 索引代码。
- 桌宠拖入非 PDF 只提示支持 PDF 翻译。
- `npm test` 剩余离线套件全部通过。
- `npm run smoke` 原生验收通过；移除 `qaState` 检查后更新检查数量说明。
- 构建 `dist/PPtor-0.2.0-portable.exe`，`npm run package:check` 通过，40/40 便携 smoke 通过。
- 删除旧 `PPtor-0.1.2-portable.exe` 及旧校验文件，保留新 0.2.0 产物。
- 数据清理前后核对：翻译配置、译文和缓存不变；问答数据已删除。

## 风险与限制

- 删除 `library-index` 后，旧译文不能再通过拖回桌宠恢复问答；这是预期行为。
- 历史报告中仍可能出现问答描述，已标注移除说明；当前文档不再提供入口。
- `test-materials` 不再被自动化测试使用，但保留为私有原始材料，后续可单独清理。
