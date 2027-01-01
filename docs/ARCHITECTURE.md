# Architecture

The native MAUI shell uses platform CalendarView handlers and a local HybridWebView. Vite packages React/Milkdown assets with relative URLs. No runtime website is required. The exact MAUI transport source is vendored with its MIT notice. Windows uses single-instance activation forwarding, Mica Alt and an Acrylic calendar flyout. Android routes initial/new intents after the editor-ready handshake. Actual native qualification and package-specific limits are recorded in the acceptance report.

Foundation distributes a self-contained Windows x64 host and an experimental Android APK. Both use the same Core and packaged editor. The native shell still needs WebView2 on Windows. The [release policy](acceptance/v0.1.0.md) binds each binary to its source commit and records platform coverage separately.

The portable Core groups domain identities, frontmatter, storage, index and protocol in one small independently testable assembly. SQLite is a projection; Markdown/Sidecar pairs are authoritative. The test-only ASP.NET host calls the same Bridge and VaultStore rather than replacing them with browser localStorage.

Web modules separate the Markdown AST/source mapper, editor state/identity, anchors, RPC transport, plugin host and React shell. The SDK has no imports from host internals. Official plugins consume it like other trusted modules. Only reviewed packaged modules may execute in Foundation. Capability wrappers do not sandbox JavaScript sharing the same realm.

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
under .gitpad/restored, and its index row is refreshed. The archive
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

A view-local IntersectionObserver releases queued reads as nodes leave the
viewport. Two slots cover URL resolution through the first decode attempt.
Repeated small references can share a decoded resource. For originals larger
than 65,536 pixels the editor keeps up to 24 MiB of estimated offscreen RGBA
pixels for 350 ms to avoid oscillation during scroll. It then detaches the
source, preserving the layout and a local preview up to 96 pixels on the long
edge. Previews have a separate 4 MiB budget for their encoded strings and
estimated pixels. Returning to the node reloads the full original through
the same checked channel. Closing the view clears observers, timers, previews
and pending bindings. Neither previews nor presentation URLs are serialized.
These limits apply per editor. Visible originals, animation frames, decoder
internals, compositor buffers and WebView processes require separate measurement.

## Derived index and long-running storage tests

The pair head, Markdown and sidecar remain authoritative. A save verifies the
pair before the no-op comparison, carries the original sidecar hash across
staging and checks the committed pair before replacing its head. A failure
after commit can leave the source ahead of SQLite. Reopen and verify the
revision before retrying an uncertain write.

FTS5 uses the note rowid. On open, a mapping mismatch from an earlier writer
triggers a transactional rebuild. Date, title and tags use an upsert that
preserves rowid. A metadata-only projection keeps the search entry. Delete
and restore update one identity. Directory stamps accelerate routine opens.
Explicit recovery checks validate the contents even with identical timestamps.
Reads still verify each pair and quarantine mismatches from search on refresh.

Protocol v1 keeps documents.list and calendar.query. Shell-only documents.page
accepts limit (1 to 500), optional inclusive from and through ISO dates, optional
literal search and an optional after object containing the last date and id.
The order is date descending then UUID ascending. Restart pagination after an
index change. calendar.month accepts a YYYY-MM month and returns nonempty
date and count pairs. Search keeps FTS5 phrase semantics including token
boundaries for CJK. Arbitrary substring matching is outside this API.

Run the Release benchmarks with `--storage-soak <new-directory> 86400` to
alternate edits between two documents, re-open the vault every 20 writes,
and verify both pairs and search. The output includes elapsed time, commit
samples, process memory, cumulative CPU and GC counts. Only completed.json
marks the end of the requested duration. The probe exercises Core and has
no device lifecycle coverage.

## Background verification and external edits

The native shell starts a watcher after workspace restoration. It coalesces
Journal, sidecar and head notifications by UUID. A rename invalidates both
names. The queue holds at most 2,048 UUIDs. Overflow, watcher errors, process
startup and return to foreground schedule a full source check. A periodic
check compensates for missed notifications. Platforms without a watcher
report polling explicitly. Search and calendar may still reflect the last
completed projection during a check. The UI indicates incomplete verification.

The monitor keeps a set of IDs and checks at most eight pairs under the vault
gate at a time. It compares the validated header and text to SQLite, including
when length and mtime match. A deleted Markdown file removes its projection.
Invalid pairs remain on disk for explicit recovery. Independent source writes
are never imported over an open editor. A subsequent save still checks revision,
content and the recorded pair head.

The native shell uses OpenMonitored. When the Journal has more than 512
Markdown files, it verifies the saved workspace first (at most 100 tabs and
their pane IDs). Other results can be missing or stale until the background
check completes. The UI displays this condition from the first render. The
index.open trace denotes access to the initial projection. index.ready follows
a completed background check. Neither event replaces editor.ready, which
requires a working input surface. Each new process checks again, including
after an interrupted import. An incompatible FTS mapping still forces an
immediate rebuild. Explicit refresh, recovery and command-line store opens
keep their synchronous semantics.

Confirmed clear releases all directory watches under the vault lock before
moving the managed tree. Monitoring can reconnect only after that lock is
released. This also permits renaming directories on Windows.

## Repeated reads and workspace entry

A vault retains at most eight recent parsed documents. The combined limit is
4,194,304 UTF-16 units of original Markdown and sidecar text. Parsed objects
and managed heap overhead are additional. Every open revalidates the paths,
reads both sources, hashes them and checks the current head before reusing a
parse. Returned arrays are isolated from cached values. Index scans bypass
the cache. Save, delete and confirmed clear evict retained data. This cache
does not hold editor views, dirty buffers, image decoders or live Yjs state.

The workspace can parse a local note link before loading the editor. The
selection tracker and Yjs stay in the lazy editor dependency graph.
