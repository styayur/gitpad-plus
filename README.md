# GitPad+

Write Markdown journal entries by date, edit two notes side by side and link to a paragraph or selection.

[Download v0.1.0 — Foundation](https://github.com/styayur/gitpad-plus/releases/tag/v0.1.0) · [简体中文](README.zh-CN.md) · [Install and upgrade](RELEASE_NOTES.md)

**Windows x64 is the primary platform.** Extract the complete unsigned ZIP and run `GitPadPlus.App.exe` with Evergreen WebView2 installed. **Android is experimental** and tested on an x86_64 emulator only. Back up the entire vault before upgrading. See the [verified scope, limits and one-time waivers](docs/acceptance/v0.1.0.md).

![Calendar and two open journal entries](docs/design/calm-precision/ui-v11/windows-two-pane-baseline.png)

*Windows development build · 0.1.0-alpha.1*

## Explore a disposable vault

1. Select a day in the calendar and create two notes. Open them in separate panes.
2. Format a paragraph in Milkdown, peek at its Markdown source or apply an edit directly.
3. Link to a block or selection, then reopen the workspace and find the note with full-text search.

Git reports `NotConfigured`. Remote sync, history, graphs and canvas are on the [roadmap](docs/ROADMAP.md).

## Development

Pinned versions: .NET SDK 11.0.101, Node.js 24.19.0 LTS, Corepack 0.34.6, pnpm 12.16.1.

```bash
# From the repository root, with the pinned tools on PATH:
pnpm install --frozen-lockfile
pnpm typecheck
pnpm lint
pnpm test
pnpm build
dotnet restore tests/dotnet/GitPadPlus.Core.Tests.csproj --locked-mode
dotnet test tests/dotnet/GitPadPlus.Core.Tests.csproj --no-restore
pnpm --filter @gitpad-plus/sdk build
pnpm exec playwright install chromium --only-shell
pnpm test:ui
```

The browser suite starts an isolated temporary .NET host and Vite, edits real files, then stops both processes. No persistent server is needed for either native application.

To run `pnpm test:ui --headed` on a machine with a display, add the full browser with `pnpm exec playwright install --no-shell chromium`. It creates disposable test notes. Native prerequisites and candidate commands are in [BUILDING](docs/BUILDING.md). The [release notes](RELEASE_NOTES.md) cover installation, first use and limitations.

## Architecture and data

See the [architecture](docs/ARCHITECTURE.md), [Calm Precision design](.interface-design/system.md) and [changelog](CHANGELOG.md). The [performance tests](docs/TESTING.md) cover the development branch. For released builds, use the checks linked to each version.

`apps/GitPadPlus.App` is the native shell; `web` contains the embedded React/Milkdown UI. `src/GitPadPlus.Core` holds independently tested storage/domain/protocol code. `packages/sdk` is the public extension contract; `plugins` contains official consumers. The small `GitPadPlus.DevHost` adapts the same core to browser integration tests only.

Markdown in `Vault/Journal` and JSON in `Vault/.gitpad/anchors` are authoritative. SQLite is disposable. External Markdown modifications cause a recovery-required error instead of silently overwriting content; the Recovery interface compares current/staged/previous versions, archives every input, and applies explicitly chosen Markdown with stale-preview protection. Reconciled block links require repair rather than guessed relocation. Back up the whole vault before experimenting.

Plugins are reviewed/bundled code in Foundation. The permission adapter is not a sandbox for arbitrary JavaScript; no remote plugin execution or marketplace exists. See [PLUGIN-SDK](docs/PLUGIN-SDK.md) and [SECURITY](docs/SECURITY.md).

## License and contributing

GitPad+ source is **AGPL-3.0-only**; see the unmodified [LICENSE](LICENSE). Third-party components retain their own licenses and copyright statements. Your diary content does not become AGPL source merely because you create it with GitPad+. See [THIRD_PARTY_NOTICES](THIRD_PARTY_NOTICES.md), [CONTRIBUTING](CONTRIBUTING.md) and [security reporting](SECURITY.md).
