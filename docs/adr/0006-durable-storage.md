# ADR 6: durable-storage

Status: accepted for the development implementation.

Use durable staged Markdown/Sidecar files, revision/hash checks and startup recovery. SQLite remains reconstructible.

Exercise the [save checkpoints](../DATA-FORMAT.md) in automated tests. Before release, verify recovery on the target filesystem and compare search results before and after an index rebuild.
