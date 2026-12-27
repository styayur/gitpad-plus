// SPDX-License-Identifier: AGPL-3.0-only
using System.Text.Json;
using GitPadPlus.Core;
using Xunit;

namespace GitPadPlus.Tests;

public sealed class WindowsRecoveryTests
{
    [Fact]
    public void ClearRechecksManagedFileProtectionBeforeMovingAnyData()
    {
        var root = Path.Combine(Path.GetTempPath(), "gitpad-clear-check-" + Guid.NewGuid().ToString("N"));
        var store = new VaultStore(root);
        var note = store.Create("2026-01-01", "Protected note");
        var path = store.Safe("Journal", note.Header.Id + ".md");
        var attributes = File.GetAttributes(path);
        var preview = store.PreviewClear(false);
        File.SetAttributes(path, attributes | FileAttributes.ReadOnly);
        Assert.Throws<UnauthorizedAccessException>(() => store.Clear(preview.Confirmation, false));
        Assert.False(store.ClearPending);
        Assert.True(new FileInfo(path).IsReadOnly);
        Assert.Equal(note.Header.Title, new VaultStore(root).Load(note.Header.Id).Header.Title);
        File.SetAttributes(path, attributes);
        Directory.Delete(root, true);
    }

    [Theory]
    [InlineData("previous.md")]
    [InlineData("previous.json")]
    public void LegacyProtectedBackupIsArchivedOnlyAfterCompletedRecovery(string name)
    {
        var root = Path.Combine(Path.GetTempPath(), "gitpad-legacy-" + Guid.NewGuid().ToString("N"));
        var store = new VaultStore(root);
        var note = store.Create("2026-01-01", "Protected copy");
        var interrupted = new VaultStore(root, phase =>
        {
            if (phase == "Staged") throw new IOException("Stopped after staging");
        });
        Assert.Throws<IOException>(() => interrupted.Save(new(note.Header.Id, "recovered", note.Header.Title,
            [], note.Sidecar.Revision, note.Sidecar.ContentHash, [], [])));
        var folder = Assert.Single(Directory.EnumerateDirectories(store.Safe(".gitpad", "transactions")));
        var backup = Path.Combine(folder, name);
        var bytes = File.ReadAllBytes(backup);
        var attributes = File.GetAttributes(backup);
        File.SetAttributes(backup, attributes | FileAttributes.ReadOnly);

        var reopened = new VaultStore(root);
        Assert.Equal("recovered", reopened.Load(note.Header.Id).Body);
        Assert.Empty(reopened.RecoveryIssues);
        Assert.Empty(Directory.EnumerateDirectories(store.Safe(".gitpad", "transactions")));
        var archived = Path.Combine(Assert.Single(Directory.EnumerateDirectories(store.Safe(".gitpad", "recovery"))), name);
        Assert.Equal(bytes, File.ReadAllBytes(archived));
        Assert.True(new FileInfo(archived).IsReadOnly);
        Assert.Throws<UnauthorizedAccessException>(() => reopened.PreviewClear(false));
        Assert.False(reopened.ClearPending);
        Assert.Equal(2, new VaultStore(root).Load(note.Header.Id).Sidecar.Revision);
        File.SetAttributes(archived, attributes);
        Assert.NotNull(reopened.PreviewClear(false));
        Directory.Delete(root, true);
    }

    [Theory]
    [InlineData("markdown", true)]
    [InlineData("sidecar", true)]
    [InlineData("head", true)]
    [InlineData("markdown", false)]
    [InlineData("sidecar", false)]
    [InlineData("head", false)]
    public void DeniedReplacementKeepsDirtyAndRecoversAfterWindowsReleasesFile(string part, bool readOnly)
    {
        var root = Path.Combine(Path.GetTempPath(), "gitpad-recovery-" + Guid.NewGuid().ToString("N"));
        var store = new VaultStore(root);
        var other = store.Create("2026-01-02", "Other");
        var note = store.Create("2026-01-01", "File protection");
        var id = note.Header.Id;
        var file = part switch
        {
            "markdown" => store.Safe("Journal", id + ".md"),
            "sidecar" => store.Safe(".gitpad", "anchors", id + ".json"),
            "head" => store.Safe(".gitpad", "heads", id + ".json"),
            _ => throw new ArgumentException(nameof(part))
        };
        var before = File.ReadAllBytes(file);
        var bridge = new Bridge(store);
        RpcResponse Call(string method, object value)
        {
            var request = JsonSerializer.Serialize(new { protocolVersion = 1, requestId = "test", method, @params = value },
                JsonSerializerOptions.Web);
            return JsonSerializer.Deserialize(bridge.Handle(request), ProtocolJson.Default.RpcResponse)!;
        }
        Assert.Null(Call("documents.dirty", true).Error);
        var attributes = File.GetAttributes(file);
        try
        {
            using var hold = readOnly ? null : File.Open(file, FileMode.Open, FileAccess.Read, FileShare.Read);
            if (readOnly) File.SetAttributes(file, attributes | FileAttributes.ReadOnly);
            var failure = Call("documents.save", new SaveRequest(id, "retained", note.Header.Title, [],
                note.Sidecar.Revision, note.Sidecar.ContentHash, [], []));
            Assert.Null(failure.Result);
            Assert.Contains(failure.Error?.Code, new[] { "Forbidden", "StorageError" });
            Assert.True(bridge.HasUnsavedChanges);
            Assert.NotNull(Call("app.previewClear", new {}).Error);
            var blocked = new VaultStore(root);
            Assert.Contains(blocked.RecoveryIssues, issue => issue.DocumentId == id && issue.Code == "TransactionConflict");
            Assert.Equal("Other", blocked.Load(other.Header.Id).Header.Title);
            Assert.Equal(before, File.ReadAllBytes(file));
            Assert.Equal(readOnly, File.GetAttributes(file).HasFlag(FileAttributes.ReadOnly));
        }
        finally
        {
            if (readOnly) File.SetAttributes(file, attributes);
        }
        var reopened = new VaultStore(root);
        var saved = reopened.Load(id);
        Assert.Equal("retained", saved.Body);
        Assert.Equal(2, saved.Sidecar.Revision);
        Assert.Empty(reopened.RecoveryIssues);
        Assert.Empty(Directory.EnumerateDirectories(reopened.Safe(".gitpad", "transactions")));
        Assert.Equal(id, Assert.Single(reopened.List(search: "retained")).Id);
        Assert.Equal(2, new VaultStore(root).Load(id).Sidecar.Revision);
        Assert.False(Directory.Exists(reopened.Safe(".gitpad", "recovery")));
        Assert.NotNull(reopened.PreviewClear(false));
        Directory.Delete(root, true);
    }
}
