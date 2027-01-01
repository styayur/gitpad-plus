# Building

Use .NET SDK **11.0.101**, Node **24.19.0**, Corepack **0.34.6**, pnpm **12.16.1** and committed lockfiles. MAUI Controls is pinned to **11.0.10**. Linux supports portable Core/frontend tests; WinUI requires Windows. Native builds and runtime acceptance are separate checks.

Windows requires the `maui-windows` workload and Windows SDK 10.0.26100. Use the app-only framework selector to avoid restoring Android. The project enables .NET self-contained deployment, `WindowsAppSDKSelfContained=true` and `WindowsPackageType=None` for Windows.

Windows x64 restores the reviewed [Win2D source rebuild](../third-party/win2d/README.md) from the repository-local feed. `NuGet.Config` maps that exact package ID; the app pins `1.4.1-gitpadplus.1` (upstream source **1.4.0**) and verifies both package provenance and actual restored files during every Windows build. The original prebuilt 1.4.0 remains blocked. This downstream artifact supports only `win-x64`; it does not claim x86 or ARM64 support. Building GitPad+ does not require rebuilding Win2D or installing .NET 6. The separate reproducible source-build instructions explain the isolated upstream toolchain.

`dotnet restore tests/windows/Win2D.ManagedProbe --locked-mode` followed by `dotnet run --project tests/windows/Win2D.ManagedProbe -c Release --no-restore -- third-party/win2d/win2d-source-binding.json win2d-probe.json` exercises the actual source-built projection and native DLL with a WARP render target and pixel readback. Its renderer/App SDK and WebView SDK match the application's runtime dependencies. This component probe is distinct from final packaged MAUI acceptance.

```powershell
pnpm install --frozen-lockfile
pnpm build
./scripts/refresh-dotnet.ps1 -Scope windows -InstallWorkloads
$commit=(git rev-parse HEAD).Trim()
dotnet publish apps/GitPadPlus.App/GitPadPlus.App.csproj -c Release -f net11.0-windows10.0.19041.0 -p:GitPadTargetFramework=net11.0-windows10.0.19041.0 -r win-x64 -p:RestoreLockedMode=true -p:GitPadSourceCommit=$commit -o artifacts/windows-publish
```

For candidate packaging, run `./scripts/build-windows-release.ps1 -OutputDirectory artifacts/windows-candidate` after generating the portable/native inventories and offline notices. It requires clean committed source and creates the ZIP before runtime-generated WebView2 profiles exist. Package the **whole** publish directory, including native/runtime libraries and third-party notices. Extract the ZIP into a new directory and test that executable. The package still requires Windows x64 10.0.19041 or newer and working Evergreen WebView2. Testing Windows 11 does not qualify every supported OS version. State the publisher signature status explicitly; a self-issued certificate is not a trusted Authenticode publisher certificate.

Android requires `maui-android` (workload set `11.0.100.1`), JDK 21, SDK platform 37.0 and build-tools 37.0.0. Set `JAVA_HOME`, `ANDROID_HOME` and `ANDROID_SDK_ROOT`. Emulator acceptance also needs platform-tools, the emulator and one compatible x86_64 system image. Native regression uses Android 16/API 36 Google APIs. A signed regression output still requires exact-package qualification before publication.

For an authorized local build, set `GITPAD_KEYSTORE_PATH` to the path of the existing keystore outside the repository. Use a new output directory for each build.

```powershell
./scripts/build-android-release.ps1 -KeystorePath $env:GITPAD_KEYSTORE_PATH -AndroidSdkDirectory $env:ANDROID_HOME -JavaSdkDirectory $env:JAVA_HOME -OutputDirectory artifacts/android-candidate
```

The builder requires clean committed source, builds the editor, produces one arm64-v8a/x86_64 APK, stamps the source commit and verifies manifest/version/signature. It reads the keystore's `.password.dpapi` companion, or the explicitly selected signing environment variable, into temporary environment variables. The hosted workflow uses the existing protected identity. Never supply literal passwords as arguments. DPAPI recovery depends on the original Windows account; keep an independent protected offline copy of the key and credentials. `new-android-release-key.ps1` requires explicit authorization and must never regenerate an existing identity.

`-QuickProbe -AllowDirtyDevelopmentBuild` produces a development-stamped probe that cannot pass the release gate. Install and test the exact candidate APK; retain `apksigner verify --verbose --print-certs`, `aapt2 dump badging`, ABI, source stamp and SHA-256 evidence. Repeat acceptance after candidate changes.

Native locked restores use `apps/GitPadPlus.App/packages.windows.lock.json` for the Windows selector and `packages.android.lock.json` for the universal Android selector. Single-ABI development probes use an ignored separate lockfile. Runtime and self-contained properties are removed from the Core project reference so native restores do not rewrite its portable lockfile. Both candidate builders enable locked restore.

The [candidate transport procedure](acceptance/candidate-transport.md) tests the hosted upload path before final native builds, then sends only the locally gated immutable candidate to Actions. Run the existing `release.yml` verifier against that successful upload run. Uploading evidence does not authorize tag creation, a draft Release or publication.

`release.yml` builds exact-main immutable packages or independently verifies a supplied accepted candidate; it does not publish. `./scripts/publish-local-release.ps1 -CandidateDirectory $env:GITPAD_CANDIDATE_DIR` checks clean HEAD, exact GitHub main, successful corresponding CI, the fail-closed gate and checksums without creating a tag. Set `GITPAD_CANDIDATE_DIR` to the accepted candidate directory. A candidate contains the ZIP/APK, SBOM, notices, release notes, acceptance metadata, hashed evidence and SHA256SUMS.

After acceptance and authorization, `-StageDraft -ApproveTag` creates an annotated tag and a draft. Download and hash the uploaded assets. `-Publish -ApprovePublication` rechecks the owned draft and the public assets. Existing unrelated tags and releases are refused.

Only [v0.1.0 Foundation](acceptance/v0.1.0.md) can use the stable path in this publisher. It requires successful main CI and CodeQL for the selected commit, the pinned Android certificate, exact waivers and the build receipt. It sets Latest and verifies that designation. Previews remain prereleases. A later stable version needs its own review and policy.

After publication download the public assets, compare all hashes and run the Windows package qualification on a new extraction. Dispatch `android.yml` on the same main commit with `candidate_run_id` set to the package build and `verify_public_apk=true`. This compares the public APK byte for byte with the build and uses the downloaded APK for signature, install, upgrade and lifecycle checks.

Before package construction, run `./scripts/refresh-dotnet.ps1 -Scope all -InstallWorkloads` then `./scripts/verify-native-dependencies.ps1`. The latter uses each actual restore's original framework alias for NuGet queries, rejects query errors and findings, inventories both native graphs and runtime packs, and bundles reviewed license texts. Hosted branch preflight uses the existing `android.yml` with `verify_dependencies=true`; it creates no signed application, candidate, tag or release. Lock regeneration still requires the separate explicit `refresh_locks=true` input.

SDK, workload and all platform lock refresh: see [dependency maintenance](DEPENDENCY-MAINTENANCE.md).
