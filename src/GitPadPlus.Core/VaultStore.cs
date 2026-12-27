// SPDX-License-Identifier: AGPL-3.0-only
using System.Text;
using System.Text.Json;
using Microsoft.Data.Sqlite;

namespace GitPadPlus.Core;

/// <summary>Markdown/sidecars are authoritative; SQLite is a disposable projection.</summary>
public sealed partial class VaultStore
{
    private readonly object gate = new();
    private readonly string root;
    private readonly Action<string>? checkpoint;
    private readonly string marker;
    private readonly string? trustedPlatformBase;
    public List<RecoveryIssue> RecoveryIssues { get; } = [];
    public string Root => root;
    private string Meta => Safe(".gitpad");
    private string Db => Safe(".gitpad", "index.sqlite");
    private static readonly UTF8Encoding Utf8 = new(false, true);

    public VaultStore(string managedRoot, Action<string>? checkpoint = null, string? trustedPlatformBase = null)
        : this(managedRoot, checkpoint, trustedPlatformBase, monitor: false) { }

    private VaultStore(string managedRoot, Action<string>? checkpoint, string? trustedPlatformBase, bool monitor)
    {
        root = Path.GetFullPath(managedRoot);
        if (Path.GetPathRoot(root) == root) throw new ArgumentException("A dedicated application directory is required.");
        this.checkpoint = checkpoint;
        this.trustedPlatformBase=trustedPlatformBase is null?null:Path.GetFullPath(trustedPlatformBase);
        if(this.trustedPlatformBase is not null&&!root.StartsWith(this.trustedPlatformBase+Path.DirectorySeparatorChar,StringComparison.Ordinal))throw new ArgumentException("Vault must be below the OS-provided private application base.");
        RejectLinks(root);
        marker = Path.Combine(root, ".gitpad-owned");
        if (Directory.Exists(root) && !File.Exists(marker) && Directory.EnumerateFileSystemEntries(root).Any())
            throw new UnauthorizedAccessException("Refusing to adopt a nonempty, unmanaged directory.");
        Directory.CreateDirectory(root);
        if (!File.Exists(marker)) DurableWrite(marker, Guid.NewGuid().ToString("N"));
        RecoverClear();
        foreach (var path in new[] { "Journal", "Assets", ".gitpad/anchors", ".gitpad/transactions", ".gitpad/trash" }) Directory.CreateDirectory(Safe(path));
        Recover();
        InitializeIndex(monitor);
    }

    public string Safe(params string[] pieces)
    {
        var path = Path.GetFullPath(Path.Combine(new[] { root }.Concat(pieces).ToArray()));
        if (!path.StartsWith(root + Path.DirectorySeparatorChar, StringComparison.Ordinal) && path != root)
            throw new UnauthorizedAccessException("Path escapes the application vault.");
        RejectLinks(path);
        return path;
    }
    private void RejectLinks(string path)
    {
        for (var current = path; !string.IsNullOrEmpty(current); current = Path.GetDirectoryName(current))
        {
            // Only the native Android shell supplies its OS-owned private base.
            // Android app mount namespaces can expose system aliases above it.
            if(current==trustedPlatformBase)return;
            if (File.Exists(current) || Directory.Exists(current))
            {
                var attributes = File.GetAttributes(current);
                if ((attributes & FileAttributes.ReparsePoint) != 0) throw new UnauthorizedAccessException("Symbolic links and reparse points are not allowed.");
            }
            else if (new FileInfo(current).LinkTarget is not null) throw new UnauthorizedAccessException("Dangling link rejected.");
        }
    }
    private string Markdown(Guid id) => Safe("Journal", Identity.Require(id) + ".md");
    private string AnchorPath(Guid id) => Safe(".gitpad", "anchors", Identity.Require(id) + ".json");
    private static void DurableWrite(string path, string value)
    {
        using var stream = new FileStream(path, FileMode.Create, FileAccess.Write, FileShare.None);
        stream.Write(Utf8.GetBytes(value));
        stream.Flush(flushToDisk: true);
    }
    private static T Read<T>(string path) => JsonSerializer.Deserialize<T>(File.ReadAllText(path, Utf8), DataJson.Default.Options) ?? throw new InvalidDataException("Invalid JSON.");
    private static string Json<T>(T value) => JsonSerializer.Serialize(value, DataJson.Default.Options);

    public Note Create(string date, string title)
    {
        lock (gate)
        {
            if (!DateOnly.TryParseExact(date, "yyyy-MM-dd", out _)) throw new ArgumentException("Date must be YYYY-MM-DD.");
            var now = DateTimeOffset.UtcNow;
            var id = Guid.CreateVersion7();
            var header = new DocumentHeader(1, id, date, title, [], now, now);
            var text = Frontmatter.Encode(header, "");
            var sidecar = new Sidecar(1, id, 1, Identity.Hash(text), [], []);
            Commit(id, "", text, sidecar);
            Project(header, "");
            return new(header, "", sidecar);
        }
    }
    public Note Load(Guid id, bool verifyHead = true) => ReadPair(id, verifyHead, remember: verifyHead).Note;

    private (Note Note, string Yaml, string SidecarHash) ReadPair(Guid id, bool verifyHead = true, bool remember = false)
    {
        lock (gate)
        {
            try
            {
            var raw = File.ReadAllText(Markdown(id), Utf8);
            var sidecarText = File.ReadAllText(AnchorPath(id), Utf8);
            var markdownHash = Identity.Hash(raw);
            var sidecarHash = Identity.Hash(sidecarText);
            var headPath=Safe(".gitpad","heads",id+".json");
            if(verifyHead && File.Exists(headPath))
            {
                var head=Read<PairHead>(headPath);
                if(head.MarkdownHash!=markdownHash||head.SidecarHash!=sidecarHash)
                    throw new RecoveryRequiredException("Externally modified pair; explicit reconciliation required.");
            }
            if (remember && Recall(id, markdownHash, sidecarHash) is { } hit)
                return (CopyNote(hit.Note), hit.Yaml, sidecarHash);
            var parsed = Frontmatter.Decode(raw);
            var sidecar = JsonSerializer.Deserialize(sidecarText, DataJson.Default.Sidecar) ?? throw new InvalidDataException("Invalid JSON.");
            if (parsed.Header.Id != id || sidecar.DocumentId != id || sidecar.SchemaVersion != 1 || sidecar.Blocks is null || sidecar.Selections is null || sidecar.ContentHash != markdownHash)
                throw new RecoveryRequiredException("Markdown/sidecar mismatch; retained unchanged for recovery. External edits require explicit reconciliation.");
            ValidateAnchors(new(id,parsed.Body,parsed.Header.Title,parsed.Header.Tags,sidecar.Revision,sidecar.ContentHash,sidecar.Blocks,sidecar.Selections));
            var note = new Note(parsed.Header, parsed.Body, sidecar);
            if (remember) Remember(note, parsed.Yaml, sidecarHash, (long)raw.Length + sidecarText.Length);
            return (note, parsed.Yaml, sidecarHash);
            }
            catch (Exception ex) when (ex is YamlDotNet.Core.YamlException or JsonException or FormatException or InvalidDataException or ArgumentException)
            { throw new RecoveryRequiredException("Invalid persisted metadata; original files retained for repair."); }
        }
    }
    public Note Save(SaveRequest request)
    {
        lock (gate)
        {
            var (existing, yaml, priorSidecarHash) = ReadPair(request.Id);
            if (request.ExpectedRevision != existing.Sidecar.Revision || request.ExpectedHash != existing.Sidecar.ContentHash)
                throw new RevisionConflictException("Stale save rejected. Reload before retrying.");
            ValidateAnchors(request);
            var unchanged = request.Body == existing.Body && request.Title == existing.Header.Title && request.Tags.SequenceEqual(existing.Header.Tags)
                && SameBlocks(request.Blocks, existing.Sidecar.Blocks) && request.Selections.SequenceEqual(existing.Sidecar.Selections);
            if (unchanged) return existing; // Byte-preserving no-op, including CRLF/frontmatter spacing.
            var header = existing.Header with { Title = request.Title, Tags = request.Tags, UpdatedAt = DateTimeOffset.UtcNow };
            var text = Frontmatter.Encode(header, request.Body, yaml);
            var sidecar = new Sidecar(1, request.Id, checked(existing.Sidecar.Revision + 1), Identity.Hash(text), request.Blocks, request.Selections);
            recent.RemoveAll(entry => entry.Note.Header.Id == request.Id);
            Commit(request.Id, existing.Sidecar.ContentHash, text, sidecar, priorSidecarHash);
            Project(header, request.Body);
            return new(header, request.Body, sidecar);
        }
    }
    private static bool SameBlocks(BlockAnchor[] left, BlockAnchor[] right)
    {
        static bool SameArray<T>(T[]? a, T[]? b) =>
            a == b || (a is not null && b is not null && a.SequenceEqual(b));
        if (left.Length != right.Length) return false;
        for (int i = 0; i < left.Length; i++)
        {
            var a = left[i];
            var b = right[i];
            if (a.Id != b.Id || a.Kind != b.Kind || a.Deleted != b.Deleted || a.Start != b.Start ||
                a.End != b.End || !SameArray(a.Aliases, b.Aliases) || !SameArray(a.Path, b.Path)) return false;
        }
        return true;
    }

    private static void ValidateAnchors(SaveRequest request)
    {
        var ids = new HashSet<Guid>();
        foreach (var block in request.Blocks)
        {
            if (!ids.Add(Identity.Require(block.Id)) || block.Start < 0 || block.End < block.Start || block.End > request.Body.Length)
                throw new ArgumentException("Invalid or duplicate block.");
            foreach (var alias in block.Aliases ?? []) Identity.Require(alias);
        }
        if (request.Selections.Length == 0) return;
        var selectionIds = new HashSet<Guid>();
        foreach (var selection in request.Selections)
        {
            if (!selectionIds.Add(Identity.Require(selection.Id)) || ids.Contains(selection.Id) || !ids.Contains(selection.BlockId)
                || selection.NormalizationVersion != 1 || selection.Start < 0 || selection.End < selection.Start)
                throw new ArgumentException("Invalid persistent selection.");
        }
    }
    private static void Backup(string path, string destination)
    {
        var original = new FileInfo(path);
        if (!original.Exists) return;
        // Windows copies the read-only bit, which would prevent retirement
        // of the transaction even after the owner unprotects the source.
        // Only this newly created, private copy may be made writable.
        var copy = original.CopyTo(destination, overwrite: false);
        if (OperatingSystem.IsWindows() && original.IsReadOnly)
        {
            RejectEntryLink(copy);
            copy.IsReadOnly = false;
        }
    }

    private void Commit(Guid id, string oldHash, string text, Sidecar sidecar, string? expectedSidecarHash = null)
    {
        var folder = Safe(".gitpad", "transactions", Guid.NewGuid().ToString("N"));
        Directory.CreateDirectory(folder);
        DurableWrite(Path.Combine(folder, "new.md"), text);
        DurableWrite(Path.Combine(folder, "new.json"), Json(sidecar));
        Backup(Markdown(id), Path.Combine(folder, "previous.md"));
        Backup(AnchorPath(id), Path.Combine(folder, "previous.json"));
        var previousSidecar=Path.Combine(folder,"previous.json");
        var backupHash = File.Exists(previousSidecar) ? Identity.Hash(File.ReadAllText(previousSidecar, Utf8)) : "";
        // Bind the intent to the revision-checked pair, even if an external
        // writer changed the sidecar before the backup was taken.
        DurableWrite(Path.Combine(folder, "transaction.json"), Json(new SaveTransaction(id, oldHash, sidecar.ContentHash, expectedSidecarHash ?? backupHash)));
        if (expectedSidecarHash is not null && expectedSidecarHash != backupHash)
            throw new RecoveryRequiredException("Sidecar changed before staging. All copies retained.");
        checkpoint?.Invoke("Staged");
        Finish(folder);
    }
    private void Finish(string folder, bool replay = false)
    {
        void Replace(string stagedPath, string destination)
        {
            try { File.Move(stagedPath, destination, true); }
            catch (UnauthorizedAccessException) when (replay && OperatingSystem.IsWindows())
            {
                // A protected destination can outlive the writing process.
                // Report an unresolved transaction without blocking other notes.
                throw new RecoveryRequiredException("Cannot replace protected file during recovery. Copies retained.");
            }
        }

        var transaction = Read<SaveTransaction>(Path.Combine(folder, "transaction.json"));
        var target = Markdown(transaction.Id);
        var current = File.Exists(target) ? Identity.Hash(File.ReadAllText(target, Utf8)) : "";
        var stagedSidecar = Path.Combine(folder, "new.json");
        var actualSidecar=File.Exists(AnchorPath(transaction.Id))?Identity.Hash(File.ReadAllText(AnchorPath(transaction.Id),Utf8)):"";
        var nextSidecar=File.Exists(stagedSidecar)?Identity.Hash(File.ReadAllText(stagedSidecar,Utf8)):actualSidecar;
        if(transaction.OldSidecarHash is not null && actualSidecar!=transaction.OldSidecarHash && actualSidecar!=nextSidecar)
            throw new RecoveryRequiredException("External sidecar modification; all staged copies retained.");
        if (current != transaction.OldHash && current != transaction.NewHash)
            throw new RecoveryRequiredException("External modification conflicts with pending transaction; backups retained.");
        var staged = Path.Combine(folder, "new.md");
        if (current != transaction.NewHash)
        {
            if (!File.Exists(staged) || Identity.Hash(File.ReadAllText(staged, Utf8)) != transaction.NewHash)
                throw new RecoveryRequiredException("Invalid staged Markdown; previous copy retained.");
            Replace(staged, target);
        }
        checkpoint?.Invoke("MarkdownReplaced");
        if (File.Exists(stagedSidecar))
        {
            var sidecar = Read<Sidecar>(stagedSidecar);
            if (sidecar.ContentHash != transaction.NewHash || sidecar.DocumentId != transaction.Id)
                throw new RecoveryRequiredException("Invalid staged sidecar; backups retained.");
            Replace(stagedSidecar, AnchorPath(transaction.Id));
        }
        checkpoint?.Invoke("SidecarReplaced");
        var verified = ReadPair(transaction.Id, verifyHead:false);
        if (verified.Note.Sidecar.ContentHash != transaction.NewHash || verified.SidecarHash != nextSidecar)
            throw new RecoveryRequiredException("Pair changed during commit. All copies retained.");
        Directory.CreateDirectory(Safe(".gitpad","heads"));
        var head=Safe(".gitpad","heads",transaction.Id+".json");
        DurableWrite(head+".new",Json(new PairHead(transaction.NewHash, verified.SidecarHash)));
        Replace(head + ".new", head);
        checkpoint?.Invoke("HeadReplaced");
        if (replay && OperatingSystem.IsWindows())
        {
            // Older versions could leave protected backups behind. Preserve
            // those bytes and permissions without changing any existing file.
            foreach (var name in new[] { "previous.md", "previous.json" })
            {
                var previous = new FileInfo(Path.Combine(folder, name));
                if (!previous.Exists) continue;
                RejectEntryLink(previous);
                if (!previous.IsReadOnly) continue;
                Directory.CreateDirectory(Safe(".gitpad", "recovery"));
                Directory.Move(folder, Safe(".gitpad", "recovery", Guid.NewGuid().ToString("N")));
                return;
            }
        }
        Directory.Delete(folder, true);
    }
    public void Recover()
    {
        lock (gate)
        {
            foreach (var folder in Directory.EnumerateDirectories(Safe(".gitpad", "transactions")))
            {
                _ = Safe(Path.GetRelativePath(root, folder));
                if (File.Exists(Path.Combine(folder, "transaction.json")))
                {
                    Guid? documentId=null;
                    try
                    {
                        documentId = Read<SaveTransaction>(Path.Combine(folder, "transaction.json")).Id;
                        Finish(folder, replay: true);
                    }
                    catch (Exception ex) when (ex is IOException or JsonException or ArgumentException) { RecoveryIssues.Add(new(documentId, "TransactionConflict")); }
                }
            }
            foreach (var folder in Directory.EnumerateDirectories(Safe(".gitpad", "trash")))
            {
                _ = Safe(Path.GetRelativePath(root, folder));
                if (File.Exists(Safe(Path.GetRelativePath(root, folder), "restoring.json")))
                {
                    try { FinishRestore(folder); }
                    catch (Exception ex) when (ex is IOException or JsonException or ArgumentException)
                    {
                        RecoveryIssues.Add(new(null, "RestoreConflict"));
                    }
                    continue;
                }
                var markerPath = Path.Combine(folder, "deleted.json");
                if (!File.Exists(markerPath)) continue;
                var deleted = Read<DeleteMarker>(markerPath);
                foreach (var pair in new[] { (Markdown(deleted.Id), "document.md"), (AnchorPath(deleted.Id), "sidecar.json") })
                    if (File.Exists(pair.Item1))
                    {
                        var destination = Path.Combine(folder, pair.Item2);
                        if (File.Exists(destination)) throw new RecoveryRequiredException("Trash recovery conflict; copies retained.");
                        File.Move(pair.Item1, destination);
                    }
            }
        }
    }

    private SqliteConnection Connect()
    {
        var connection = new SqliteConnection(new SqliteConnectionStringBuilder { DataSource = Db, Pooling = false }.ToString());
        connection.Open();
        return connection;
    }
    private void InitializeIndex(bool monitor = false)
    {
        try
        {
            using var connection = Connect();
            using var command = connection.CreateCommand();
            command.CommandText = "CREATE TABLE IF NOT EXISTS notes(id TEXT PRIMARY KEY, date TEXT NOT NULL, title TEXT NOT NULL, tags TEXT NOT NULL); CREATE INDEX IF NOT EXISTS notes_date_id ON notes(date DESC,id); CREATE VIRTUAL TABLE IF NOT EXISTS search USING fts5(id UNINDEXED,title,body); CREATE TABLE IF NOT EXISTS files(id TEXT PRIMARY KEY, markdown_length INTEGER NOT NULL, markdown_ticks INTEGER NOT NULL, anchor_length INTEGER NOT NULL, anchor_ticks INTEGER NOT NULL, issue TEXT NULL);";
            command.ExecuteNonQuery();
            // Older writers could allocate unrelated rowids in the two tables.
            // A mismatched mapping must never delete another note's search row.
            command.CommandText = """
                SELECT (SELECT COUNT(*) FROM notes) <> (SELECT COUNT(*) FROM search)
                    OR EXISTS (SELECT 1 FROM search s LEFT JOIN notes n ON n.rowid=s.rowid
                               WHERE n.id IS NULL OR n.id<>s.id);
                """;
            if ((long)command.ExecuteScalar()! != 0) RebuildIndex();
            else if (!monitor || !PrimeLargeWorkspace()) RefreshIndex();
        }
        catch (SqliteException ex) when (ex.SqliteErrorCode is 11 or 26)
        {
            File.Move(Db, Safe(".gitpad", "corrupt-index-" + Guid.NewGuid().ToString("N") + ".sqlite"));
            InitializeIndex(monitor);
        }
    }
    public void RebuildIndex()
    {
        lock (gate)
        {
            using var connection=Connect();
            using var transaction=connection.BeginTransaction();
            using (var command = connection.CreateCommand())
            {
                command.Transaction=transaction;
                command.CommandText = "DELETE FROM notes; DELETE FROM search; DELETE FROM files;";
                command.ExecuteNonQuery();
            }
            foreach (var file in Directory.EnumerateFiles(Safe("Journal"), "*.md"))
            {
                _ = Safe("Journal", Path.GetFileName(file));
                if (!Guid.TryParse(Path.GetFileNameWithoutExtension(file), out var id)) { AddIssueOnce(null, "UnknownFilename"); continue; }
                try
                {
                    var note = ReadPair(id).Note;
                    RecoveryIssues.RemoveAll(i => i.DocumentId == id && i.Code == "MetadataMismatch");
                    Project(connection,transaction,note.Header, note.Body,StampOf(id));
                }
                catch (Exception ex) when (ex is IOException or ArgumentException) { RecordIndexIssue(connection,transaction,id); }
            }
            transaction.Commit();
        }
    }
    // Unchanged pairs are recognised by both file stamps (length + last-write
    // time) without reopening them. Any read still verifies hashes and heads;
    // this only decides whether a disposable projection row needs rebuilding.
    public void RefreshIndex() => RefreshIndex(verifyContents: false);
    public void RefreshIndex(bool verifyContents)
    {
        lock (gate)
        {
            using var connection=Connect();
            using var transaction=connection.BeginTransaction();
            var stored = new Dictionary<Guid, FileStamp>();
            using (var command = connection.CreateCommand())
            {
                command.Transaction = transaction;
                command.CommandText = "SELECT id,markdown_length,markdown_ticks,anchor_length,anchor_ticks,issue FROM files";
                using var reader = command.ExecuteReader();
                while (reader.Read())
                    stored[Guid.Parse(reader.GetString(0))] = new(reader.GetInt64(1), reader.GetInt64(2), reader.GetInt64(3), reader.GetInt64(4), reader.IsDBNull(5) ? null : reader.GetString(5));
            }
            // Reuse directory enumeration metadata. Opening a changed pair
            // still validates every path component, head and content hash.
            var anchors = new Dictionary<Guid, (long Length, long Ticks)>();
            foreach (var file in new DirectoryInfo(Safe(".gitpad", "anchors")).EnumerateFiles("*.json"))
            {
                RejectEntryLink(file);
                if (Guid.TryParseExact(Path.GetFileNameWithoutExtension(file.Name), "D", out var key))
                    anchors[key] = (file.Length, file.LastWriteTimeUtc.Ticks);
            }
            foreach (var file in new DirectoryInfo(Safe("Journal")).EnumerateFiles("*.md"))
            {
                RejectEntryLink(file);
                if (!Guid.TryParseExact(Path.GetFileNameWithoutExtension(file.Name), "D", out var id))
                {
                    AddIssueOnce(null, "UnknownFilename");
                    continue;
                }
                var anchor = anchors.GetValueOrDefault(id, (-1L, -1L));
                var stamp = new FileStamp(file.Length, file.LastWriteTimeUtc.Ticks, anchor.Item1, anchor.Item2);
                // A failed pair has no valid projection. Repairing just the
                // head can restore it without changing either source stamp.
                if (stored.Remove(id, out var previous) && !verifyContents && previous == stamp) continue;
                try
                {
                    var note = ReadPair(id).Note;
                    RecoveryIssues.RemoveAll(i => i.DocumentId == id && i.Code == "MetadataMismatch");
                    Project(connection, transaction, note.Header, note.Body, stamp);
                }
                catch (Exception ex) when (ex is IOException or ArgumentException) { RecordIndexIssue(connection, transaction, id); }
            }
            foreach (var id in stored.Keys) RemoveProjection(connection, transaction, id);
            transaction.Commit();
        }
    }
    private bool startupIssuesRead;
    internal RecoveryIssue[] StartupIssues()
    {
        lock (gate)
        {
            // Only the first WebView may reuse the constructor's refresh.
            // Recreated views share the store and must check again.
            if (startupIssuesRead) RefreshIndex();
            startupIssuesRead = true;
            return RecoveryIssues.ToArray();
        }
    }

    private static void RejectEntryLink(FileInfo file)
    {
        if ((file.Attributes & FileAttributes.ReparsePoint) != 0)
            throw new UnauthorizedAccessException("Symbolic links and reparse points are not allowed.");
    }

    private const string RemoveRow = """
        DELETE FROM search WHERE rowid=(SELECT rowid FROM notes WHERE id=$id);
        DELETE FROM notes WHERE id=$id;
        """;
    private void RemoveProjection(SqliteConnection connection, SqliteTransaction transaction, Guid id)
    {
        using var command = connection.CreateCommand();
        command.Transaction = transaction;
        command.CommandText = RemoveRow + " DELETE FROM files WHERE id=$id;";
        command.Parameters.AddWithValue("$id", id.ToString());
        command.ExecuteNonQuery();
        RecoveryIssues.RemoveAll(i => i.DocumentId == id && i.Code == "MetadataMismatch");
    }
    private sealed record FileStamp(long MarkdownLength, long MarkdownTicks, long AnchorLength, long AnchorTicks, string? Issue = null);
    private FileStamp StampOf(Guid id)
    {
        var markdown = new FileInfo(Markdown(id));
        var anchor = new FileInfo(AnchorPath(id));
        return new(markdown.Exists ? markdown.Length : -1, markdown.Exists ? markdown.LastWriteTimeUtc.Ticks : -1,
            anchor.Exists ? anchor.Length : -1, anchor.Exists ? anchor.LastWriteTimeUtc.Ticks : -1);
    }
    private void AddIssueOnce(Guid? id, string code)
    {
        if (!RecoveryIssues.Any(i => i.DocumentId == id && i.Code == code)) RecoveryIssues.Add(new(id, code));
    }
    private void RecordIndexIssue(SqliteConnection connection, SqliteTransaction transaction, Guid id)
    {
        AddIssueOnce(id, "MetadataMismatch");
        using var command = connection.CreateCommand();
        command.Transaction = transaction;
        command.CommandText = RemoveRow + " INSERT OR REPLACE INTO files VALUES($id,$length,$ticks,$anchorLength,$anchorTicks,'MetadataMismatch');";
        var stamp = StampOf(id);
        command.Parameters.AddWithValue("$id", id.ToString());
        command.Parameters.AddWithValue("$length", stamp.MarkdownLength);
        command.Parameters.AddWithValue("$ticks", stamp.MarkdownTicks);
        command.Parameters.AddWithValue("$anchorLength", stamp.AnchorLength);
        command.Parameters.AddWithValue("$anchorTicks", stamp.AnchorTicks);
        command.ExecuteNonQuery();
    }
    private void Project(DocumentHeader header, string body)
    {
        using var connection = Connect();
        using var transaction = connection.BeginTransaction();
        Project(connection,transaction,header,body,StampOf(header.Id));
        checkpoint?.Invoke("IndexCommitting");
        transaction.Commit();
        RecoveryIssues.RemoveAll(i => i.DocumentId == header.Id && i.Code == "MetadataMismatch");
    }
    private static void Project(SqliteConnection connection,SqliteTransaction transaction,DocumentHeader header,string body,FileStamp stamp)
    {
        using var command = connection.CreateCommand();
        command.Transaction = transaction;
        command.CommandText = """
            INSERT INTO notes(id,date,title,tags) VALUES($id,$date,$title,$tags)
              ON CONFLICT(id) DO UPDATE SET date=excluded.date,title=excluded.title,tags=excluded.tags;
            INSERT OR REPLACE INTO search(rowid,id,title,body)
              SELECT n.rowid,n.id,n.title,$body FROM notes n WHERE n.id=$id
              AND NOT EXISTS (SELECT 1 FROM search s WHERE s.rowid=n.rowid
                              AND s.id=n.id AND s.title=n.title AND s.body=$body);
            INSERT OR REPLACE INTO files VALUES($id,$length,$ticks,$anchorLength,$anchorTicks,NULL);
            """;
        command.Parameters.AddWithValue("$id", header.Id.ToString());
        command.Parameters.AddWithValue("$date", header.Date);
        command.Parameters.AddWithValue("$title", header.Title);
        command.Parameters.AddWithValue("$tags", Json(header.Tags));
        command.Parameters.AddWithValue("$body", body);
        command.Parameters.AddWithValue("$length", stamp.MarkdownLength);
        command.Parameters.AddWithValue("$ticks", stamp.MarkdownTicks);
        command.Parameters.AddWithValue("$anchorLength", stamp.AnchorLength);
        command.Parameters.AddWithValue("$anchorTicks", stamp.AnchorTicks);
        command.ExecuteNonQuery();
    }
    public NoteSummary[] List(string? date = null, string? search = null) =>
        QueryNotes(date, date, search, null, null);

    public NoteSummary[] Page(PageQuery query)
    {
        if (query.Limit is < 1 or > 500) throw new ArgumentException("Page size must be 1..500.");
        ValidateDate(query.From);
        ValidateDate(query.Through);
        if (query.From is not null && query.Through is not null && string.CompareOrdinal(query.From, query.Through) > 0)
            throw new ArgumentException("Inverted date range.");
        if (query.After is { } cursor)
        {
            ValidateDate(cursor.Date);
            Identity.Require(cursor.Id);
        }
        return QueryNotes(query.From, query.Through, query.Search, query.After, query.Limit);
    }

    private static void ValidateDate(string? date)
    {
        if (date != null && !DateOnly.TryParseExact(date, "yyyy-MM-dd", System.Globalization.CultureInfo.InvariantCulture,
            System.Globalization.DateTimeStyles.None, out _)) throw new ArgumentException("Date must be YYYY-MM-DD.");
    }

    public DayCount[] Month(string month)
    {
        ValidateDate(month + "-01");
        return CountDays(month + "-01", month + "-31");
    }

    internal DayCount[] CalendarCounts(string? date)
    {
        ValidateDate(date);
        return CountDays(date, date);
    }

    private DayCount[] CountDays(string? from, string? through)
    {
        lock (gate)
        {
            using var connection = Connect();
            using var command = connection.CreateCommand();
            command.CommandText = "SELECT date,COUNT(*) FROM notes" +
                (from is null ? "" : " WHERE date BETWEEN $from AND $through") + " GROUP BY date ORDER BY date";
            if (from is not null)
            {
                command.Parameters.AddWithValue("$from", from);
                command.Parameters.AddWithValue("$through", through);
            }
            using var reader = command.ExecuteReader();
            var results = new List<DayCount>();
            while (reader.Read()) results.Add(new(reader.GetString(0), reader.GetInt32(1)));
            return results.ToArray();
        }
    }

    private NoteSummary[] QueryNotes(string? from, string? through, string? search, NoteCursor? after, int? limit)
    {
        lock (gate)
        {
            using var connection = Connect();
            using var command = connection.CreateCommand();
            var predicates = new List<string>();
            void Where(string clause, string parameter, object value)
            {
                predicates.Add(clause);
                command.Parameters.AddWithValue(parameter, value);
            }
            if (from is not null && from == through) Where("date=$date", "$date", from);
            else
            {
                if (from is not null) Where("date>=$from", "$from", from);
                if (through is not null) Where("date<=$through", "$through", through);
            }
            if (search is not null)
                Where("rowid IN (SELECT rowid FROM search WHERE search MATCH $search)", "$search", '"' + search.Replace("\"", "\"\"") + '"');
            if (after is not null)
            {
                Where("date<=$dateCursor AND (date<>$dateCursor OR id>$idCursor)", "$dateCursor", after.Date);
                command.Parameters.AddWithValue("$idCursor", after.Id.ToString());
            }
            command.CommandText = "SELECT id,date,title,tags FROM notes" +
                (predicates.Count == 0 ? "" : " WHERE " + string.Join(" AND ", predicates)) + " ORDER BY date DESC,id";
            if (limit.HasValue)
            {
                command.CommandText += " LIMIT $limit";
                command.Parameters.AddWithValue("$limit", limit.Value);
            }
            using var reader = command.ExecuteReader();
            var rows = new List<NoteSummary>();
            while (reader.Read()) rows.Add(new(Guid.Parse(reader.GetString(0)), reader.GetString(1), reader.GetString(2),
                JsonSerializer.Deserialize<string[]>(reader.GetString(3), DataJson.Default.Options) ?? []));
            return rows.ToArray();
        }
    }
    private Note Reproject(Guid id)
    {
        var current = Load(id);
        Project(current.Header, current.Body);
        return current;
    }
    public void Delete(Guid id, long revision)
    {
        lock (gate)
        {
            var note = Load(id);
            if (revision != note.Sidecar.Revision) throw new RevisionConflictException("Stale delete rejected.");
            recent.RemoveAll(entry => entry.Note.Header.Id == id);
            // A durable tombstone makes a crash between moves detectable and repeatable.
            var trash = Safe(".gitpad", "trash", id.ToString());
            Directory.CreateDirectory(trash);
            DurableWrite(Path.Combine(trash, "deleted.json"), Json(new DeleteMarker(id, revision)));
            File.Move(Markdown(id), Path.Combine(trash, "document.md"), true);
            File.Move(AnchorPath(id), Path.Combine(trash, "sidecar.json"), true);
            using var connection = Connect();
            using var transaction = connection.BeginTransaction();
            RemoveProjection(connection, transaction, id);
            transaction.Commit();
        }
    }
    public AppSettings GetSettings() => File.Exists(Safe(".gitpad", "settings.json")) ? Read<AppSettings>(Safe(".gitpad", "settings.json")) : new();
    public WorkspaceState GetWorkspace() => File.Exists(Safe(".gitpad", "session.json")) ? Read<WorkspaceState>(Safe(".gitpad", "session.json")) : new([], null);
    public WorkspaceState SetWorkspace(WorkspaceState workspace)
    {
        lock (gate)
        {
            if (workspace.Tabs.Length > 100 || workspace.Tabs.Distinct().Count() != workspace.Tabs.Length) throw new ArgumentException("Invalid workspace tabs.");
            foreach (var id in workspace.Tabs) Identity.Require(id);
            if (workspace.ActiveId is Guid active && !workspace.Tabs.Contains(active)) throw new ArgumentException("Active note must be an open tab.");
            if(workspace.SecondaryId is Guid secondary){Identity.Require(secondary);if(secondary==workspace.ActiveId)throw new ArgumentException("Each pane must have a distinct document.");}
            var previous = GetWorkspace();
            if (workspace.Sequence <= previous.Sequence) return previous;
            var temp = Safe(".gitpad", "session.new"); DurableWrite(temp, Json(workspace));
            File.Move(temp, Safe(".gitpad", "session.json"), true); return workspace;
        }
    }
    public AppSettings SetSettings(AppSettings settings)
    {
        lock (gate)
        {
            if (settings.Theme is not ("system" or "light" or "dark")) throw new ArgumentException("Unknown theme.");
            var temp = Safe(".gitpad", "settings.new");
            DurableWrite(temp, Json(settings));
            File.Move(temp, Safe(".gitpad", "settings.json"), true);
            return settings;
        }
    }
    public string ImportImage(string filename, byte[] bytes)
    {
        lock (gate)
        {
            if (bytes.Length is 0 or > 16_000_000) throw new ArgumentException("Images must be 1 byte to 16 MB.");
            // Sniff content and reject active SVG/HTML; never trust a caller extension.
            var extension = bytes.AsSpan().StartsWith(new byte[] { 137, 80, 78, 71, 13, 10, 26, 10 }) ? ".png"
                : bytes.AsSpan().StartsWith(new byte[] { 255, 216, 255 }) ? ".jpg"
                : bytes.Length > 6 && Encoding.ASCII.GetString(bytes, 0, 6) is "GIF87a" or "GIF89a" ? ".gif"
                : throw new ArgumentException("Only PNG, JPEG and GIF images are accepted.");
            var hash = Convert.ToHexStringLower(System.Security.Cryptography.SHA256.HashData(bytes));
            var name = hash + extension;
            var target = Safe("Assets", name);
            if (File.Exists(target) && Convert.ToHexStringLower(System.Security.Cryptography.SHA256.HashData(File.ReadAllBytes(target))) != hash) throw new RecoveryRequiredException("Existing asset hash mismatch; file retained.");
            if (!File.Exists(target))
            {
                var temp = Safe("Assets", name + ".new");
                using (var file = new FileStream(temp, FileMode.Create, FileAccess.Write)) { file.Write(bytes); file.Flush(true); }
                File.Move(temp, target, true);
            }
            return "../Assets/" + name;
        }
    }
    public ClearPreview PreviewClear(bool hasUnsavedChanges)
    {
        lock (gate)
        {
            if (hasUnsavedChanges) throw new InvalidOperationException("Save or discard unsaved edits before clearing data.");
            var files = EnumerateChecked(root).Order(StringComparer.Ordinal).ToArray();
            var assetDirectory = Safe("Assets") + Path.DirectorySeparatorChar;
            var managed = new[] { Safe("Journal") + Path.DirectorySeparatorChar, assetDirectory, Meta + Path.DirectorySeparatorChar };
            var fingerprint = File.ReadAllText(marker) + string.Join(";", files.Select(path =>
            {
                var info = new FileInfo(path);
                if (OperatingSystem.IsWindows() && info.IsReadOnly &&
                    managed.Any(dir => path.StartsWith(dir, StringComparison.OrdinalIgnoreCase)))
                    throw new UnauthorizedAccessException("Resolve read-only files before clearing the vault.");
                return Path.GetRelativePath(root, path) + ":" + info.Length + ":" + info.LastWriteTimeUtc.Ticks;
            }));
            var assets = files.Where(p => p.StartsWith(assetDirectory, StringComparison.Ordinal)).ToArray();
            return new(Identity.Hash(fingerprint), Directory.EnumerateFiles(Safe("Journal"),"*.md").Count(), assets.Length, assets.Sum(p => new FileInfo(p).Length), File.Exists(Db) ? new FileInfo(Db).Length : 0);
        }
    }
    private IEnumerable<string> EnumerateChecked(string directory)
    {
        foreach (var entry in Directory.EnumerateFileSystemEntries(directory))
        {
            _ = Safe(Path.GetRelativePath(root, entry));
            if (Directory.Exists(entry)) { foreach (var file in EnumerateChecked(entry)) yield return file; }
            else yield return entry;
        }
    }
    public void Clear(string confirmation, bool hasUnsavedChanges)
    {
        lock (gate)
        {
            if (!File.Exists(marker) || confirmation != PreviewClear(hasUnsavedChanges).Confirmation) throw new UnauthorizedAccessException("Clear confirmation expired or vault is unmanaged.");
            // Only dedicated managed subdirectories are removed; the root is never recursively deleted.
            BeforeClear?.Invoke();
            recent.Clear();
            BeginClear();
            foreach (var path in new[] { "Journal", "Assets", ".gitpad/anchors", ".gitpad/transactions", ".gitpad/trash" }) Directory.CreateDirectory(Safe(path));
            RecoveryIssues.Clear();
            InitializeIndex();
        }
    }
}
