# 模型名自动检测与失效阻断设计

> 历史设计：Google Gemini 支持已在 0.3.0 移除；文中 Gemini 专属模型列表与过滤逻辑不再适用。

日期：2026-10-28。范围：PPtor Windows 桌面端翻译模型配置。

## 背景与目标

大模型服务商可能随时弃用或改名模型。用户配置的模型名失效后，现有程序仍会尝试调用，只在翻译或问答真正失败时暴露问题。目标是每次启动后台检测当前模型名是否仍存在于接口模型列表中；确认失效时阻止新翻译和新问答，并引导用户重新配置。

## 已确认决策

- 每次启动检测一次，放在后台，不阻塞桌宠出现。
- 启动检测超时 5 秒；接口返回很快时也不会影响启动。
- 只有“成功拿到非空模型列表，且当前模型不在其中”才判定失效并阻断。
- 网络失败、超时、401/403、404/405、空列表、接口不提供列表：状态为“无法确认”，不阻断。
- 失效时阻止新的翻译任务和新的问答请求；`reformat`、打开文档库、导入问答文档、查看已有会话等本地操作放行。
- 不自动改名、不自动切换模型；由用户重新配置。
- 检测结果只保存在内存，不写入 `settings.json`。
- 配置保存、模型档案保存或切换后自动重新检测。

## 模块与职责

### `src/main/core/model-catalog.js`（新增）

维护单例内存状态：

```text
status: 'unknown' | 'valid' | 'invalid'
model: string
resolvedModel: string
baseUrl: string
checkedAt: number
message: string
```

接口：

- `check(api)`：拉取模型目录并更新状态，返回状态副本。
- `current()`：返回状态副本。
- `isBlocked()`：仅 `status === 'invalid'` 时返回 true。
- `reset()`：清空旧状态。

内部要求：

- 使用模型身份（规范化 baseUrl、model、API Key 哈希）和递增请求序号阻止迟到结果覆盖新配置。
- 同时比较配置模型名与 `resolveModelAlias` 解析后的名称，均使用精确匹配。
- 模型列表统一去掉 `models/` 前缀。
- 不读取或输出密钥。

### `translator.listModels`（扩展）

- 增加选项 `{ timeoutMs, raw }`；默认 `timeoutMs` 仍为 30000。
- `raw: true` 时保留原始可对话模型，不做 Gemini“只保留免费 Flash”的展示过滤。
- 仍保留 Gemini `generateContent` 筛选、`models/` 前缀清理和现有返回值结构。
- 现有调用方不传选项时行为不变。

### `main.js`

- 在现有 `startConnectivityChecks` 中并行发起 `modelCatalog.check`。
- 检测完成后向桌宠发送 `pet:action`，动作为 `model-catalog`，携带状态。
- `getConnectivityStatus()` 增加 `catalog` 字段。
- 配置保存、模型档案保存、模型切换后触发重新检测。
- 提供控制器方法给 IPC 查询和手动重检；测试连接、获取模型列表、视觉能力检测不经过门禁。

### `job-manager`

`createJobManager` 增加 `getModelCatalog` 依赖：

- 普通翻译、补译、强行重翻在受理前检查；`invalid` 返回 `{ ok: false, code: 'MODEL_NAME_INVALID', message }`。
- `reformat` 不检查，继续使用本地成果。
- 无 API Key 的提示优先于模型失效提示。

### IPC 与问答

- `qa:ask` 在 API Key 检查后增加模型目录门禁；`invalid` 返回 `{ ok: false, code: 'MODEL_NAME_INVALID', message }`。
- `qa:loadDoc`、`qa:state`、会话切换/整理等本地操作不检查。
- `connectivity:status` 返回 `catalog` 状态。
- 新增 `model-catalog:check` 供界面和测试手动重检。

### 渲染层

- `src/renderer/pet/main.js` 处理 `model-catalog` 动作，保存到 `state.modelCatalog`。
- 失效时若未在翻译、未在等待确认，显示气泡：标题“模型名已失效”，说明当前模型名不再出现在接口列表，操作为“重新配置模型”并进入现有 `wizardTranslate(false)`。
- 菜单模型状态显示失败；点击模型设置进入现有配置向导。
- 重新配置成功、状态变为 `valid` 后清除失效气泡和菜单标记。
- 聊天窗口不新增配置入口；新问题由主进程返回统一提示。

## 数据流

1. 应用启动，桌宠界面就绪。
2. `startConnectivityChecks` 并行调用现有模型连接检查和 `modelCatalog.check`。
3. 检测：
   - 缺少 API Key、地址或模型：`unknown`。
   - 成功且列表非空：比较模型名，得到 `valid` 或 `invalid`。
   - 失败、超时、空列表：`unknown`，记录原因。
4. 状态广播到桌宠，并写入 `connectivity:status`。
5. 用户发起翻译或问答时读取同一状态；`invalid` 直接拒绝并提示。
6. 用户重新配置后，主进程清空旧状态并重检；有效则恢复入口。

## 错误处理

- 检测请求 5 秒超时，AbortController 中止。
- 迟到结果通过请求序号和模型身份丢弃。
- 失败只影响“能否确认”，不把网络问题升级为模型失效。
- 失效提示包含当前模型名和“重新配置模型”入口；不写配置、不自动修改用户模型。
- 检测过程不弹窗、不占用任务队列、不阻塞窗口显示。

## 测试

### 离线单元/集成回归

`scripts/model-catalog-regression.js`：

- 有效模型。
- 失效模型。
- 别名：`deepseek-flash` 对列表中的 `deepseek-chat`。
- Gemini 原始列表包含 Pro 模型，不被展示过滤误判。
- 超时、网络错误、401、404、空列表均为 `unknown`。
- 配置变化后旧请求结果被丢弃。
- `isBlocked()` 仅在 `invalid` 时为 true。

`scripts/model-gate-regression.js`：

- 失效时普通翻译、补译被拒；补格式放行。
- 失效时 `qa:ask` 被拒，`qa:loadDoc` 放行。
- 重新配置后状态恢复，翻译和问答重新可用。
- 现有 `NO_API_KEY`、`BUSY` 判断顺序不回归。

### 原生 UI 流程

`scripts/model-catalog-user-flow-regression.js`：

- 隔离数据目录与固定响应。
- 启动检测返回列表但不含当前模型：气泡出现，菜单标红。
- 拖入 PDF 被拒，提示重新配置。
- 通过模型向导保存有效模型：状态恢复，任务可执行。
- 无网络异常时显示“无法确认”，不阻断。

### 全量验证

- `npm test` 增加两个离线脚本并全部通过。
- 受影响的原生套件通过。
- 重新构建便携 EXE，`npm run package:check` 和 40 项 portable smoke 通过。
- 更新 README、架构/测试文档和 CHANGELOG。

## 不做的事

- 不自动挑选替代模型。
- 不把模型目录或检测时间写入配置。
- 不因接口不可用而阻断。
- 不改变现有翻译、多模态、问答的业务流程。

## 已知限制

- 若代理平台返回的模型列表不完整，有效模型可能被判定失效；用户可重新配置为列表中的模型，或改用提供准确列表的接口。
- 模型别名只覆盖 `resolveModelAlias` 已支持的映射；未知别名按原文精确比较。
- 检测只针对当前激活模型，不遍历模型库中的其他档案。
