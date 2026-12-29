# v0.1.0 — Foundation

GitPad+ is a local Markdown journal. Choose a date, open two notes side by side, link a passage and reopen the workspace to search it. This release improves large-vault navigation, incremental editing, image loading and recovery from interrupted or blocked writes. Existing Markdown, UUIDv7 sidecars and plugin data retain their formats.

## Install or upgrade

**Back up the entire vault first**, including hidden metadata and attachments. Close the old application before switching versions. Avoid concurrent edits to live source pairs. The app keeps local, unencrypted data. Git remote sync and remote backups are unavailable.

- **Windows x64 · primary** — Extract all of [the ZIP](https://github.com/styayur/gitpad-plus/releases/download/v0.1.0/GitPadPlus-Windows-x64.zip) into a fresh writable folder and run `GitPadPlus.App.exe`. Requires Windows 10 build 19041 or newer and Evergreen WebView2. The .NET and Windows App SDK runtimes are bundled. The EXE is **unsigned**. Windows 11 x64 is the tested host. Keep your vault when removing old program files.
- **Android · experimental** — Install [the signed APK](https://github.com/styayur/gitpad-plus/releases/download/v0.1.0/GitPadPlus-Android-Release.apk) over the existing app without uninstalling or clearing storage. It uses `io.github.styayur.gitpadplus`, versionCode 5, API 26 minimum, target 37 and arm64-v8a / x86_64. Emulator coverage is limited to x86_64 API 36. The signing certificate SHA-256 is `4fe4a85c853243d9d7c1b0dc421b5786f1bb89a91f22f8c691fe6840824e9fd0`.

Check the download with `Get-FileHash -Algorithm SHA256 <file>` against [SHA256SUMS.txt](https://github.com/styayur/gitpad-plus/releases/download/v0.1.0/SHA256SUMS.txt). The attached `build-receipt.json` identifies the build and both packages. See [acceptance.json](https://github.com/styayur/gitpad-plus/releases/download/v0.1.0/acceptance.json) for exact package checks and [the validation scope](https://github.com/styayur/gitpad-plus/blob/v0.1.0/docs/acceptance/v0.1.0.md) for inherited results. Upgrade exercises use the public Alpha.2 baseline.

## Limits and safe use

If an external edit triggers Recovery, compare current, staged and previous copies before choosing one. Check links after reconciliation. Clear Local GitPad+ Data permanently removes managed notes, attachments, settings, plugin state and trash after confirmation. Bundled plugins are trusted and share the application context. Remote plugins, Git history, Graph, Canvas and end-to-end encryption are unavailable. Initial indexing and very large documents can be slow.

**WAIVED for v0.1.0 only** — ARM64 physical Android and hands-on Chinese IME validation, independent human experience review, the full Windows compatibility matrix, cross-DPI and post-reboot cold starts, and the original 8-hour and additional 24-hour Windows waits. Windows ran continuously for 5 h 11 min 55.7 s on the earlier validation build. Physical-device behavior, background restrictions and real IME composition remain unverified. These checks are on the v0.1.1 Assurance plan.

**中文提示**　Windows x64 为主要支持平台，解压整个 ZIP 后运行，需 WebView2，程序未签名。Android 为实验性支持，仅验证 x86_64 模拟器。升级前请备份完整笔记库，保留隐藏文件与附件。暂无远程同步。真机、中文输入法真人体验等一次性豁免见[验证范围](https://github.com/styayur/gitpad-plus/blob/v0.1.0/docs/acceptance/v0.1.0.md)。

[Source at v0.1.0](https://github.com/styayur/gitpad-plus/tree/v0.1.0) is AGPL-3.0-only. Your notes remain yours. Third-party licenses are bundled with the apps and listed in the notices and SPDX inventory. Windows includes the documented [source-built Win2D revision](https://github.com/styayur/gitpad-plus/tree/v0.1.0/third-party/win2d).
