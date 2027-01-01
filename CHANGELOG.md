# Changelog

## 0.1.0 — Foundation

- Ship Windows x64 as the primary desktop package and a signed experimental Android APK (versionCode 5, target SDK 37). Keep the application ID, vault formats and signing identity.
- Page large catalogs and search results, load calendar counts separately and defer offscreen image reads. Reduce repeated document and bridge work while editing.
- Preserve both writers across pane changes, restore date navigation after opening links and recover blocked Windows writes. Rebuild search after index repair.
- Use locked .NET 11 native graphs, bundled third-party texts and a build receipt for both distribution packages.
- Document [validation limits and one-time waivers](docs/acceptance/v0.1.0.md), including unverified hardware and the remaining long-document latency gap. Git remote sync remains unavailable.

## 0.1.0-alpha.3 — Instant Workspace

- Moved vault opening and the RPC bridge off the UI thread and created the WebView in parallel, so the first editable frame no longer waits for the full index refresh. On the recorded Windows host, median wall time for a fresh process with a warm profile fell from 2.69 s to 1.93 s for an empty vault and from 4.48 s to 2.56 s for 1,000 notes (seven runs per build for each scenario). With a fresh profile and an unindexed 1,000-note vault, the single run per build took 19.73 s and 10.06 s respectively. This last comparison is directional only. See the [startup measurements](docs/acceptance/v0.1.0-alpha.3.md) for timing boundaries and in-process results.
- Replaced the unconditional SQLite rebuild with an incremental `files` stamp table. Unchanged Markdown/Sidecar pairs are not re-read; externally deleted notes drop out; persisted metadata issues survive restart; length-preserving edits and edits with backdated timestamps are still detected because file contents stay hash-validated on load. An alpha.2 index (no stamp table) is rebuilt once on first open.
- Added the Android Zero-Scroll workspace: fixed bottom navigation (Calendar/Write/Search/More), full-month calendar, per-day list, categorized fixed command dock with 48 dp navigation/dock/action targets (compact calendar cells keep the month on one screen), portrait A/B document switch and dual-column editing from 1100 px on wide screens. All alpha.2 functions remain reachable.
- Redesigned the Android icon foreground and splash glyph (calendar, time node and plus), adaptive with monochrome-capable foreground, and wired the generated adaptive/round icons into the application manifest so the launcher uses them; the application ID and signing identity are unchanged.
- Added opt-in startup tracing (`GITPAD_STARTUP_TRACE`) and `scripts/measure-startup.ps1`; measurements are honest wall-clock samples, not post-reboot cold starts.
- Fixed Windows byte-exact fixture checkouts (`.gitattributes` marks `tests/markdown-fixtures/**` byte-bound) and scoped a Trash test selector to the Settings dialog.
- Raised the transitive development-tooling `minimatch` override to 11.0.10 for GHSA-3924-r96c-gp9w; no shipped runtime dependency changed.

## 0.1.0-alpha.2 — Early Alpha

- Added compact mobile writing, recoverable Trash/Undo and crash-consistent source-pair restoration.
- Added version-preserving external Markdown/Sidecar reconciliation, sidecar change detection and restartable confirmed clear.
- Added durable plugin settings/object identities, persisted disable preferences and two editable document panes.

## 0.1.0-alpha.1 — Early Alpha

- Implemented portable Markdown/Sidecar transactions, SQLite indexing, optimistic revision checks and managed-vault protections.
- Added the React/Milkdown editor, source peek, block/selection infrastructure and two SDK plugins.
- Added the MAUI Windows/Android shell source, portable and browser tests, CI and a release workflow that rejects missing native acceptance evidence.
- Added nested block identities, history identity restoration and live Yjs anchor rebasing with conservative persistent fallback and explicit selection repair.
- Pinned fixes for KaTeX GHSA-238p-pmpm-9mq7 and minimatch GHSA-g3hv-75wg-m249; no audit suppression.

Release acceptance records live in `docs/acceptance/`. Individual releases are documented on the Releases page; this file summarizes source changes.
