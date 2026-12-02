# PPtor 0.4.0 发布验收

日期：2026-11-07。平台：Windows x64。目标：修复配置密文跨机器解密失败被静默吞掉的问题。

## 变更范围

- `src/main/config.js`：记录“密文存在但本机解密失败”的内存状态，新增 `getCredentialDecryptStatus()`；`publicConfig` 附带 `credentialDecrypt` 提示位。重新填写凭据后提示自动消失；状态不写入配置文件。
- `src/main/ipc/job-manager.js`：无 API Key 且属解密失败时，任务门禁返回“翻译 API Key 无法在本机解密（配置可能来自其他电脑），请打开设置重新填写”，code 仍为 `NO_API_KEY`；向解析链路传递 `credentialDecryptFailed` 标志。
- `src/main/core/parser.js`：MinerU Token 为空且属解密失败时，报错改为提示重新填写，而不是笼统的“未配置”。
- `src/renderer/pet/menu-panel.js`、`wizards.js`：菜单连接状态、模型名提示与配置向导占位符按解密失败状态显示“无法在本机解密，请重新填写”。
- `scripts/runtime-regression.js` 新增用例 `undecryptable credentials surface a re-enter hint`；`scripts/lifecycle-regression.js` 的 config mock 补齐新导出。

翻译主流程、模型名检测、多模态翻译与 0 Token 重排保持不变。

## 离线回归

```powershell
npm test
```

- 19 个回归脚本全部通过。
- 新增用例覆盖：解密失败状态、publicConfig 提示位、任务门禁文案、重填后提示消失。
- `node scripts/selftest.js`：256 项通过，0 失败。
- `npm run model:check`：模型目录与失效门禁通过。

## 原生验收

便携版：

```powershell
powershell -File scripts/run-native-smoke.ps1 `
  -Executable dist/PPtor-0.4.0-portable.exe `
  -OutputDirectory test-out/portable-0.4.0-20261107
```

结果：`ok: true`、`version: 0.4.0`、`packaged: true`，40 项检查通过，0 失败；renderer 就绪 715 ms。证据：`test-out/portable-0.4.0-20261107/report.json`。

## 交付

- 程序：`dist/PPtor-0.4.0-portable.exe`
- 大小：102,272,423 字节
- SHA-256：`b353ef7331c7f4381bc183026270a15ab5a888da751f084e8c229a4e88724858`
- 包一致性：`npm run package:check` 通过，53 个文件一致；`dist/integrity-report.json` 已更新。构建过程执行 signtool 步骤；SHA-256 校验和不等同于发布者数字签名。

## 清理清单

- 删除 `dist/PPtor-0.3.0-portable.exe` 及同名 `.sha256`（已被 0.4.0 取代，进回收站）。
- 删除 `dist/win-unpacked/`（可由 `npm run dist` 重建；如需重跑包内一致性检查先重新构建）。
- 保留 `dist/config`、`dist/translated`（真实运行数据）、`test-out/` 证据批次与清理记录、docs/ 样例 PDF（此前用户已确认保留）。

## 兼容性与限制

- 升级后原配置的密文仍无法在本机解密（DPAPI 绑定原 Windows 用户/机器），行为从“静默置空、报未配置”改为明确提示重新填写；重填后以本机上下文重新加密。
- 升级方式：退出旧程序后将新 EXE 放入原便携目录，同目录配置与文档库继续使用。
- 本轮未调用真实收费模型，未上传私人论文；固定响应只验证流程和导出。构建期间 electron-builder 裁剪 `win-unpacked/locales` 多余语言包（53 个）经用户确认后执行。
