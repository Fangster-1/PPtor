# 开发与维护

## 环境与启动

开发环境为 Windows x64、Node.js 22.12 或以上、npm。CI 使用 Node.js 24。运行便携版无需 Node.js、Python、MinerU 命令行或 Microsoft Word。

```powershell
npm ci
npm run setup:runtime
npm start
```

`npm run dev` 使用开发启动参数。`setup:runtime` 安装锁定版本的 Electron 运行时；首次构建也会通过 `predist` 执行。依赖版本以 `package.json` 和锁文件为准，使用 `npm ci` 还原。

Electron 下载较慢时，可仅在当前终端设置镜像：

```powershell
$env:ELECTRON_MIRROR = 'https://npmmirror.com/mirrors/electron/'
npm run setup:runtime
```

`.npmrc` 使用官方 npm registry。修改依赖时同步锁文件，并按 [测试指南](testing.md) 验证受影响路径。Electron 随桌面程序发布，需要按运行时依赖对待，不能只看 `npm audit --omit=dev`。

## 目录职责

| 目录或文件 | 用途 / 维护方式 |
| --- | --- |
| `src/` | 运行源码；模块边界见 [架构与数据](architecture.md) |
| `assets/`、`build/icon.ico` | 托盘与程序图标，参与打包 |
| `scripts/`、`scripts/fixtures/` | 可重复回归、合成材料与发布校验；不打入应用 |
| `docs/` | 当前技术说明及独立历史报告 |
| `.github/workflows/verify.yml` | Windows 离线回归、原生验收和依赖审计 |
| `node_modules/` | 安装依赖，可通过锁文件恢复；开发和打包期间保留 |
| `test-materials/` | 私有真实文献及来源清单；由 Git 忽略，按需备份 |
| `test-out/` | 测试报告、日志与样张；按运行批次保存 |
| `dist/` | 当前便携 exe、解包目录和包校验报告；也可能有真实运行数据 |
| `config/`、`cache/`、`translated/` | 开发运行数据，可能包含密钥、成果快照和译文 |
| `release/` | 当前工作区保留的历史运行数据；不作为新的构建目标 |

不要整目录删除 `dist` 或 `release`：本工作区两者含真实配置、译文及成果缓存。清理只针对确认可重新生成的程序二进制、重复测试样张、下载中间文件和字节码。重要报告及故障证据保留，测试用真实文献与原始文献分开管理。

## 修改约定

维持主进程唯一队列，界面不建立并行翻译调度。任务事件携带任务身份。新增行为优先通过已有模块边界验证；不要把某篇论文的本机路径硬编码到运行源码。

不提交个人配置、API Key、Token、环境文件、缓存、真实论文或译文。原生回归默认写入新的输出目录；`PPTOR_TEST_OUTPUT_ROOT` 可将 PDF、排版与视觉套件集中到同一批次目录，详见测试指南。测试脚本不再使用写死的历史日期目录，也不重置已有输出目录。

版本以根包配置为来源。发布前同步包版本、锁文件、用户说明和变更记录；历史报告保留原版本。用户操作写在 README，机制写在架构文档，验收命令写在测试与发布文档，避免复制多份不同的技术说明。

源码注释只说明关键函数的职责、边界条件和必要的实现原因，使用简短中文。不写修改过程、生成来源或重复代码含义的说明。提示词、正则、输出文件中的元数据和测试样例属于程序内容，不能按源码注释批量删除。
