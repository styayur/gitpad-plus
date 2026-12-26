# Architecture

The native MAUI shell uses platform CalendarView handlers and a local HybridWebView. Vite packages React/Milkdown assets with relative URLs. No runtime website is required. The exact MAUI transport source is vendored with its MIT notice. Windows uses single-instance activation forwarding, Mica Alt and an Acrylic calendar flyout. Android routes initial/new intents after the editor-ready handshake. Actual native qualification and package-specific limits are recorded in the acceptance report.

The portable Core groups domain identities, frontmatter, storage, index and protocol in one small independently testable assembly. SQLite is a projection; Markdown/Sidecar pairs are authoritative. The test-only ASP.NET host calls the same Bridge and VaultStore rather than replacing them with browser localStorage.

Web modules separate the Markdown AST/source mapper, editor state/identity, anchors, RPC transport, plugin host and React shell. The SDK has no imports from host internals. Official plugins consume it like other trusted modules. Only reviewed packaged modules may execute in this alpha; capability wrappers do not sandbox JavaScript sharing the same realm.

DocumentSession is a per-note single-writer queue. It snapshots edits, sends the previous acknowledged revision/hash, retains a newer buffer during delayed saves and reports errors without dropping content. The WebView admits at most two reads per group. Writes, plugin invocations, recovery and unknown calls are exclusive FIFO barriers. An interactive read can pass an image inside a group with at most three consecutive promotions. The vault gate still protects file operations. Only documents.search is replaceable while queued. Superseded requests receive an error with their own request ID. A timeout/cancellation cannot undo a committed native operation; reload before retrying uncertain writes.

Block tracking traverses nested block nodes and persists structural paths in the sidecar. Invertible identity steps participate in actual ProseMirror history so Undo/Redo restores identities without a content-keyed cache; ordinary copies allocate fresh UUIDv7 IDs. Each rendered editor session owns a distinct DOM instance. Two distinct notes can be edited in separate panes; the workspace stores the secondary note ID. Recovery explicitly archives all conflicting inputs and any open editor buffer before applying selected Markdown. Portable/browser and native evidence are recorded separately.

## Input, startup and persistence

Opening the vault still runs alongside WebView construction. The shell reads settings
and workspace together and requests the active source pair before loading the
sidebar. The first recovery snapshot reuses the constructor's scan. The explicit
recovery action still refreshes the projection. Native traces distinguish the
WebView, index, visible shell, restored workspace and first input-capable editor.
These events can arrive in different orders. Opt-in request tracing records only
queue time, execution time and byte counts. The startup collector allows shared
writes while polling and retains failed runs.

A single inline replacement reuses block ordinals and paths, patches changed
ancestors and adjusts trailing positions using the step map. Structural operations
retain the history step and full traversal. The reference mode of the identity
plugin exercises the same edit sequence without the inline shortcut. Live Yjs
positions are maintained only for linked text. The editor retains an immutable
ProseMirror snapshot until serialization is needed for reading, remounting or
saving. Source ranges and block identities are materialized together.

An edit starts a 600 ms idle timer and a three-second deadline for starting a
save. A slow writer, a blocked event loop or a failed write can extend the time
to durable acknowledgement. Explicit flush drains subsequent edits too. The
legacy documents.changed notification carries change kinds without note data.
The calendar plugin coalesces affected dates and still accepts full invalidation
from older hosts. Large result lists render the visible rows plus overscan.

## Local trash restoration

Protocol version 1 adds two shell RPC methods, documents.trash and
documents.restore. The former returns NoteSummary entries from retained
tombstones. The latter accepts an id and returns the original Note after
restoring the exact source pair. Plugin capability grants are unchanged.

Restore rejects an occupied active identity before recording its intent. A
restoring.json record binds the retained Markdown and sidecar hashes. Restart
recovery completes that intent before applying old deletion tombstones. After
both original files validate, the complete tombstone folder moves atomically
under .gitpad/restored, and the disposable index is rebuilt. The archive
preserves the previous deletion transaction. Restoring a different source over
an occupied identity raises a conflict and retains the source copies.

## Image resolution

The shell accepts exact content-addressed PNG, JPEG and GIF references only.
Each mounted editor coalesces duplicate reads. Its LRU retains at most 256
resolutions and 8 MiB of UTF-16 value storage. Native WebViews use a private
same-origin resource prefix. Two asynchronous readers verify the length, content
signature, SHA-256 and path before serving bytes. The handler never maps an
asset directory. Responses disallow persistent caching. A failed read returns
no image bytes. The protocol v1 compatibility path still accepts media.read,
with the same validation. Decoded WebView pixel buffers and active DOM nodes
are outside the resolution cache budget.
