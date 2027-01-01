# Local signed candidate to hosted verification

Use this procedure to upload a locally accepted candidate for independent verification on GitHub Actions. It creates no tag, draft or public release. The restricted signing environment retains the permanent Android signing identity. Keep the local DPAPI backup and signing material out of the upload.

## Flow

1. Start with a clean checkout of the current `main` commit after CI passes for that commit. Download the compiled `actions/upload-artifact` uploader using the repository, commit and path in [candidate-upload-tool.json](../../scripts/candidate-upload-tool.json). Keep the MIT license. Save the unmodified file as `upload.cjs` in a separate tool directory and verify its SHA-256 against the manifest. The helper checks the digest again before execution.
2. From the repository root in PowerShell, set `$uploader` to the full path of the verified `upload.cjs` and `$reports` to an existing directory outside the candidate. Run a transport check before building final packages.

   ```powershell
   node scripts/stage-local-candidate.mjs --probe "$uploader" (Join-Path $reports "transport-probe.json")
   ```

   It generates two disposable text files and uploads **candidate-transport-probe**. The downloaded bytes must match. It creates no application acceptance record and cannot satisfy `release.yml`, which requires **release-candidate**.
3. Prepare the immutable final candidate directory, its real `acceptance.json`, all 17 gates and `SHA256SUMS.txt`. Set `$candidate` to that directory and run the local checks and upload.

   ```powershell
   node scripts/stage-local-candidate.mjs "$candidate" "$uploader" (Join-Path $reports "candidate-upload.json")
   ```

   The [helper](../../scripts/stage-local-candidate.mjs) checks that the checkout still matches remote `main` and that CI passed for that commit. It runs the release gate before and after upload. Its report records the manifest hash and hosted run and artifact IDs. Keep it outside the frozen candidate directory.
4. After a successful upload, use the source commit and run ID from its report to dispatch the [verifier](../../.github/workflows/release.yml).

   ```powershell
   $upload = Get-Content -Raw -LiteralPath (Join-Path $reports "candidate-upload.json") | ConvertFrom-Json
   gh workflow run release.yml --repo styayur/gitpad-plus --ref main -f operation=verify -f "source_commit=$($upload.sourceCommit)" -f "candidate_run_id=$($upload.runId)"
   ```

   That workflow's own gate result, source SHA and downloaded artifact checks remain mandatory. A transport success is not a release-ready claim.

## Credential handling and boundaries

The receive workflow runs on a GitHub-hosted runner with read-only repository/Actions API permissions. Its small local JavaScript action uses only Node built-ins to encrypt its job-scoped artifact-service context to a freshly generated RSA public key. The local helper retains the private key in process memory, downloads only ciphertext and validates repository, source SHA, run ID, nonce, purpose and manifest hash before opening it. AES-256-GCM authenticates that context; RSA-OAEP-SHA256 wraps the random data key. The runtime credential is supplied to the pinned uploader through its child environment, never command arguments or repository files.

The official uploader prints `add-mask` commands containing temporary blob signatures when run outside Actions. Its entire output is therefore captured in memory, never streamed into local logs. Failure diagnostics remove registered mask values, tokens and signed URLs before displaying a bounded error. Success reports contain public run/artifact metadata only. The helper creates the `GITHUB_OUTPUT` command file before launching the action, matching the hosted runner contract; that file contains artifact outputs only. Cleanup verifies the resolved temporary target before removing it. The helper cancels its own unsuccessful receive run when possible.

No self-hosted runner is registered. No Android signing material is included in the candidate upload. The ephemeral RSA transport key is unrelated to the permanent Android signing identity. The receive workflow has a bounded lifetime and waits for a finalized artifact with the appropriate fixed name. Uploading or verifying a candidate grants no approval to create a tag, stage a draft or publish a release. Follow the [build and release instructions](../BUILDING.md) and the approval requirements for that version.

Primary implementation references: GitHub's [Node action metadata](https://docs.github.com/en/actions/reference/workflows-and-actions/metadata-syntax), [runner artifact-context environment](https://github.com/actions/runner/blob/main/src/Runner.Worker/Handlers/NodeScriptActionHandler.cs), and the [exact official uploader revision](https://github.com/actions/upload-artifact/tree/ea165f8d65b6e75b540449e92b4886f43607fa02). The pinned compiled uploader Git blob is `89238fa3eb49937ea82c5d82006ee1fc6c6abaae`; SHA-256 is `0165b8a75330f3228f2c7a234b4ff8a107b9139c2b519147f4c8e9fe99b262d8`.
