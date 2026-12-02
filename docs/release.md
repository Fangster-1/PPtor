# 构建与发布

当前版本为 0.4.1，目标是 Windows 10/11 x64 单文件便携程序。版本、依赖和文件白名单以 `package.json` 与 `package-lock.json` 为准；历史结果保留在 `docs/reports/`。

## 构建

```powershell
npm ci
npm test
npm run dist
npm run package:check
```

`predist` 确保锁定版本的 Electron 运行时已安装。`dist` 同时生成解包目录和便携 EXE，不必先执行 `pack`；只需要解包程序调试时使用 `npm run pack`。

```text
dist/PPtor-0.4.1-portable.exe
dist/PPtor-0.4.1-portable.exe.sha256
dist/integrity-report.json
dist/win-unpacked/
```

应用按白名单打入运行源码、图标、依赖和许可证，排除配置、缓存、译文、真实文献、技术文档及测试脚本。用户无需安装 Node.js、Python、MinerU 命令行或 Microsoft Word。翻译仍依赖配置的网络接口。

## 验收

先执行 [测试指南](testing.md) 中受影响的原生套件，再验收最终 EXE：

```powershell
powershell -File scripts/run-native-smoke.ps1 `
  -Executable dist/PPtor-0.4.1-portable.exe `
  -OutputDirectory test-out/portable-new-run
```

包校验比对源码、资源、直接依赖及 PDF.js 引擎文件，生成 SHA-256。原生验收必须使用新目录，核对 `ok: true`、版本正确及 `packaged: true`；源码版报告不能代替便携版验收。便携启动器可能转交子进程，不能只看启动器退出码。SHA-256 不等同于发布者数字签名。

包内保留原生 smoke 入口，用于验证实际发布程序。

将包大小、哈希、签名状态、测试结果、清理清单和数据核对写入版本报告。本次结果见 [0.4.1 发布验收](reports/release-0.4.1.md)，此前结果见 [0.3.0 发布验收](reports/release-0.3.0.md)。

## 清理与升级

新包通过校验及原生验收后，才能删除旧版 EXE。`win-unpacked` 是可重建的中间产物，交付整理时可以删除；之后如需重跑包内一致性检查，先重新构建。

本工作区的 `dist` 和 `release` 含真实运行数据，不能整目录清空。清理范围必须逐项确认，保留配置、成果缓存、译文及私有文献。重复样张和 Electron 测试缓存可以删除，历史报告和必要故障证据保留。

用户退出旧程序后，将新 EXE 放入原便携目录，即可继续使用同目录数据。自定义译文库需单独备份；换电脑可能需要重新填写绑定原 Windows 用户的密钥。
