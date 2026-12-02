# 移除 Google Gemini 支持设计

日期：2026-10-28。范围：PPtor 0.3.0，彻底移除 Google Gemini 的配置入口、专属兼容逻辑和测试。

## 目标

- 向导和默认模型档案中不再出现 Google Gemini。
- 删除 Gemini 模型别名、原生模型列表拉取、免费模型过滤、请求特判和上下文窗口规则。
- 已配置 Gemini 的用户在启动时自动迁移到保留的模型档案，并清理 Gemini 专属密钥引用。
- 其他 OpenAI Chat Completions 兼容接口保持不变。

## 配置迁移

- `STANDARD_PROFILES` 删除 `profile-gemini-20-flash`。
- `DEFAULTS.translate.providerKeys` 删除 `gemini`。
- `inferProvider` 不再把 Google 域名识别为 `gemini`，统一落入 `custom`。
- 新增 `migrateRemovedGemini(translate)`：
  - 删除 `provider === 'gemini'` 或 API 地址属于 Google 的模型档案。
  - 清理被删除档案独占的凭据，以及 `providerKeys.gemini`。
  - 如果当前激活档案被删除，切换到第一个保留档案并重新同步投影字段。
  - 仅在检测到 Gemini 数据时触发一次持久化。
- 迁移在 `initStore` 和 `applyConfigPatch` 中执行，避免旧配置或旧补丁重新引入 Gemini。

## 翻译层

- `resolveModelAlias` 删除 Gemini 别名映射。
- 请求体统一保留 `tool_choice: 'none'`，删除 Google 例外。
- `listModels` 只使用标准 `${baseUrl}/models`；删除 Google 原生 `/v1beta/models`、`generateContent` 过滤、免费 Flash 过滤和 `raw` 选项。
- `model-catalog.js` 同步移除 `raw: true`。
- `context.js` 删除 Gemini 上下文窗口规则，Gemini 模型名按未知模型 32K 兜底。

## 界面

- `wizards.js` 删除 Google Gemini 预设和 Google 域名识别。
- 向导保留 DeepSeek、智谱 GLM、小米 MiMo、自定义。

## 测试与文档

- `model-catalog-regression.js` 删除 Google 原始列表用例。
- `selftest.js` 删除 Gemini 上下文断言，通用 `inputTokenLimit` 提取用例改用普通模型名。
- `lifecycle-regression.js` 增加“保存 Gemini 档案被迁移并回退”的回归。
- 更新 CHANGELOG、README 版本与发布文档，新增 0.3.0 发布报告。
- 版本升到 0.3.0，重新构建并验收。

## 非目标

- 不删除用户自定义的其他 OpenAI 兼容接口。
- 不改变 DeepSeek、智谱、MiMo 的现有行为。
- 不清理 `test-out` 历史证据。
