# PPtor

PPtor 是一个 Windows 英文论文翻译工具。把 PDF 拖到桌面小幽灵上，就能生成简体中文译文。平时可以直接读 PDF，需要改译文时也可以导出 Word。

**[下载 Windows x64 便携版](https://github.com/Fangster-1/PPtor/releases/latest)**

<img src="docs/images/desktop-menu.png" alt="PPtor 桌宠和右键菜单，显示模型设置与输出格式" width="350">

## 第一次使用

1. 把下载的 EXE 放进可写的文件夹，然后双击启动。Windows 10 和 11 的 x64 系统可以直接运行。
2. 右键点击桌宠，填写翻译接口的 API 地址、模型名和 API Key。普通模式还需要 [MinerU Token](https://mineru.net/apiManage/token)。
3. 把一篇或多篇英文 PDF 拖到桌宠上。也可以从右键菜单选文件。翻译完成后点「打开译文」。

下一篇论文可以在当前任务运行时提交，会自动排队。桌宠隐藏后，单击托盘图标即可找回。

## 怎么选翻译模式

| 模式 | 需要配置 | 发送给服务商的内容 |
| --- | --- | --- |
| 普通 | MinerU Token 和兼容 OpenAI Chat Completions 的文本接口 | PDF 发给 MinerU，解析后的正文发给翻译接口 |
| 多模态 | 支持图片输入的兼容接口 | 本地渲染的页面图像和核对用文字发给视觉接口 |

API 地址一般填写到 `/v1`，具体以服务商给出的基础地址为准。翻译需要联网，调用费用由所选服务商收取。

## 导出示例

<img src="docs/images/layout-example.png" alt="Word 导出样张，包含四联图、中文图注、两列表格和公式" width="650">

上图来自 Word 排版回归样例。图内文字、图例和坐标轴通常随原图保留，独立图注进入翻译。简单公式可在 Word 中编辑，复杂公式可能以图片或 TeX 原文保留。扫描件、跨页表格和复杂公式建议对照原 PDF 检查。

右键菜单可以切换「只留译文」和「双语对照」，也可以同时勾选 PDF、Word、Markdown 和 HTML。已有完整成果快照的论文可以直接补格式或重新排版，无需再次调用翻译接口。

## 换电脑或升级

默认输出在 EXE 旁边的 `translated` 文件夹。升级前先退出旧程序，再把新 EXE 放进原目录。换电脑时可以把程序目录一起复制过去，自定义文档库另行备份。Windows 加密的密钥在新电脑上可能需要重新填写。

## 从源码运行

需要 Node.js 22.12 或更新版本。

```powershell
npm ci
npm run setup:runtime
npm start
```

`npm test` 运行离线回归，`npm run dist` 构建便携版。

[开发与维护](docs/development.md) · [测试指南](docs/testing.md) · [构建与发布](docs/release.md) · [变更记录](CHANGELOG.md) · [MIT 许可证](LICENSE)
