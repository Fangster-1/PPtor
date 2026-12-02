# PPtor 0.3.0 发布验收

日期：2026-10-28。平台：Windows x64。目标：彻底移除 Google Gemini 支持。

## 变更范围

- 删除向导中的 Google Gemini 预设和 Google 域名识别。
- 删除默认 `profile-gemini-20-flash` 档位及 `providerKeys.gemini`。
- 删除 Gemini 模型别名、Google 请求特判、原生 `/v1beta/models` 拉取、免费 Flash 过滤和 `raw` 选项。
- 删除 Gemini 上下文窗口规则，未知模型按默认 32K 兜底。
- 加载旧配置时自动删除 Gemini 档案、其独占凭据和 `providerKeys.gemini`；当前激活 Gemini 时回退到第一个保留档案。

保留 DeepSeek、智谱 GLM、小米 MiMo 和自定义 OpenAI 兼容接口。

## 离线回归

```powershell
npm test
```

- 19 个回归脚本全部通过。
- 新增 `removed-google-profile-migrates-on-load`：旧 Gemini 配置加载后回退 DeepSeek，档案、凭据与 providerKeys 均被清理。
- `node scripts/selftest.js`：256 项通过，0 失败。
- `npm run model:check`：模型目录与失效门禁通过，Google 专项用例已移除。

## 原生验收

源码版 `npm run smoke` 全部通过，覆盖桌宠、托盘、菜单、拖拽、多模态开关、实际 PDF 导出与窗口释放。

便携版：

```powershell
powershell -File scripts/run-native-smoke.ps1 `
  -Executable dist/PPtor-0.3.0-portable.exe `
  -OutputDirectory test-out/portable-0.3.0-20261028
```

结果：`ok: true`、`version: 0.3.0`、`packaged: true`，40 项检查通过，0 失败；renderer 就绪 624 ms。证据：`test-out/portable-0.3.0-20261028/report.json`。

## 交付

- 程序：`dist/PPtor-0.3.0-portable.exe`
- 大小：102,271,401 字节
- SHA-256：`396baf5697239bb2480f0ef446c3f4698585704fa93aaa1088eb1cba94bc12b1`
- 包一致性：`npm run package:check` 通过，53 个文件一致；`dist/integrity-report.json` 已更新。

## 兼容性与限制

- 现有 Gemini 档案和 Google API Key 会在首次启动时从配置删除，不可恢复；需要保留时应在升级前自行备份。
- 手动填入 Google 地址的自定义档案同样会被删除，因为 Google 专属模型列表与别名逻辑已不存在。
- 其他 OpenAI Chat Completions 兼容接口仍按标准 `/models`、翻译与模型检测流程运行。
- 本轮未调用真实收费模型，未上传私人论文；固定响应只验证流程和导出。
