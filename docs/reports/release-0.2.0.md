# PPtor 0.2.0 发布验收

日期：2026-10-28。平台：Windows x64。版本目标：移除论文问答功能后的首个便携版本。

## 变更范围

- 删除论文问答的聊天窗口、preload/IPC 接口、会话存储、文档导入、KaTeX 渲染入口及译文库 QA 索引。
- 删除桌宠结果卡、右键菜单、托盘和系统菜单中的问答入口；拖入操作只接受 PDF 并进入翻译。
- 移除 `chat` 配置键及聊天窗口位置校验；旧配置中的 `chat` 字段读取时忽略。
- 保留 PDF 解析、普通/多模态翻译、导出、翻译记录、成果快照和译文文档库。

## 离线回归

```powershell
npm test
```

- `scripts/verify.js` 执行 19 个回归脚本，全部通过。
- 独立运行 `node scripts/selftest.js`：258 项检查通过，0 失败。
- 模型目录与门禁：`npm run model:check` 通过，覆盖失效阻断、重排放行和恢复。

## 原生验收

源码版：

```powershell
npm run smoke
```

桌宠渲染、托盘恢复、拖拽、右键菜单、多模态开关、实际 PDF 导出、取消与窗口释放等检查全部通过。

便携版：

```powershell
powershell -File scripts/run-native-smoke.ps1 `
  -Executable dist/PPtor-0.2.0-portable.exe `
  -OutputDirectory test-out/portable-0.2.0-final-20261028
```

结果：`ok: true`、`version: 0.2.0`、`packaged: true`，40 项检查通过，0 失败；renderer 就绪 675 ms。该批次证据已在后续项目整理中清理，现保留 0.3.0 的同类便携验收。

## 交付

- 程序：`dist/PPtor-0.2.0-portable.exe`
- 大小：102,275,043 字节
- SHA-256：`7b8b674349e3459bc032ab7c228327d4cf7de9dfe63b52c86a41a630becfe58f`
- 包一致性：`npm run package:check` 通过，53 个源码/资源文件与依赖一致；`dist/integrity-report.json` 已更新。

## 限制

- 本轮验收未调用真实收费模型，未上传私人论文；固定响应只验证流程和导出，不代表真实翻译质量。
- 已按用户确认删除工作区中 `dist/config`、`release/config` 下的 `qa-sessions.json` 与 `library-index`；新版本不再读写这些文件。
- 0.1.2 的历史发布报告与变更记录保留，用于说明被移除功能的来源；其中的问答结论不适用于 0.2.0。
