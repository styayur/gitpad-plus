# Supported dependency lane and refresh procedure

[Foundation v0.1.0](acceptance/v0.1.0.md) uses .NET 11 and MAUI 11.
[global.json](../global.json) is the authority for
the exact SDK and `eng/toolchain.json` pins the native workload set;
`Directory.Packages.props` is the authority for direct NuGet versions across
the app, Core, tests and native probes. Do not put versions back into project
files or enable unrestricted transitive overrides. The reviewed source-built
Win2D remains an exact local-feed dependency, with its independent provenance
and runtime-license checks.

On Windows, with the pinned SDK on PATH:

```powershell
./scripts/refresh-dotnet.ps1 -Scope all -Refresh -InstallWorkloads
```

This explicitly regenerates then verifies all six portable graphs, the Windows
app and managed Win2D probe, and the universal arm64/x64 Android graph. Review
all lockfile diffs together with SDK/workload/central package changes. The
single-ABI development-probe lock is intentionally separate and ignored.
Normal builds and both candidate builders retain locked restore; only the
explicit refresh path opts out while regenerating. Linux can verify the
portable or Android scope, but cannot qualify Windows.

The existing `android.yml` manual workflow has a `refresh_locks` mode that runs
this entire procedure on Windows and uploads `refreshed-dotnet-locks`. Download
and commit the reviewed files to the originating branch, then rerun normal CI.
It does not push code, merge a PR or publish packages on the caller's behalf.
The normal mode builds and runs actual signed Release Android instrumentation
on a disposable API36 x64 emulator, using the existing release certificate.
Those artifacts still require the independent complete release gate.

Dependabot updates the central NuGet manifest at the root, groups compatible
updates, excludes automatic major upgrades, and keeps the existing twice-monthly
maintenance window and maximum of three ordinary PRs per ecosystem. Do not
merge a higher major simply to close an update PR. Refresh native locks after
central updates; test the native targets and source-built Win2D drawing probe.

Check the [.NET](https://dotnet.microsoft.com/en-us/platform/support/policy/dotnet-core),
[MAUI](https://dotnet.microsoft.com/en-us/platform/support/policy/maui) and
[Windows App SDK](https://learn.microsoft.com/en-us/windows/apps/windows-app-sdk/release-channels)
support windows separately. Review servicing patches each cycle and rerun
native, recovery, license and package checks before adopting them. See
[issue #22](https://github.com/styayur/gitpad-plus/issues/22) for migration history.

[The workload set](../eng/toolchain.json) pins 11.0.100.1 with Android 37.2.31.
[Central packages](../Directory.Packages.props) select MAUI 11.0.10 and
Windows App SDK 2.7.0 for both the Windows app and the Win2D probe.
Android uses CoreCLR and retains the API 26 installation floor, app ID and
release certificate. The upgrade test starts at Alpha.2 (version code 2).
For the target use `GitPadAndroidVersionCode` in
[Directory.Build.props](../Directory.Build.props) (5 for Foundation).

Dispatch [android.yml](../.github/workflows/android.yml) with
`verify_dependencies=true` for preflight alone. To check a public APK,
use `verify_public_apk=true` and set `candidate_run_id` to its build run.
See [Building](BUILDING.md) for the source and signing requirements.

The existing Android native regression workflow also accepts the Windows
qualification input `qualify_windows=true`. It runs the native preflight, then
builds and tests the Windows ZIP on a disposable runner. The workflow retains
only test reports and package hashes for this Windows trial.

For local Windows back-compat, extract the published Alpha.2 ZIP and the migration
qualification ZIP into separate directories. Verify both ZIP hashes, then run
the native harness from the repository root. Set `$env:GITPAD_CANDIDATE_EXE`
and `$env:GITPAD_ALPHA2_EXE` to the extracted executables, and
`$env:GITPAD_SOURCE_SHA` to the candidate’s 40-character source commit.
Close GitPad+ first. The evidence directory must be new and outside the
extraction directory.

```powershell
node tests/windows/qualify-package.mjs $env:GITPAD_CANDIDATE_EXE artifacts/windows-migration $env:GITPAD_SOURCE_SHA $env:GITPAD_ALPHA2_EXE
```

The harness seeds a disposable vault with the Alpha.2 application, saves both
editor panes and plugin state, then opens a copy with the migration executable.
It compares the Markdown and sidecar bytes and exercises search before and
after moving the copy's SQLite index aside. Keep the original vault and the
reports for inspection.
