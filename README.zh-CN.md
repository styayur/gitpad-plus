# GitPad+

按日期写 Markdown 日记，并排编辑两篇笔记，链接到具体段落或选区。

[下载 v0.1.0 — Foundation 正式版](https://github.com/styayur/gitpad-plus/releases/tag/v0.1.0) · [English](README.md) · [安装与升级](RELEASE_NOTES.md)

**主要支持 Windows x64。** 需安装 Evergreen WebView2，将未签名的 ZIP 完整解压后运行 `GitPadPlus.App.exe`。**Android 为实验性支持**，仅在 x86_64 模拟器上验证。升级前请另行备份完整笔记库。参阅[验证范围、已知限制和一次性豁免](docs/acceptance/v0.1.0.md)。

![日历与同时打开的两篇日记](docs/design/calm-precision/ui-v11/windows-two-pane-baseline.png)

*Windows 开发版 · 0.1.0-alpha.1*

## 用临时笔记库体验

1. 在日历中选择一天，新建两篇笔记，在两个窗格中分别打开。
2. 用 Milkdown 编辑段落，短暂预览 Markdown 源码，或修改后应用。
3. 创建块或选区链接，重新打开工作区并试用全文搜索。

Git 显示 `NotConfigured`。远程同步、版本历史、图谱和画布仍在[规划中](docs/ROADMAP.md)。

## 数据与插件

参阅[架构](docs/ARCHITECTURE.md)、[Calm Precision 设计规范](.interface-design/system.md)和[变更记录](CHANGELOG.md)。[性能测试指南](docs/TESTING.md)面向开发分支，已发布版本的验证范围见对应的验收记录。

请保留 `Vault/Journal` 中的 Markdown 和 `Vault/.gitpad/anchors` 中的 JSON。SQLite 索引可以重建。外部修改会触发恢复提示，请比较当前、暂存与旧版本，确认选择后手动修复受影响的链接。

此版本仅使用随附插件。权限适配器无法隔离任意 JavaScript。参阅[插件接口](docs/PLUGIN-SDK.md)、[安全说明](docs/SECURITY.md)和[构建指南](docs/BUILDING.md)。

源码采用 [AGPL-3.0-only](LICENSE)，用户日记不会因此自动采用 AGPL。[第三方组件](THIRD_PARTY_NOTICES.md)保留各自许可。参阅[贡献指南](CONTRIBUTING.md)和[安全报告](SECURITY.md)。
