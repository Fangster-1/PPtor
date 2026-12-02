# PPtor 0.1.1 发布验收

验收日期：2026-10-23（Asia/Shanghai）。按指定将当前版本统一为 0.1.1。此次只调整版本标识和当前文档，功能与此前 0.3.13 一致；原始历史报告保留其版本事实。

| 项目 | 结果 |
| --- | --- |
| 便携程序 | [PPtor-0.1.1-portable.exe](../../dist/PPtor-0.1.1-portable.exe) |
| 大小 | 102285273 字节，约 97.55 MiB |
| SHA-256 | `f1cf845e2c2edfdd570c7055bb5fd30d0279ec961e322378f149d5781dbfdf8b` |
| 校验文件 | [SHA-256](../../dist/PPtor-0.1.1-portable.exe.sha256) |
| 包配置及锁文件 | 根版本和应用版本均为 0.1.1，未修改第三方依赖版本 |
| 包一致性 | 60 个源码/资源文件及直接依赖、PDF.js 引擎校验通过；[记录](../../test-out/release-0.1.1/packaged-integrity.json) |
| 最终 EXE 验收 | 40/40 项通过，version=0.1.1、packaged=true；[报告](../../test-out/release-0.1.1/portable/report.json) |

程序已重新构建，既修改文件名，也修改包内版本和 Windows 版本资源。当前 README、测试命令、发布指南、文档索引和变更记录已同步。Windows 读取的文件版本与产品版本均为 0.1.1。

本次没有改动翻译和排版逻辑，因此没有重复执行全部语料与翻译回归；此前功能验证见 [0.3.13 历史报告](release-0.3.13.md)。校验和用于确认文件内容，不代替发布者签名。

新 EXE 验收后清理旧版 EXE、旧交付摘要和解包中间目录，配置、缓存、文献和译文保留。交付摘要见 [verification-0.1.1.json](../../dist/verification-0.1.1.json)。
