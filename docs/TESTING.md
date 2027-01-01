# Testing

Run pnpm typecheck, pnpm lint, pnpm test, pnpm build and the SDK build. Restore the xUnit project with --locked-mode and execute dotnet test. Run pnpm test:ui for Chromium editor integration with the real Core/VaultStore via a temporary loopback host. Playwright owns and terminates both services. Configure PLAYWRIGHT_BROWSERS_PATH only when using the prepared cloud cache.

Machine-readable outputs: artifacts/vitest.xml, artifacts/dotnet/core.trx, artifacts/playwright.json, artifacts/npm-audit.json, artifacts/nuget-audit.json and generated license inventory/SBOM. Artifacts are ignored by Git; the reviewed acceptance summary is committed. Failure traces/screenshots remain test outputs and never stand in for native screenshots.

VSTest needs a loopback socket. Chromium requires browser-process permissions and Linux shared libraries. Use the platform-approved execution context when the restricted sandbox denies these capabilities. Do not skip assertions to work around it.

The suites exercise interrupted saves, revision/hash conflicts, source fidelity, duplicate anchors, UTF-16/emoji offsets, Y.Doc continuity, block edits/moves/splits/merges/copies, plugin cleanup/permission errors and clear-path protections. Browser tests do not cover Android IMEs, actual native lifecycle, native material rendering, signing or package installation. These checks require separate native evidence. See the [one-time Foundation policy](acceptance/v0.1.0.md) for the exact exclusions and the required Android emulator run.

Use the [product checklist](PRODUCT-SPEC.md) to plan coverage. Compare the [Alpha.1 observations](acceptance/v0.1.0-alpha.1.md) with the [Foundation release scope](acceptance/v0.1.0.md). Keep failed probes with the builds they tested.

## Native tests

Use disposable app-managed vaults for clear, conflict and fault tests. Windows accepts `GITPAD_ACCEPTANCE_VAULT` before process startup. Single-instance routing requires closing the previous process before changing that path. Retain genuine screenshots, package hashes, OS/runtime versions and test scope.

The hosted Android workflow builds test fixtures without credentials and signs
the instrumentation APK in the protected environment after checking exact main.
The emulator job independently checks the same-run source, digest and certificate
for the test APK, even when the app comes from an immutable candidate run.
The emulator job receives no signing identity or password.

Android tests operate on the signed Release APK. `scripts/build-android-instrumentation.ps1` builds a separate test-only APK with the same protected signing identity. It does not enable product debugging. The runner locates the real HybridWebView, runs `tests/android/scenario.js`, injects native clipboard/key/touch events and captures unmodified screenshots. Never distribute the test APK as a product asset.

The following checks use a disposable emulator with the default two-plugin APK already installed. On an authorized Windows signing host, set `GITPAD_KEYSTORE_PATH` to the existing external keystore with its DPAPI companion. Use a fresh output directory. The `initial` and `restart` phases require a separate build with the generated plugin.

```powershell
./scripts/build-android-instrumentation.ps1 -KeystorePath $env:GITPAD_KEYSTORE_PATH -AndroidSdkDirectory $env:ANDROID_HOME -JavaSdkDirectory $env:JAVA_HOME -OutputDirectory artifacts/android-test
adb install -r artifacts/android-test/GitPadPlus-Acceptance-Tests.apk
adb shell am instrument -w -r -e phase smoke io.github.styayur.gitpadplus.acceptance/io.github.styayur.gitpadplus.acceptance.AcceptanceInstrumentation
adb shell am force-stop io.github.styayur.gitpadplus
adb shell am instrument -w -r -e phase smoke-restart io.github.styayur.gitpadplus.acceptance/io.github.styayur.gitpadplus.acceptance.AcceptanceInstrumentation
```

Read the report's `passed` field: adb can exit successfully when instrumentation assertions fail. Clipboard-pasted Chinese text verifies Unicode persistence, not Chinese IME composition. Test long-press selection, keyboard positioning, background/foreground, activity recreation and interrupted saves separately. Emulator acceptance does not establish physical-device or manufacturer-specific behavior.

[Generate an independent plugin](PLUGIN-SDK.md), run its own tests/build, and supply a reviewed registry using `GITPAD_PLUGIN_REGISTRY` plus the native builder's `PackagedRegistryPath`. Verify UI and persistence in the packaged app, then remove the module from the reviewed bundle to test uninstall retention. Default builds contain official plugins only. Packaged plugins are trusted code, not a sandbox.

The benchmark supports `--index-fixture --keep-fixture` to retain a disposable 1000-note source-pair fixture. Report setup separately from real create throughput. Core timings do not establish native UI responsiveness: test that fixture and the long document in the packaged applications.

Android helper phases include `features`, `recreate`, `resume`, `inspect`, `uninstall` and `clear`. The clear phase requires `-e disposable true` and an emulator; it checks preview/cancel, clicks the separate confirmation, waits for the reloaded empty workspace and checks the actual managed files plus an external sentinel. `uninstall` verifies that a removed generated module has no command/RPC authority while its storage digest remains unchanged. Performance seeding also requires the disposable-emulator flag and `-FixtureDirectory` when building the helper. `performance-warm` reuses existing generated data rather than reseeding it. Android PSS measurements describe the app process and exclude the separate WebView renderer.

For the default two-plugin candidate, use `smoke`, `smoke-restart`, `smoke-recreate`, `smoke-resume` and `features-default`; generated-plugin phases remain separate. Touch injection identifies a touchscreen finger explicitly. A helper can dismiss only the specifically identified Gboard stylus tutorial; it does not blindly send Back or bypass an authentication/permission dialog. Retain failed input probes and screenshots so environment/harness failures remain distinguishable from product defects.

On Windows the Release Core test project also compiles
`tests/windows/WindowsRecoveryTests.cs`. The Windows CI job runs the complete
project and uploads `core-windows.trx`. The cases use fresh temporary vaults
and real Windows read-only attributes and sharing modes for Markdown,
Sidecar and Head. They verify a rejected save stays dirty, a second note
remains usable, and releasing the file lets recovery finish once with
working search. They also cover protected backups from older builds and
check that a confirmed clear rechecks protection before moving any files.
The portable suite independently repairs a Head without modifying either
source timestamp. See [the transaction format](DATA-FORMAT.md).

`tools/GitPadPlus.FaultProbe` terminates real child writer processes at staged, Markdown-replaced and sidecar-replaced checkpoints, then opens a new VaultStore and verifies the complete recovered pair. This tests Core process termination; it is separate from native lifecycle acceptance.

Every passed release gate needs nonempty hashed evidence for the exact commit/version. The gate independently checks ZIP structure, self-contained runtime/source stamp, signed non-debug APK identity/stamp and asset hashes. Synthetic release-gate unit fixtures do not count as native acceptance.

## Foundation performance measurements

Use a new directory for each run on the same local disk. Keep the machine, power mode, runtime, seed and scenario constant across commits. Save the Git SHA and the build logs alongside the output. Use the pinned tools and frozen install above.

```sh
dotnet restore tools/GitPadPlus.Benchmarks --locked-mode
dotnet build tools/GitPadPlus.Benchmarks -c Release --no-restore
dotnet build apps/GitPadPlus.DevHost -c Release -p:RestoreLockedMode=true
pnpm run build
pnpm exec playwright install chromium --only-shell
dotnet run --no-build -c Release --project tools/GitPadPlus.Benchmarks -- --fixture artifacts/source-1k 1000
dotnet run --no-build -c Release --project tools/GitPadPlus.Benchmarks -- --verify-fixture artifacts/source-1k 1000
dotnet run --no-build -c Release --project tools/GitPadPlus.Benchmarks -- --foundation artifacts/core-1k 1000 21
node tools/measure-editor.mjs artifacts/browser-250k 250k 31
```

Fixture version foundation-1 uses seed 261226 for deterministic IDs, fixed dates and generated content. Use 0, 1, 100, 1000, 10000 or 100000 notes, 250k or 1m UTF-16 units, anchors (2,000 selections), mixed (nested blocks, tables, math, code and opaque directives), images (256 references to one small PNG), photos (16 distinct 2048 × 1536 grayscale PNGs), dual or disabled (eight tabs and two panes with official plugins on or off). The manifest covers the ordered Markdown and sidecar bytes. Verify pristine fixtures before editing. Ownership markers, modification times and disposable indexes are host specific. The generator writes pairs directly, so population time does not measure durable creation.

The Core run creates its own fixture, checks counts and readback, and measures initial indexing, a warm loop, up to five process-local reopens and a full rebuild. Raw samples include wall time in ms, process CPU deltas, approximate allocated bytes, working set and cumulative GC counts. Percentiles use nearest rank and include the first observation. A single rebuild is a sample, not a latency estimate. Durability timings include real writes. CI checks fixture and correctness invariants only. Compare timings on a quiet fixed host, retaining failed runs, raw data and outliers.

The Chromium runner serves the production bundle through Playwright, replacing only the WebView transport with a test adapter to a disposable Release Core host. It measures keydown to a task after the next animation frame following DOM input, verifies inserted text on disk, and records envelope bytes and round trips. Use a populated editable scenario. Keep browser measurements separate from compositor timing, IME and native acceptance. Use scripts/measure-startup.ps1 on Windows for actual process starts, keeping first and subsequent profile launches separate.

### Catalog, crash, and Windows input probes

Use a disposable completed numeric Foundation directory for the catalog run.
The probe opens the disposable index and can run normal recovery. It checks
every ID and date/ID sort boundary over 500-row pages, January totals, a
50-row first page for each of three CJK tokens and an eight-note working set.
Use a separate output for each repetition. The fault probe starts its own
child for each durable checkpoint, terminates it while suspended, then
reopens the vault and checks the pair, revision, FTS result and cleanup.
The injected disk and access errors in Core tests are simulations.

```sh
dotnet run --no-build -c Release --project tools/GitPadPlus.Benchmarks -- --catalog artifacts/pages-1k artifacts/core-1k 21
dotnet run --no-build -c Release --project tools/GitPadPlus.Benchmarks -- --faults artifacts/interruptions
node tools/build-profile.mjs artifacts/profiling
node tools/measure-editor.mjs artifacts/profile-dual dual 31 artifacts/profiling/profile
```

The profiler substitutes React's profiling build in a separate output only.
Compare commit counts, sums and distributions in commits.json for identical
actions. These commits include mounting and saving. The module report contains
bundler rendered lengths before final compression. Measure actual production
files separately. Never package the profiling output.

On Windows close the app normally first. Use the exact self-contained Release
folder for the binary. This launches a visible process with a new private
test vault and profile. The WebView2 debugging endpoint is on loopback for
this test only. Run on a trusted isolated machine.

```powershell
node tools/measure-windows.mjs artifacts/native-input 100 31 path/to/GitPadPlus.App.exe tools/GitPadPlus.Benchmarks/bin/Release/net11.0/GitPadPlus.Benchmarks.dll
```

Use 1, 100, 10000, dual, disabled, 250k, 1m, anchors, mixed, images,
photos or resize. The 100-note
scenario rotates eight tabs. Each switch measures Playwright click through
matching editable content. The input metric uses DOM keydown through the
task following the next animation frame after input. This proxy excludes
physical keyboard and display timing. The tool checks written text and a
normal window close. Samples include host and matching-profile WebView2 CPU
time, private bytes, working set, process transfer counters and available GPU
engine snapshots. Shared pages can be double counted, I/O includes cached
traffic and GPU samples may miss peaks. A null GPU field is missing evidence.
The close interval includes PowerShell invocation and polling overhead.

For 100 notes, `switchToEditableMs` covers every switch, including the
first visit to each tab. `switchFirstRotationMs` covers up to the first eight
switches. `switchRevisitMs` appears only when there are further switches.
A revisit still reads and verifies the files. It does not prove a cache hit.
Report all visits and both groups together. The first rotation can include
saving newly assigned block IDs as the previous editor closes.

The `dual` scenario accepts an optional duration of 20 to 86,400 whole seconds
after the generator path. Start with a short run in a separate output folder.
For an eight-hour run on the same Windows machine use a new folder each time.

```powershell
node tools/measure-windows.mjs artifacts/native-eight-hours dual 7 path/to/GitPadPlus.App.exe tools/GitPadPlus.Benchmarks/bin/Release/net11.0/GitPadPlus.Benchmarks.dll 28800
```

The timed portion starts after the initial input check. Each edit inserts λ
at the start of alternating panes, waits for both saved indicators, then checks
both Markdown bodies, revisions, block IDs and paths, Sidecar hashes and Head
records on disk. The probe waits four seconds between edits. Each
`native-write` in `samples.jsonl` records the elapsed time, heap and DOM
counters. Its `ack` field measures focus through both saved indicators,
including the autosave delay. Process snapshots are about three minutes apart.
The final `native-collected` sample follows an explicit GC outside the timed run.

Check the exit code, normal close, `summary.json` lifetime duration, alternating
event sequence, maximum gap and hourly memory trend. Keep partial streams
separate if a run stops. A large gap can include a paused host. A completion
file alone cannot establish continuous use or an absence of leaks. This run
does not exercise an OS suspend, phone lifecycle or physical keyboard.
`node --test tests/windows-lifecycle.test.mjs` checks the verifier with
synthetic files, including examples of corrupt or inconsistent saves.

Run the isolated SQLite microbenchmark with the same Release benchmark DLL
and --sqlite-policies followed by a new output path. It runs 51 single-row
updates per mode on separate synthetic 10,000-row databases. Each set uses
FULL synchronization, either a fresh unpooled writer or a reused prepared
command and either DELETE or WAL. An open coordinator connection remains for
every mode. totalMs ends at commit, excluding close and final checkpoint.
Each run checks the row count and database integrity. These results cannot
qualify a journal change in the application.

The Windows `photos` scenario checks the full decoded dimensions of every panel
in order, then returns to panel zero. Each visit records the count of DOM
images reporting full resolution and the time from the scroll request to the
first matching observation. Process samples at panels zero, seven, fifteen
and zero again are snapshots. Neither the number of decoded DOM elements nor
the size of the encoded assets is a measure of total GPU or decoder memory.
Verify before visiting the panels. Verification regenerates all 16 files
and compares each byte as well as checking the fixture manifest.

Use 10000 with measure-windows.mjs for a new monitored-vault import run.
It waits for the completed native index trace, counts 868 January notes
and checks a separate unopened synthetic document. pageRpc and monthRpc
measure request through reply. searchToFrameTask includes input handling,
debounce, result replacement and a following frame task. monthToFrameTask
uses the new month heading. durableSaveRpc requires the next revision and
a separate readback of the body and hash. The scenario needs a desktop
window with the calendar visible. Do not compare its import or first-profile
startup to a warm indexed run.

To run the dual-writer renderer soak, append a duration in seconds after
the explicit generator path. For example, use a new directory with
`node tools/measure-editor.mjs artifacts/soak dual 7 web-dist apps/GitPadPlus.DevHost/bin/Release/net11.0/GitPadPlus.DevHost.dll tools/GitPadPlus.Benchmarks/bin/Release/net11.0/GitPadPlus.Benchmarks.dll 86400`.
The probe keeps both writers mounted and checks counts in both Markdown
files after each insertion. It also verifies the complete body, revision,
block identity and Markdown and Sidecar hashes against Head for both panes.
It records browser heap and DOM counters. A
switch request is counted separately from an observed hidden tab. Even
an entire browser run with observed visibility changes cannot establish
native background, OS reclaim or physical input acceptance.

The Windows scenario `resize` uses a single-note fixture. After the input
and file checks it uses SetWindowPos on its own process for 1120, 660 and
920 device-independent pixels. It records GetDpiForWindow and the WebView
pixel ratio, requires both desktop and mobile layouts, and checks the visible
editor and saved text. It never changes the display scale. Coverage is limited
to the actual DPI of the monitor used. A multi-monitor change needs its own test.

For observed tab backgrounding install the pinned browser with
`pnpm exec playwright install --no-shell chromium` and append `tabs` after
the duration. This selects full Chromium's headless mode. The run fails if
the inactive writer is never hidden by an actual tab switch, or if returning
to it does not emit a visible transition. Samples include live and browser
DOM counters. A separate final reading after collection is recorded outside
the measured loop. Keep both the original and collected samples. This probe
does not qualify Android activity recreation or OS reclaim.

The hosted Windows migration dispatch checks the machine and user Evergreen
registrations before starting the archived Alpha.2 binary. Only a dispatched
GitHub-hosted Windows runner can run the provisioning script. If absent it
uses the [Microsoft WebView2 bootstrapper](https://learn.microsoft.com/en-us/microsoft-edge/webview2/concepts/distribution),
verifies its Authenticode publisher and signature, logs the installer SHA-256
and checks the runtime registration again. The ZIP and application have no
installer or network dependency for this check. A CDP connection failure
retains response categories and profile-scoped process counts without
including command lines or WebView profile contents.

### Hosted Windows WebView qualification

The dispatched Windows migration test runs on a disposable GitHub-hosted
machine. [Elevated WebView2 hosts](https://learn.microsoft.com/en-us/microsoft-edge/webview2/concepts/security)
can ignore user-level runtime settings. The hosted qualification step uses
[application-specific WebView2 settings](https://learn.microsoft.com/en-us/microsoft-edge/webview2/reference/win32/webview2-idl)
for GitPadPlus.App.exe only, with a loopback test port and one of three
disposable profile paths. Existing policies cause a failure. Each handshake
clears its temporary values even on error. The normal local harness still
passes process environment variables and never writes the registry.
A working CDP endpoint is only a precondition. Every application, migration,
integrity and close check must independently pass.
