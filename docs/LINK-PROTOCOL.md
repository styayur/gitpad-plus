# Links and anchors

A link names a note and at most one target. Replace each placeholder with its own UUIDv7.

```text
gitpadplus://note/<note-id>
gitpadplus://note/<note-id>?block=<block-id>
gitpadplus://note/<note-id>?selection=<selection-id>
```

The [C#](../src/GitPadPlus.Core/Models.cs) and [TypeScript](../web/anchors/links.ts) parsers reject unknown or repeated parameters, fragments, other schemes or hosts, user information and malformed IDs.

## Resolving a selection

Open the document and resolve its block or explicit alias. An external file hash mismatch stops loading. The editor selects and scrolls to a target only after resolution succeeds.

Within a continuous Yjs session, [LiveAnchors](../web/anchors/index.ts) accepts a tracked range only when both relative positions resolve in the same block and the text matches the exact quote. A fresh `Y.Doc` cannot reuse those positions.

After a restart or a failed live match, the editor uses the [persisted selectors](DATA-FORMAT.md). The exact quote and surrounding text must identify a unique candidate. An old offset alone cannot disambiguate a duplicate. If the target is missing or ambiguous, review the text and repair the link explicitly.

Text Fragments export a percent-encoded quote and context for browsers. They carry no persistent object ID.

## Opening a link from another app

Android routes note intents to the app at launch and when an existing activity receives a new intent. On Windows, registration is optional. The [registration script](../scripts/register-windows-uri.ps1) takes `-ExecutablePath` pointing to the extracted `GitPadPlus.App.exe` and writes a persistent handler for the current user. To move the handler, supply `-PreviousExecutablePath` as well. The existing command must match that previous executable.

[Windows qualification](../tests/windows/qualify-package.mjs) passes a URI directly to the executable. [Android instrumentation](../tests/android/AcceptanceInstrumentation.java) targets the package. Check the system handler separately on the intended device before relying on links from another application.
