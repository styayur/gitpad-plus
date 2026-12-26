// SPDX-License-Identifier: AGPL-3.0-only
using Microsoft.Data.Sqlite;

namespace GitPadPlus.Core;

public sealed partial class VaultStore
{
    private event Action? BeforeClear;

    // Only the native shell starts a monitor after workspace restoration.
    // CLI callers, explicit rebuilds and recovery requests remain synchronous.
    public static VaultStore OpenMonitored(string managedRoot, string? trustedPlatformBase = null) =>
        new(managedRoot, null, trustedPlatformBase, monitor: true);

    private bool PrimeLargeWorkspace()
    {
        // Avoid a full directory traversal to decide whether to defer it.
        if (!Directory.EnumerateFiles(Safe("Journal"), "*.md").Skip(512).Any()) return false;
        using (var connection = Connect())
        using (var command = connection.CreateCommand())
        {
            command.CommandText = "SELECT id,issue FROM files WHERE issue IS NOT NULL";
            using var reader = command.ExecuteReader();
            while (reader.Read()) AddIssueOnce(Guid.Parse(reader.GetString(0)),reader.GetString(1));
        }
        var workspace = GetWorkspace();
        if (workspace.Tabs is not { Length: <= 100 }) throw new InvalidDataException("Invalid workspace.");
        var ids = workspace.Tabs.ToHashSet();
        if (workspace.ActiveId is Guid active) ids.Add(active);
        if (workspace.SecondaryId is Guid other) ids.Add(other);
        foreach (var id in ids) Identity.Require(id);
        if (ids.Count != 0) VerifyBatch([.. ids]);
        return true;
    }

    public RecoveryIssue[] CurrentIssues() { lock (gate) return RecoveryIssues.ToArray(); }

    // The managed directories and database are validated before enumeration.
    // Keep only UUIDs between batches. No note bodies survive a batch.
    private HashSet<Guid> ScanIds(CancellationToken stop)
    {
        var ids = new HashSet<Guid>();
        foreach (var file in new DirectoryInfo(Safe("Journal")).EnumerateFiles("*.md"))
        {
            stop.ThrowIfCancellationRequested();
            RejectEntryLink(file);
            if (Guid.TryParseExact(Path.GetFileNameWithoutExtension(file.Name), "D", out var id) && id.Version == 7 && (id.ToByteArray()[8] & 0xc0) == 0x80) ids.Add(id);
            else lock (gate) AddIssueOnce(null, "UnknownFilename");
        }
        lock (gate)
        {
            using var connection = Connect();
            using var command = connection.CreateCommand();
            command.CommandText = "SELECT id FROM files UNION SELECT id FROM notes";
            using var reader = command.ExecuteReader();
            while (reader.Read()) ids.Add(Guid.Parse(reader.GetString(0)));
        }
        return ids;
    }

    private bool VerifyBatch(Guid[] ids)
    {
        lock (gate)
        {
            if (ClearPending) throw new RecoveryRequiredException("Clear requires recovery.");
            using var connection = Connect();
            using var transaction = connection.BeginTransaction();
            bool changed = false;
            using var current = connection.CreateCommand();
            current.Transaction = transaction;
            current.CommandText = """
                SELECT EXISTS (SELECT 1 FROM notes n WHERE n.id=$id AND n.title=$title AND n.date=$date
                    AND n.tags=$tags AND EXISTS (SELECT 1 FROM files WHERE id=n.id AND issue IS NULL)
                    AND EXISTS (SELECT 1 FROM search WHERE rowid=n.rowid AND body=$body AND title=$title));
                """;
            foreach (string name in new[] { "$id", "$title", "$date", "$tags", "$body" })
                current.Parameters.Add(name, SqliteType.Text);
            foreach (var id in ids)
            {
                if (!File.Exists(Markdown(id)))
                {
                    using var find = connection.CreateCommand();
                    find.Transaction = transaction;
                    find.CommandText = "SELECT 1 FROM files WHERE id=$id UNION ALL SELECT 1 FROM notes WHERE id=$id";
                    find.Parameters.AddWithValue("$id", id.ToString());
                    if (find.ExecuteScalar() != null)
                    {
                        RemoveProjection(connection, transaction, id);
                        RecoveryIssues.RemoveAll(i => i.DocumentId == id && i.Code == "MetadataMismatch");
                        changed = true;
                    }
                    continue;
                }
                Note note;
                try { note = ReadPair(id).Note; }
                catch (Exception ex) when (ex is RecoveryRequiredException or FileNotFoundException)
                {
                    RecordIndexIssue(connection, transaction, id);
                    changed = true;
                    continue;
                }
                current.Parameters["$id"].Value = id.ToString();
                current.Parameters["$title"].Value = note.Header.Title;
                current.Parameters["$date"].Value = note.Header.Date;
                current.Parameters["$tags"].Value = Json(note.Header.Tags);
                current.Parameters["$body"].Value = note.Body;
                if ((long)current.ExecuteScalar()! == 1) continue;
                Project(connection, transaction, note.Header, note.Body, StampOf(id));
                RecoveryIssues.RemoveAll(i => i.DocumentId == id && i.Code == "MetadataMismatch");
                changed = true;
            }
            transaction.Commit();
            return changed;
        }
    }

    public sealed class IndexMonitor : IAsyncDisposable
    {
        private readonly object sync = new();
        private readonly HashSet<Guid> dirty = [];
        private readonly SemaphoreSlim wake = new(0, 1);
        private readonly CancellationTokenSource lifetime = new();
        private readonly List<FileSystemWatcher> watchers = [];
        private readonly VaultStore store;
        private readonly Action<string,int,int,bool> report;
        private readonly Task worker;
        private readonly int capacity;
        private bool rescan = true;
        private bool stopped;

        public IndexMonitor(VaultStore store, Action<string,int,int,bool> report, int capacity = 2048)
        {
            this.store = store;
            this.report = report;
            this.capacity = capacity > 0 ? capacity : throw new ArgumentOutOfRangeException(nameof(capacity));
            lock (store.gate) store.BeforeClear += DetachForClear;
            worker = Task.Run(Run);
        }

        public void Invalidate(Guid? id = null)
        {
            lock (sync)
            {
                if (stopped) return;
                if (!id.HasValue || (dirty.Count >= capacity && !dirty.Contains(id.Value)))
                {
                    rescan = true;
                    dirty.Clear();
                }
                else if (!rescan) dirty.Add(id.Value);
                if (wake.CurrentCount == 0) wake.Release();
            }
        }

        private void Enqueue(string? path)
        {
            var name = Path.GetFileNameWithoutExtension(path);
            if (Guid.TryParseExact(name, "D", out var id) && id.Version == 7 && (id.ToByteArray()[8] & 0xc0) == 0x80)
                Invalidate(id);
            else Invalidate();
        }

        private void Observe(string path, string pattern)
        {
            var watcher = new FileSystemWatcher(path, pattern);
            watchers.Add(watcher);
            watcher.Changed += (_,e) => Enqueue(e.Name);
            watcher.Created += (_,e) => Enqueue(e.Name);
            watcher.Deleted += (_,e) => Enqueue(e.Name);
            watcher.Renamed += (_,e) => { Enqueue(e.OldName); Enqueue(e.Name); };
            watcher.Error += (_,_) => Invalidate();
            watcher.EnableRaisingEvents = true;
        }

        // All directory handles, including those below .gitpad, must be closed
        // before the confirmed clear moves the managed directory on Windows.
        // Use the same gate as Clear so no watcher can reopen midway through.
        private void Disconnect()
        {
            foreach (var watcher in watchers) watcher.Dispose();
            watchers.Clear();
        }

        private void DetachForClear()
        {
            Disconnect();
            Invalidate();
        }

        private bool ConnectWatchers()
        {
            Disconnect();
            if (store.ClearPending) throw new RecoveryRequiredException("Pending clear.");
            try
            {
                Observe(store.Safe("Journal"), "*.md");
                Observe(store.Safe(".gitpad","anchors"), "*.json");
                var heads = store.Safe(".gitpad","heads");
                if (Directory.Exists(heads)) Observe(heads, "*.json");
                return true;
            }
            catch (Exception ex) when (ex is PlatformNotSupportedException or IOException or UnauthorizedAccessException)
            {
                return false;
            }
        }

        private async Task Run()
        {
            var token = lifetime.Token;
            bool watching = false;
            bool changed = false, checking = false;
            try
            {
                while (!token.IsCancellationRequested)
                {
                    try
                    {
                        bool full;
                        HashSet<Guid> ids;
                        lock (sync)
                        {
                            full = rescan;
                            rescan = false;
                            ids = new(dirty);
                            dirty.Clear();
                        }
                        if (full)
                        {
                            checking = true;
                            report("checking", 0, 0, false);
                            lock (store.gate) watching = ConnectWatchers();
                            ids.UnionWith(store.ScanIds(token));
                        }
                        int done = 0;
                        foreach (var chunk in ids.Chunk(8))
                        {
                            token.ThrowIfCancellationRequested();
                            Guid[] urgent = [];
                            if (full)
                            {
                                lock (sync)
                                {
                                    if (rescan) break;
                                    if (dirty.Count != 0)
                                    {
                                        urgent = dirty.Take(8).ToArray();
                                        dirty.ExceptWith(urgent);
                                    }
                                }
                            }
                            if (urgent.Length != 0)
                            {
                                changed |= store.VerifyBatch(urgent);
                                if (changed)
                                {
                                    report("checking",done,ids.Count,true);
                                    changed = false;
                                }
                            }
                            changed |= store.VerifyBatch(chunk);
                            done += chunk.Length;
                            if (full && done % 512 == 0)
                            {
                                bool publish = done <= 1024 || done % 4096 == 0;
                                report("checking", done, ids.Count, changed && publish);
                                if (publish) changed = false;
                            }
                            // A writer can acquire the gate between any two batches.
                            await Task.Delay(5,token).ConfigureAwait(false);
                        }
                        bool more;
                        lock (sync) more = rescan || dirty.Count > 0;
                        if (checking || changed)
                        {
                            report(more ? "checking" : watching ? "ready" : "polling", done, ids.Count, changed);
                            checking = more;
                        }
                        changed = false;
                        if (!await wake.WaitAsync(watching ? TimeSpan.FromMinutes(30) : TimeSpan.FromMinutes(2),token).ConfigureAwait(false))
                            Invalidate();
                        await Task.Delay(120,token).ConfigureAwait(false);
                    }
                    catch (Exception ex) when (ex is IOException or UnauthorizedAccessException or SqliteException or ArgumentException)
                    {
                        report("incomplete",0,0,changed);
                        await Task.Delay(TimeSpan.FromSeconds(10),token).ConfigureAwait(false);
                        Invalidate();
                    }
                }
            }
            catch (OperationCanceledException) when (token.IsCancellationRequested) { }
            finally
            {
                lock (store.gate)
                {
                    store.BeforeClear -= DetachForClear;
                    Disconnect();
                }
            }
        }

        public async ValueTask DisposeAsync()
        {
            lock (sync)
            {
                if (stopped) return;
                stopped = true;
            }
            lifetime.Cancel();
            await worker.ConfigureAwait(false);
            lifetime.Dispose();
            wake.Dispose();
        }
    }
}
