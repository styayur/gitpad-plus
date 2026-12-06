# GitPad+ v0.1.0-alpha.3 — Instant Workspace candidate

This iteration shortens the Windows launch path and rebuilds the Android shell as a fixed-viewport Zero-Scroll workspace. The Markdown + UUIDv7 sidecar vault format, plugin data and workspace restoration are unchanged from alpha.2; versionCode is 3. The existing alpha.1 and alpha.2 releases are preserved.

## Windows startup

Vault opening and the plugin RPC bridge now initialize off the UI thread while the WebView is created in parallel, and the SQLite index refresh is incremental: unchanged Markdown/sidecar pairs are no longer re-read on every launch, and externally deleted notes drop out. On the recorded Windows 11 x64 host, wall-clock medians from immediately before process creation to the first editor/app-ready mark were:

- Empty vault, process-cold with a warm WebView2 profile: 2.69 s → 1.93 s.
- 1,000-note vault, process-cold: 4.29 s → 2.37 s.
- 1,000-note vault, first start with a fresh WebView2 profile and no index: 19.50 s → 9.73 s.
- Empty vault, first start with a fresh profile: 9.51 s → 9.23 s, where WebView2 first initialization dominates.

These are single-host sequential samples, not post-reboot cold starts; the OS file cache and WebView2 services are not dropped. The 40%/50% targets were aspirations, not gates.

## Android Zero-Scroll workspace

The fixed viewport keeps bottom navigation (Calendar / Write / Search / More) on screen; the calendar shows a full month with day lists, and search, settings, plugins, trash and recovery remain reachable as categorized pages. Two documents switch in portrait, wide screens from 1100 px get two columns, and navigation, command-dock and action targets are at least 48 dp; the full-month calendar keeps compact day cells so the month fits a phone screen. Long documents still scroll normally. The adaptive/monochrome-capable calendar-document-time-node icon, now referenced from the launcher manifest in standard and round variants with legacy density fallbacks, and the matching splash replace the previous glyphs; the application ID and release signing identity are unchanged.

## Packages and acceptance

For Windows x64, extract the entire ZIP into a writable new directory and run `GitPadPlus.App.exe`. The ZIP contains .NET and Windows App SDK components. Windows 10 build 19041 or newer and working Evergreen WebView2 are required; actual runtime testing is on Windows 11. The executable is unsigned. Optional local `gitpadplus://` registration uses `scripts/register-windows-uri.ps1` with the exact extracted executable path; existing unrelated registrations are refused.

For Android, the signed Release APK targets API 36 with minimum API 26 and includes arm64-v8a and x86_64. For this candidate, Android runtime acceptance (emulator install, rotation/keyboard checks and alpha.2→alpha.3 overwrite-upgrade) is recorded as NOT_EXECUTED: no emulator or physical device is available on the build host. Build, signature and manifest badging were verified. Physical-device, battery-policy and Chinese IME composition checks remain unverified. The separately signed acceptance test APK is not a product asset.

For this alpha.3 release only, the release owner waived native Android runtime acceptance (emulator and physical device), human experience review on a real phone, the full Windows compatibility matrix, and post-reboot/cleared-cache startup measurements; each is recorded as NOT_EXECUTED in the acceptance evidence. The corresponding gates are not edited or permanently weakened, and these checks return with the next release.

Choose a date and create a note. Local save state appears in the status bar. Keep a backup of the entire vault, including sidecars and attachments; do not edit live source pairs concurrently. Check recovery before choosing how to reconcile an external change. Clear Local GitPad+ Data previews the app-managed contents and requires a separate permanent-deletion confirmation. It removes notes, attachments, index, workspace, settings, plugin state and local trash; it does not delete remote repositories or external vaults. Enabled plugins subsequently initialize fresh default state.

Packaged plugins are trusted code sharing the application realm, not a security sandbox. Arbitrary downloaded JavaScript plugins, remote GitHub/GitLab synchronization, Graph, Canvas, Bases and E2EE are not implemented. Recorded local startup observations are not universal responsiveness guarantees. Unknown HTML/body frontmatter is preserved read-only.

Original application source is AGPL-3.0-only. Your diary content does not inherit the application's source license. Third-party components retain their licenses; ship the complete offline notices and SPDX SBOM. Windows uses the x64-only downstream Win2D source rebuild documented in `third-party/win2d/README.md`, with independently retained MIT source, MSVC STL and runtime terms. This does not relicense Microsoft's original prebuilt package. Final candidate inventories, native acceptance and all release gates remain required. No stable-release or public-download verification is claimed.
