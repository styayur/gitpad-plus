// SPDX-License-Identifier: AGPL-3.0-only
using System.Text.Json;
using GitPadPlus.Core;
using Xunit;

namespace GitPadPlus.Tests;

public sealed class VaultTests : IDisposable
{
    private readonly string parent = Path.Combine(Path.GetTempPath(), "gitpad-tests-" + Guid.NewGuid().ToString("N"));
    private string Root => Path.Combine(parent, "Vault");
    private VaultStore Store(Action<string>? checkpoint = null) => new(Root, checkpoint);
    private static SaveRequest Edit(Note note, string body, BlockAnchor[]? blocks = null, SelectionAnchor[]? selections = null) => new(note.Header.Id, body, note.Header.Title, note.Header.Tags, note.Sidecar.Revision, note.Sidecar.ContentHash, blocks ?? [], selections ?? []);
    [Fact] public void ReopenedDocumentDoesNotShareMutableMetadataOrTrustOldHashes()
    {
        var store = Store();
        var note = store.Create("2026-01-01", "Original");
        var id = note.Header.Id;
        var alias = Guid.CreateVersion7();
        var block = new BlockAnchor(Guid.CreateVersion7(), "paragraph", 0, 5, Aliases: [alias], Path: [0]);
        store.Save(Edit(note, "Alpha", [block]) with { Tags = ["before"] });
        for (int i = 0; i < 3; i++)
        {
            var loaded = store.Load(id);
            Assert.Equal("before", Assert.Single(loaded.Header.Tags));
            var current = Assert.Single(loaded.Sidecar.Blocks);
            Assert.Equal(alias, Assert.Single(current.Aliases!));
            Assert.Equal(0, Assert.Single(current.Path!));
            loaded.Header.Tags[0] = "mutation";
            current.Aliases![0] = Guid.CreateVersion7();
            current.Path![0] = 99;
            loaded.Sidecar.Blocks[0] = current with { Deleted = true };
        }
        Assert.False(store.Load(id).Sidecar.Blocks[0].Deleted);
        var path = store.Safe("Journal",id+".md");
        var before = File.ReadAllText(path);
        var stamp = File.GetLastWriteTimeUtc(path);
        File.WriteAllText(path,before.Replace("Alpha","Bravo"));
        File.SetLastWriteTimeUtc(path,stamp);
        Assert.Throws<RecoveryRequiredException>(() => store.Load(id));
        File.WriteAllText(path,before);
        Assert.Equal("Alpha", store.Load(id).Body);
        File.AppendAllText(store.Safe(".gitpad","anchors",id+".json")," ");
        Assert.Throws<RecoveryRequiredException>(() => store.Load(id));
    }

    [Fact]
    public void CorrectedHeadRestoresSearchEvenWhenBothPairStampsStayUnchanged()
    {
        var store = Store();
        var note = store.Create("2026-01-01", "Repaired");
        var id = note.Header.Id;
        var head = store.Safe(".gitpad", "heads", id + ".json");
        var valid = File.ReadAllBytes(head);
        var other = store.Create("2026-01-02", "Other");
        File.Copy(store.Safe(".gitpad", "heads", other.Header.Id + ".json"), head, true);
        store.RefreshIndex(verifyContents: true);
        Assert.Empty(store.List(search: "Repaired"));
        Assert.Equal(id, Assert.Single(Store().RecoveryIssues).DocumentId);
        File.WriteAllBytes(head, valid);
        var reopened = Store();
        Assert.Empty(reopened.RecoveryIssues);
        Assert.Equal(id, Assert.Single(reopened.List(search: "Repaired")).Id);
        Assert.Equal(note.Sidecar.ContentHash, reopened.Load(id).Sidecar.ContentHash);
    }

    [Fact] public void CachedDocumentRechecksHeadAndFileExistenceOnEveryLoad()
    {
        var store = Store();
        var note = store.Create("2026-01-01","Tracked");
        var id = note.Header.Id;
        store.Load(id);
        var head = store.Safe(".gitpad","heads",id+".json");
        var source = File.ReadAllText(head);
        File.WriteAllText(head,source.Replace(note.Sidecar.ContentHash, new string('a',64)));
        Assert.Throws<RecoveryRequiredException>(() => store.Load(id));
        File.WriteAllText(head,source);
        store.Delete(id,note.Sidecar.Revision);
        Assert.Throws<FileNotFoundException>(() => store.Load(id));
        Assert.Equal(note.Header.Id,store.Restore(id).Header.Id);
        store.Load(id);
        store.Clear(store.PreviewClear(false).Confirmation,false);
        Assert.Throws<FileNotFoundException>(() => store.Load(id));
    }

    [Theory]
    [InlineData("Staged", "StorageError")]
    [InlineData("MarkdownReplaced", "Forbidden")]
    [InlineData("SidecarReplaced", "StorageError")]
    [InlineData("HeadReplaced", "Forbidden")]
    [InlineData("IndexCommitting", "StorageError")]
    public void FailureAfterDurableIntentCannotAcknowledgeOrClearDirtyState(string phase, string code)
    {
        var note = Store().Create("2026-01-01","Uncertain write");
        var bridge = new Bridge(Store(point =>
        {
            if (point != phase) return;
            if (code == "Forbidden") throw new UnauthorizedAccessException("Injected permission failure");
            throw new IOException("Injected disk full", unchecked((int)0x80070070));
        }));
        RpcResponse Call(string method, object value)
        {
            var request = JsonSerializer.Serialize(new { protocolVersion = 1, requestId = "test", method, @params = value },
                JsonSerializerOptions.Web);
            return JsonSerializer.Deserialize(bridge.Handle(request),ProtocolJson.Default.RpcResponse)!;
        }
        Assert.Null(Call("documents.dirty",true).Error);
        var failure = Call("documents.save",Edit(note,"retained"));
        Assert.Null(failure.Result);
        Assert.Equal(code,failure.Error?.Code);
        Assert.True(bridge.HasUnsavedChanges);
        Assert.NotNull(Call("app.previewClear",new {}).Error);
        var restored = Store().Load(note.Header.Id);
        Assert.Equal("retained",restored.Body);
        Assert.Equal(2,restored.Sidecar.Revision);
    }

    public void Dispose() { if (Directory.Exists(parent)) Directory.Delete(parent, true); }

    [Theory]
    [InlineData("RestoreStaged")]
    [InlineData("RestoreMarkdownReplaced")]
    [InlineData("RestoreSidecarReplaced")]
    public void RestoreCrashRetainsExactSourcePair(string phase)
    {
        var store = Store();
        var first = store.Create("2026-11-05", "Restore 中文");
        var block = new BlockAnchor(Guid.CreateVersion7(), "paragraph", 0, 7);
        var selection = new SelectionAnchor(Guid.CreateVersion7(), block.Id, "中文", "", "", 0, 2);
        var saved = store.Save(Edit(first, "中文 test", [block], [selection]));
        var markdown = File.ReadAllBytes(store.Safe("Journal", saved.Header.Id + ".md"));
        var sidecar = File.ReadAllBytes(store.Safe(".gitpad", "anchors", saved.Header.Id + ".json"));
        store.Delete(saved.Header.Id, saved.Sidecar.Revision);
        Assert.Empty(store.List());
        Assert.Single(Store().ListTrash());
        var interrupted = Store(point => { if (point == phase) throw new IOException("Simulated restore interruption"); });
        Assert.Throws<IOException>(() => interrupted.Restore(saved.Header.Id));
        var recovered = Store();
        Assert.Empty(recovered.ListTrash());
        Assert.Single(recovered.List("2026-11-05", "test"));
        Assert.Equal(markdown, File.ReadAllBytes(recovered.Safe("Journal", saved.Header.Id + ".md")));
        Assert.Equal(sidecar, File.ReadAllBytes(recovered.Safe(".gitpad", "anchors", saved.Header.Id + ".json")));
        Assert.Equivalent(saved, recovered.Load(saved.Header.Id));
    }

    [Fact] public void TrashRestoreSurvivesRepeatedRoundTripsAndRestart()
    {
        var store = Store();
        var note = store.Create("2026-11-05", "Round trip");
        var raw = File.ReadAllBytes(store.Safe("Journal", note.Header.Id + ".md"));
        var metadata = File.ReadAllBytes(store.Safe(".gitpad", "anchors", note.Header.Id + ".json"));
        for (var round = 0; round < 2; round++)
        {
            store.Delete(note.Header.Id, note.Sidecar.Revision);
            store = Store();
            Assert.Single(store.ListTrash());
            Assert.Equivalent(note, store.Restore(note.Header.Id));
            store = Store();
            Assert.Empty(store.ListTrash());
            Assert.Single(store.List());
            Assert.Equal(raw, File.ReadAllBytes(store.Safe("Journal", note.Header.Id + ".md")));
            Assert.Equal(metadata, File.ReadAllBytes(store.Safe(".gitpad", "anchors", note.Header.Id + ".json")));
        }
    }

    [Fact] public void InterruptedRestoreConflictRetainsCopiesAndAllowsOtherNotesToLoad()
    {
        var store = Store();
        var note = store.Create("2026-11-05", "Interrupted target");
        var other = store.Create("2026-11-05", "Unaffected note");
        store.Delete(note.Header.Id, note.Sidecar.Revision);
        var interrupted = Store(point => { if (point == "RestoreMarkdownReplaced") throw new IOException("Stop"); });
        Assert.Throws<IOException>(() => interrupted.Restore(note.Header.Id));
        File.WriteAllText(store.Safe("Journal", note.Header.Id + ".md"), "external conflict");
        var reopened = Store();
        Assert.Contains(reopened.RecoveryIssues, issue => issue.Code == "RestoreConflict");
        Assert.Single(reopened.ListTrash());
        Assert.Equivalent(other, reopened.Load(other.Header.Id));
        Assert.Throws<RecoveryRequiredException>(() => reopened.Restore(note.Header.Id));
        Assert.Equal("external conflict", File.ReadAllText(reopened.Safe("Journal", note.Header.Id + ".md")));
    }

    [Fact] public void RestoreCanRetryAfterSourceCommitBeforeIndexAcknowledgement()
    {
        var store = Store();
        var note = store.Create("2026-11-05", "Committed restore");
        store.Delete(note.Header.Id, note.Sidecar.Revision);
        var interrupted = Store(point => { if (point == "RestoreCommitted") throw new IOException("Lost acknowledgement"); });
        Assert.Throws<IOException>(() => interrupted.Restore(note.Header.Id));
        Assert.Equivalent(note, interrupted.Restore(note.Header.Id));
        Assert.Single(interrupted.List());
        Assert.Empty(interrupted.ListTrash());
        Assert.Equivalent(note, Store().Load(note.Header.Id));
    }

    [Fact] public void RestoreRejectsConflictingActiveSource()
    {
        var store = Store();
        var note = store.Create("2026-11-05", "Restore conflict");
        store.Delete(note.Header.Id, note.Sidecar.Revision);
        File.WriteAllText(store.Safe("Journal", note.Header.Id + ".md"), "external conflict");
        Assert.Throws<RevisionConflictException>(() => store.Restore(note.Header.Id));
        Assert.Equal("external conflict", File.ReadAllText(store.Safe("Journal", note.Header.Id + ".md")));
        Assert.Single(store.ListTrash());
    }

    [Fact] public void CreateSaveReloadAndSearch()
    {
        var store = Store();
        var first = store.Create("2026-10-31", "Thought");
        Assert.Equal(7, first.Header.Id.Version);
        var saved = store.Save(Edit(first, "# 中文\n\nBonjour 👩🏽‍💻\n"));
        Assert.Equal(2, saved.Sidecar.Revision);
        Assert.Equivalent(saved, Store().Load(first.Header.Id));
        Assert.Single(store.List("2026-10-31", "Bonjour"));
        Assert.Empty(store.List("2026-10-30"));
    }
    [Fact] public void MultipleNotesPerDayRemainDistinct()
    {
        var store = Store();
        var one = store.Create("2026-10-31", "Same");
        var two = store.Create("2026-10-31", "Same");
        Assert.NotEqual(one.Header.Id, two.Header.Id);
        Assert.Equal(2, store.List("2026-10-31").Length);
    }
    [Fact] public void NoOpSavePreservesBytes()
    {
        var store = Store(); var note = store.Create("2026-10-31", "Noop");
        var path = store.Safe("Journal", note.Header.Id + ".md");
        var before = File.ReadAllBytes(path);
        var after = store.Save(Edit(note, note.Body));
        Assert.Equal(before, File.ReadAllBytes(path)); Assert.Equal(note.Sidecar.Revision, after.Sidecar.Revision);
    }
    [Fact] public void StaleRevisionCannotOverwriteNewerSave()
    {
        var store = Store(); var note = store.Create("2026-10-31", "Race");
        store.Save(Edit(note, "new"));
        Assert.Throws<RevisionConflictException>(() => store.Save(Edit(note, "old")));
        Assert.Equal("new", store.Load(note.Header.Id).Body);
    }
    [Theory] [InlineData("Staged")] [InlineData("MarkdownReplaced")] [InlineData("SidecarReplaced")]
    [InlineData("HeadReplaced")] [InlineData("IndexCommitting")]
    public void InterruptedSaveRecoversMatchingPair(string stage)
    {
        var note = Store().Create("2026-10-31", "Crash");
        var faulty = Store(point => { if (point == stage) throw new IOException("Simulated process interruption"); });
        Assert.Throws<IOException>(() => faulty.Save(Edit(note, "recover me")));
        var recovered = Store().Load(note.Header.Id);
        Assert.Equal("recover me", recovered.Body); Assert.Equal(2, recovered.Sidecar.Revision);
        Assert.Empty(Directory.EnumerateDirectories(Path.Combine(Root, ".gitpad", "transactions")));
    }
    [Fact] public void RecoveryNeverOverwritesExternalChange()
    {
        var note = Store().Create("2026-10-31", "Crash");
        var faulty = Store(point => { if (point == "Staged") throw new IOException("stop"); });
        Assert.Throws<IOException>(() => faulty.Save(Edit(note, "staged")));
        var path = Path.Combine(Root, "Journal", note.Header.Id + ".md");
        File.AppendAllText(path, "external");
        var recovered = Store();
        Assert.NotEmpty(recovered.RecoveryIssues);
        Assert.Throws<RecoveryRequiredException>(() => recovered.Load(note.Header.Id));
        Assert.EndsWith("external", File.ReadAllText(path));
        Assert.Single(Directory.EnumerateFiles(Path.Combine(Root, ".gitpad", "transactions"), "previous.md", SearchOption.AllDirectories));
    }
    [Fact] public void ExternalMarkdownEditFailsClosed()
    {
        var store = Store(); var note = store.Create("2026-10-31", "External");
        File.AppendAllText(store.Safe("Journal", note.Header.Id + ".md"), "changed externally");
        Assert.Throws<RecoveryRequiredException>(() => store.Load(note.Header.Id));
    }
    [Theory] [InlineData("markdown")] [InlineData("sidecar")] [InlineData("both")]
    public void ReconciliationArchivesAllInputsAndRejectsStalePreview(string mode)
    {
        var store=Store();var note=store.Save(Edit(store.Create("2026-10-31","Recovery"),"original"));
        var markdown=store.Safe("Journal",note.Header.Id+".md");var sidecar=store.Safe(".gitpad","anchors",note.Header.Id+".json");
        if(mode!="sidecar")File.AppendAllText(markdown," external");
        if(mode!="markdown")File.AppendAllText(sidecar," ");
        Assert.Throws<RecoveryRequiredException>(()=>store.Load(note.Header.Id));
        var preview=store.InspectRecovery(note.Header.Id);File.AppendAllText(markdown," newer");
        Assert.Throws<RevisionConflictException>(()=>store.Reconcile(new(note.Header.Id,preview.Fingerprint,preview.Versions[0].Markdown)));
        preview=store.InspectRecovery(note.Header.Id);var chosen=preview.Versions[0].Markdown;
        var restored=store.Reconcile(new(note.Header.Id,preview.Fingerprint,chosen));
        Assert.Equal(Frontmatter.Decode(chosen).Body,restored.Body);Assert.Equal(restored.Body,Store().Load(note.Header.Id).Body);
        var archived=Directory.GetFiles(store.Safe(".gitpad","recovery"),"0.md",SearchOption.AllDirectories);Assert.Single(archived);Assert.Equal(chosen,File.ReadAllText(archived[0]));
    }
    [Fact] public void SidecarChangesDuringInterruptedTransactionCannotBeOverwritten()
    {
        var note=Store().Create("2026-10-31","Conflict");var faulty=Store(point=>{if(point=="Staged")throw new IOException("stop");});
        Assert.Throws<IOException>(()=>faulty.Save(Edit(note,"staged")));
        var path=Path.Combine(Root,".gitpad","anchors",note.Header.Id+".json");File.AppendAllText(path," ");var external=File.ReadAllText(path);
        var recovered=Store();Assert.Equal(external,File.ReadAllText(path));Assert.NotEmpty(recovered.RecoveryIssues);
        var preview=recovered.InspectRecovery(note.Header.Id);Assert.Equal(3,preview.Versions.Length);
        recovered.Reconcile(new(note.Header.Id,preview.Fingerprint,preview.Versions.Single(v=>v.Name.EndsWith("/staged",StringComparison.Ordinal)).Markdown));
        Assert.Equal("staged",Store().Load(note.Header.Id).Body);Assert.NotEmpty(Directory.GetFiles(recovered.Safe(".gitpad","recovery"),"previous.md",SearchOption.AllDirectories));
    }
    [Fact] public void PluginStateIsDurableAndIsolated()
    {
        var store=Store();var id=Guid.CreateVersion7();var data=new PluginData(1,"1.0",new(){["text"]=JsonSerializer.SerializeToElement("中文")},new(){["widget"]=id});
        store.WritePluginData("first-plugin",data);Assert.Null(store.ReadPluginData("second-plugin"));
        var restored=Store().ReadPluginData("first-plugin")!;Assert.Equal(id,restored.ObjectIds["widget"]);Assert.Equal("中文",restored.Values["text"].GetString());
        Assert.Throws<ArgumentException>(()=>store.WritePluginData("../escape",data));
    }
    [Fact] public void IndexCanBeRebuiltAfterDeletion()
    {
        var store = Store(); var note = store.Create("2026-10-31", "Search");
        store.Save(Edit(note, "findability"));
        File.Delete(store.Safe(".gitpad", "index.sqlite"));
        Assert.Single(Store().List(search: "findability"));
    }
    [Fact] public void CorruptIndexIsQuarantinedAndRebuilt()
    {
        var store = Store(); store.Create("2026-10-31", "Kept");
        File.WriteAllText(store.Safe(".gitpad", "index.sqlite"), "not SQLite");
        Assert.Single(Store().List());
        Assert.Single(Directory.EnumerateFiles(Path.Combine(Root, ".gitpad"), "corrupt-index-*.sqlite"));
    }
    [Fact] public void DeleteRetainsRecoverableTrash()
    {
        var store = Store(); var note = store.Create("2026-10-31", "Delete");
        store.Delete(note.Header.Id, note.Sidecar.Revision);
        Assert.Empty(Store().List());
        Assert.Single(Directory.EnumerateFiles(store.Safe(".gitpad", "trash"), "document.md", SearchOption.AllDirectories));
    }
    [Fact] public void RejectsTraversal()
    {
        var store = Store();
        Assert.Throws<UnauthorizedAccessException>(() => store.Safe("..", "outside"));
        Assert.Throws<UnauthorizedAccessException>(() => store.Safe(Path.GetPathRoot(Root)!));
    }
    [Fact] public void CannotAdoptAnExternalNonemptyDirectory()
    {
        Directory.CreateDirectory(Root); File.WriteAllText(Path.Combine(Root, "private.txt"), "keep");
        Assert.Throws<UnauthorizedAccessException>(() => Store());
        Assert.Equal("keep", File.ReadAllText(Path.Combine(Root, "private.txt")));
    }
    [Fact] public void ReparsePointCannotEscapeOrBeCleared()
    {
        var store = Store(); var outside = Path.Combine(parent, "outside"); Directory.CreateDirectory(outside);
        File.WriteAllText(Path.Combine(outside, "private.txt"), "keep");
        var link = Path.Combine(Root, "Assets", "linked");
        if(OperatingSystem.IsWindows())
        {
            // NTFS junctions exercise the same reparse-point rejection without
            // requiring Developer Mode or the symlink privilege on user machines.
            var start=new System.Diagnostics.ProcessStartInfo("cmd.exe"){UseShellExecute=false,CreateNoWindow=true,RedirectStandardOutput=true,RedirectStandardError=true};
            foreach(var argument in new[]{"/d","/c","mklink","/J",link,outside})start.ArgumentList.Add(argument);
            using var process=System.Diagnostics.Process.Start(start)!;process.WaitForExit();Assert.Equal(0,process.ExitCode);
        }
        else Directory.CreateSymbolicLink(link, outside);
        Assert.Throws<UnauthorizedAccessException>(() => store.Safe("Assets", "linked", "private.txt"));
        Assert.Throws<UnauthorizedAccessException>(() => store.PreviewClear(false));
        Assert.Equal("keep", File.ReadAllText(Path.Combine(outside, "private.txt")));
        Directory.Delete(link);
    }
    [Fact] public void ClearRequiresCurrentConfirmationAndNoDirtyState()
    {
        var store = Store(); store.Create("2026-10-31", "Data");
        Assert.Throws<InvalidOperationException>(() => store.PreviewClear(true));
        var preview = store.PreviewClear(false); Assert.Equal(1, preview.Notes);
        Assert.Throws<UnauthorizedAccessException>(() => store.Clear("wrong", false));
        store.Create("2026-10-31", "Changed");
        Assert.Throws<UnauthorizedAccessException>(() => store.Clear(preview.Confirmation, false));
        store.Clear(store.PreviewClear(false).Confirmation, false);
        Assert.Empty(store.List()); Assert.True(File.Exists(Path.Combine(Root, ".gitpad-owned")));
    }
    [Fact] public void TrustedOsBaseStillRejectsLinksInsideOwnedVault()
    {
        Directory.CreateDirectory(parent);
        Assert.Throws<ArgumentException>(()=>new VaultStore(Root,trustedPlatformBase:Root));
        Assert.Throws<ArgumentException>(()=>new VaultStore(Root,trustedPlatformBase:Path.Combine(parent,"elsewhere")));
        var store=new VaultStore(Root,trustedPlatformBase:parent);
        var outside=Path.Combine(parent,"outside-private");Directory.CreateDirectory(outside);
        File.WriteAllText(Path.Combine(outside,"keep.txt"),"untouched");
        var link=Path.Combine(Root,"Assets","linked");
        if(OperatingSystem.IsWindows()){
            var start=new System.Diagnostics.ProcessStartInfo("cmd.exe"){UseShellExecute=false,CreateNoWindow=true,RedirectStandardOutput=true,RedirectStandardError=true};
            foreach(var argument in new[]{"/d","/c","mklink","/J",link,outside})start.ArgumentList.Add(argument);
            using var process=System.Diagnostics.Process.Start(start)!;process.WaitForExit();Assert.Equal(0,process.ExitCode);
        }else Directory.CreateSymbolicLink(link,outside);
        try{
            Assert.Throws<UnauthorizedAccessException>(()=>store.Safe("Assets","linked","keep.txt"));
            Assert.Throws<UnauthorizedAccessException>(()=>store.PreviewClear(false));
            Assert.Equal("untouched",File.ReadAllText(Path.Combine(outside,"keep.txt")));
        }finally{Directory.Delete(link);}
    }
    [Fact] public void PackagedRegistryAndNativeClipboardKeepCapabilitiesNarrow()
    {
        var store=Store();
        var bridge=new Bridge(store,[new("sample-plugin","",["commands"],[])],()=>[137,80,78,71,13,10,26,10,0]);
        JsonElement Call(string method,object parameters)=>JsonDocument.Parse(bridge.Handle(JsonSerializer.Serialize(new{protocolVersion=1,requestId="registry-test",method,@params=parameters}))).RootElement.Clone();
        Assert.Equal(JsonValueKind.Null,Call("plugins.activate",new{pluginId="sample-plugin"}).GetProperty("error").ValueKind);
        Assert.NotEqual(JsonValueKind.Null,Call("plugins.storage.read",new{pluginId="sample-plugin"}).GetProperty("error").ValueKind);
        Assert.NotEqual(JsonValueKind.Null,Call("plugins.invoke",new{pluginId="sample-plugin",method="calendar.query",@params=new{}}).GetProperty("error").ValueKind);
        var image=Call("media.importClipboard",new{});Assert.Equal(JsonValueKind.Null,image.GetProperty("error").ValueKind);
        Assert.StartsWith("../Assets/",image.GetProperty("result").GetString());
        Assert.Single(Directory.GetFiles(store.Safe("Assets")));
    }
    [Theory] [InlineData("ClearStaged")] [InlineData("ClearJournalMoved")] [InlineData("ClearAssetsMoved")] [InlineData("ClearMetadataMoved")]
    public void ConfirmedClearResumesAfterInterruption(string stage)
    {
        Store().Create("2026-10-31","Disposable");var faulty=Store(point=>{if(point==stage)throw new IOException("simulated clear interruption");});
        Assert.Throws<IOException>(()=>faulty.Clear(faulty.PreviewClear(false).Confirmation,false));
        var restarted=Store();Assert.Empty(restarted.List());Assert.Empty(Directory.GetDirectories(Root,".gitpad-clear-*"));Assert.False(File.Exists(Path.Combine(Root,".gitpad-clear.json")));
    }
    [Fact] public void AnchorIdentitiesAndTombstonesRoundTrip()
    {
        var store = Store(); var note = store.Create("2026-10-31", "Anchors");
        var block = new BlockAnchor(Guid.CreateVersion7(), "paragraph", 0, 5);
        var selection = new SelectionAnchor(Guid.CreateVersion7(), block.Id, "hello", "", "", 0, 5);
        var saved = store.Save(Edit(note, "hello", [block], [selection]));
        Assert.Equal(block, Store().Load(note.Header.Id).Sidecar.Blocks.Single());
        Assert.Equal(selection, saved.Sidecar.Selections.Single());
        Assert.Throws<ArgumentException>(() => store.Save(Edit(saved, "x", [block])));
    }
    [Fact] public void MediaReadsRequireExactPathSignatureAndOriginalBytes()
    {
        var store = Store();
        byte[] png = [137,80,78,71,13,10,26,10,1,2,3];
        var path = store.ImportImage("test.png", png);
        Assert.Equal(png, store.ReadImage(path));
        foreach (var invalid in new[] { path + "\n", path + "?a", path + "/../test.png", path.Replace("Assets", "Journal"),
            "https://example.invalid/" + path, "../Assets/%2F" + path, path.ToUpperInvariant() })
            Assert.Throws<UnauthorizedAccessException>(() => store.ReadImage(invalid));
        var file = store.Safe("Assets", Path.GetFileName(path));
        png[^1] = 42;
        File.WriteAllBytes(file, png);
        Assert.Throws<RecoveryRequiredException>(() => store.ReadImage(path));
        Assert.Equal(png, File.ReadAllBytes(file));
        var response = new Bridge(store).Handle(JsonSerializer.Serialize(new
        {
            protocolVersion = 1, requestId = "corrupt", method = "media.read", @params = new { path }
        }));
        using var envelope = JsonDocument.Parse(response);
        Assert.Equal("RecoveryRequired", envelope.RootElement.GetProperty("error").GetProperty("code").GetString());
    }

    [Fact] public void ImagesAreDeduplicatedAndActiveContentRejected()
    {
        var store = Store(); byte[] png = [137,80,78,71,13,10,26,10,0];
        Assert.Equal(store.ImportImage("first.png", png), store.ImportImage("second.png", png));
        Assert.Single(Directory.EnumerateFiles(store.Safe("Assets")));
        Assert.Throws<ArgumentException>(() => store.ImportImage("fake.png", "<svg/>"u8.ToArray()));
    }
    [Fact] public void FrontmatterRetainsUnknownFieldsAndCrLfBody()
    {
        var note = Store().Create("2026-10-31", "Metadata");
        var raw = Frontmatter.Encode(note.Header, "中文\r\n").Replace("schemaVersion:", "custom: keep\nschemaVersion:");
        var decoded = Frontmatter.Decode(raw);
        Assert.Equal("中文\r\n", decoded.Body);
        Assert.Contains("custom: keep", Frontmatter.Encode(decoded.Header, "edited", decoded.Yaml));
    }
    [Theory] [InlineData("2026-02-30")] [InlineData("31/10/2026")] [InlineData("../oops")]
    public void InvalidDatesRejected(string date) => Assert.Throws<ArgumentException>(() => Store().Create(date, "Invalid"));
    [Fact] public void BridgeRejectsUnknownMethodsAndProtocolVersions()
    {
        var bridge = new Bridge(Store());
        foreach (var (version, method, parameters) in new[] { (2, "documents.list", "{}"), (1, "System.IO.Delete", "{}"), (1, "documents.load", "{\"id\":\"../x\"}"), (1, "documents.create", "{\"date\":\"2026-10-31\",\"title\":\"x\",\"extra\":true}") })
        {
            var json = "{\"protocolVersion\":" + version + ",\"requestId\":\"test\",\"method\":\"" + method + "\",\"params\":" + parameters + "}";
            Assert.NotEqual(JsonValueKind.Null, JsonDocument.Parse(bridge.Handle(json)).RootElement.GetProperty("error").ValueKind);
        }
    }
    [Fact] public void NativePickerImportsValidatedFilesAndCancellationHasNoWrites()
    {
        var store=Store();
        string Invoke(Bridge bridge,string method)=>bridge.Handle(JsonSerializer.Serialize(new{protocolVersion=1,requestId="picker",method,@params=new{}}));
        var unavailable=JsonDocument.Parse(Invoke(new Bridge(store),"media.pickImage"));Assert.NotEqual(JsonValueKind.Null,unavailable.RootElement.GetProperty("error").ValueKind);
        var cancel=JsonDocument.Parse(Invoke(new Bridge(store,pickFile:_=>null),"media.pickImage"));Assert.Equal(JsonValueKind.Null,cancel.RootElement.GetProperty("result").ValueKind);Assert.Empty(Directory.GetFiles(store.Safe("Assets")));
        var bridge=new Bridge(store,pickFile:kind=>kind=="image"?new("pixel.png",[137,80,78,71,13,10,26,10,0]):new("fixture.md",System.Text.Encoding.UTF8.GetBytes("中文\r\n")));
        var image=JsonDocument.Parse(Invoke(bridge,"media.pickImage"));Assert.Equal(JsonValueKind.Null,image.RootElement.GetProperty("error").ValueKind);Assert.StartsWith("../Assets/",image.RootElement.GetProperty("result").GetString());
        var markdown=JsonDocument.Parse(Invoke(bridge,"files.pickMarkdown"));Assert.Equal("中文\r\n",markdown.RootElement.GetProperty("result").GetProperty("text").GetString());Assert.Empty(store.List());
        var corrupt=JsonDocument.Parse(Invoke(new Bridge(store,pickFile:_=>new("bad.md",[0xff])),"files.pickMarkdown"));Assert.NotEqual(JsonValueKind.Null,corrupt.RootElement.GetProperty("error").ValueKind);
    }
    [Fact]
    public void MarkdownExportAndCancellationPreserveTheManagedNote()
    {
        var store = Store();
        var note = store.Create("2026-12-03", "Export");
        var managed = store.Safe("Journal", note.Header.Id + ".md");
        var before = File.ReadAllBytes(managed);
        const string text = "# 中文 👩🏽‍💻\r\n\r\n- **Markdown**\r\n";
        string Call(Bridge bridge) => bridge.Handle(JsonSerializer.Serialize(new {
            protocolVersion = 1, requestId = "export", method = "files.saveMarkdown",
            @params = new { filename = "往返.md", text }
        }));
        var destination = Path.Combine(parent, "往返.md");
        var bridge = new Bridge(store, saveMarkdown: (filename, bytes) => {
            Assert.Equal("往返.md", filename);
            MarkdownExport.Write(destination, bytes, store.Root);
            return filename;
        });
        using var response = JsonDocument.Parse(Call(bridge));
        Assert.Equal(JsonValueKind.Null, response.RootElement.GetProperty("error").ValueKind);
        Assert.Equal("往返.md", response.RootElement.GetProperty("result").GetString());
        Assert.Equal(System.Text.Encoding.UTF8.GetBytes(text), File.ReadAllBytes(destination));
        using var cancelled = JsonDocument.Parse(Call(new Bridge(store, saveMarkdown: (_, _) => null)));
        Assert.Equal(JsonValueKind.Null, cancelled.RootElement.GetProperty("result").ValueKind);
        Assert.Equal(before, File.ReadAllBytes(managed));
        Assert.Equal(1, store.Load(note.Header.Id).Sidecar.Revision);
        Assert.Equal(text, File.ReadAllText(destination));
    }

    [Fact]
    public void MarkdownExportRejectsManagedPathsAndPreservesAnExistingFileOnFailure()
    {
        var store = Store();
        var note = store.Create("2026-12-03", "Protected");
        var managed = store.Safe("Journal", note.Header.Id + ".md");
        var before = File.ReadAllBytes(managed);
        Assert.Throws<UnauthorizedAccessException>(() => MarkdownExport.Write(managed, [1, 2], store.Root));
        Assert.Equal(before, File.ReadAllBytes(managed));
        var destination = Path.Combine(parent, "existing.md");
        File.WriteAllText(destination, "previous");
        if (OperatingSystem.IsWindows())
        {
            using var locked = new FileStream(destination, FileMode.Open, FileAccess.Read, FileShare.None);
            var failure = Record.Exception(() => MarkdownExport.Write(destination, [1, 2], store.Root));
            Assert.True(failure is IOException or UnauthorizedAccessException);
        }
        Assert.Equal("previous", File.ReadAllText(destination));
        var blocked = Path.Combine(parent, "directory.md");
        Directory.CreateDirectory(blocked);
        var blockedFailure = Record.Exception(() => MarkdownExport.Write(blocked, [1, 2], store.Root));
        Assert.True(blockedFailure is IOException or UnauthorizedAccessException);
        Assert.Empty(Directory.GetFiles(parent, ".gitpad-export-*.tmp"));
        MarkdownExport.Write(destination, System.Text.Encoding.UTF8.GetBytes("replacement"), store.Root);
        Assert.Equal("replacement", File.ReadAllText(destination));
    }

    [Theory]
    [InlineData("../outside.md")]
    [InlineData("nested\\outside.md")]
    [InlineData("not-markdown.txt")]
    [InlineData("")]
    public void MarkdownExportRejectsInvalidSuggestedNamesBeforeShowingThePicker(string filename)
    {
        var invoked = false;
        var bridge = new Bridge(Store(), saveMarkdown: (_, _) => { invoked = true; return null; });
        using var response = JsonDocument.Parse(bridge.Handle(JsonSerializer.Serialize(new {
            protocolVersion = 1, requestId = "export", method = "files.saveMarkdown",
            @params = new { filename, text = "body" }
        })));
        Assert.NotEqual(JsonValueKind.Null, response.RootElement.GetProperty("error").ValueKind);
        Assert.False(invoked);
    }

    [Fact] public void BridgeCreateAndDirtyClearProtection()
    {
        var bridge = new Bridge(Store());
        string Call(string method, string p) => bridge.Handle("{\"protocolVersion\":1,\"requestId\":\"a\",\"method\":\"" + method + "\",\"params\":" + p + "}");
        Assert.Equal(JsonValueKind.Null, JsonDocument.Parse(Call("documents.create", "{\"date\":\"2026-10-31\",\"title\":\"Bridge\"}")).RootElement.GetProperty("error").ValueKind);
        Call("documents.dirty", "true");
        Assert.True(bridge.HasUnsavedChanges);
        Assert.NotEqual(JsonValueKind.Null, JsonDocument.Parse(Call("app.previewClear", "{}")).RootElement.GetProperty("error").ValueKind);
        Assert.Contains("NotConfigured", Call("git.status", "{}"));
    }
    [Fact] public void RestoreRpcExplainsIdentityConflictAndRetainsBothSourcePairs()
    {
        var store = Store();
        var note = store.Create("2026-11-05", "Restore conflict RPC");
        var markdown = File.ReadAllBytes(store.Safe("Journal", note.Header.Id + ".md"));
        var sidecar = File.ReadAllBytes(store.Safe(".gitpad", "anchors", note.Header.Id + ".json"));
        store.Delete(note.Header.Id, note.Sidecar.Revision);
        File.WriteAllBytes(store.Safe("Journal", note.Header.Id + ".md"), markdown);
        File.WriteAllBytes(store.Safe(".gitpad", "anchors", note.Header.Id + ".json"), sidecar);
        var response = new Bridge(store).Handle(JsonSerializer.Serialize(new {
            protocolVersion = 1, requestId = "restore-conflict", method = "documents.restore", @params = new { id = note.Header.Id }
        }));
        using var parsed = JsonDocument.Parse(response);
        var error = parsed.RootElement.GetProperty("error");
        Assert.Equal("Conflict", error.GetProperty("code").GetString());
        Assert.Contains("active vault", error.GetProperty("message").GetString());
        Assert.Contains("Both versions were retained", error.GetProperty("message").GetString());
        Assert.DoesNotContain(Root, response);
        Assert.Equal(markdown, File.ReadAllBytes(store.Safe("Journal", note.Header.Id + ".md")));
        Assert.Equal(sidecar, File.ReadAllBytes(store.Safe(".gitpad", "anchors", note.Header.Id + ".json")));
        Assert.Equal(markdown, File.ReadAllBytes(store.Safe(".gitpad", "trash", note.Header.Id.ToString(), "document.md")));
        Assert.Equal(sidecar, File.ReadAllBytes(store.Safe(".gitpad", "trash", note.Header.Id.ToString(), "sidecar.json")));
        Assert.Single(store.ListTrash());
    }
    [Fact] public void TrashRpcRejectsDirtyAndStaleDeletesAndKeepsDuplicateRequestsSafe()
    {
        var store = Store();
        var first = store.Create("2026-11-05", "RPC recovery 中文");
        var block = new BlockAnchor(Guid.CreateVersion7(), "paragraph", 0, 5);
        var note = store.Save(Edit(first, "hello", [block]));
        var markdown = File.ReadAllBytes(store.Safe("Journal", note.Header.Id + ".md"));
        var sidecar = File.ReadAllBytes(store.Safe(".gitpad", "anchors", note.Header.Id + ".json"));
        var bridge = new Bridge(store);
        JsonElement Call(string method, object parameters)
        {
            using var response = JsonDocument.Parse(bridge.Handle(JsonSerializer.Serialize(new {
                protocolVersion = 1, requestId = Guid.NewGuid().ToString(), method, @params = parameters
            })));
            return response.RootElement.Clone();
        }
        Call("documents.dirty", true);
        var dirty = Call("documents.delete", new { id = note.Header.Id, revision = note.Sidecar.Revision });
        Assert.Equal("InvalidRequest", dirty.GetProperty("error").GetProperty("code").GetString());
        Assert.Single(store.List()); Assert.Empty(store.ListTrash());
        Call("documents.dirty", false);
        var stale = Call("documents.delete", new { id = note.Header.Id, revision = first.Sidecar.Revision });
        Assert.Equal("Conflict", stale.GetProperty("error").GetProperty("code").GetString());
        Assert.Equal(markdown, File.ReadAllBytes(store.Safe("Journal", note.Header.Id + ".md")));
        Assert.Equal(JsonValueKind.Null, Call("documents.delete", new { id = note.Header.Id, revision = note.Sidecar.Revision }).GetProperty("error").ValueKind);
        var duplicate = Call("documents.delete", new { id = note.Header.Id, revision = note.Sidecar.Revision });
        Assert.NotEqual(JsonValueKind.Null, duplicate.GetProperty("error").ValueKind);
        Assert.Empty(store.List());
        Assert.Single(Call("documents.trash", new { }).GetProperty("result").EnumerateArray());
        Assert.Equal(markdown, File.ReadAllBytes(store.Safe(".gitpad", "trash", note.Header.Id.ToString(), "document.md")));
        Assert.Equal(sidecar, File.ReadAllBytes(store.Safe(".gitpad", "trash", note.Header.Id.ToString(), "sidecar.json")));
        foreach (var attempt in new[] { 1, 2 })
            Assert.Equal(JsonValueKind.Null, Call("documents.restore", new { id = note.Header.Id }).GetProperty("error").ValueKind);
        Assert.Equal(markdown, File.ReadAllBytes(store.Safe("Journal", note.Header.Id + ".md")));
        Assert.Equal(sidecar, File.ReadAllBytes(store.Safe(".gitpad", "anchors", note.Header.Id + ".json")));
        Assert.Equivalent(note, Store().Load(note.Header.Id));
        Assert.Empty(store.ListTrash());
    }
    [Fact] public void LinksAreStrictAndVersion7()
    {
        var doc = Guid.CreateVersion7(); var block = Guid.CreateVersion7();
        Assert.Equal(block, Identity.ParseLink($"gitpadplus://note/{doc}?block={block}").BlockId);
        Assert.Throws<ArgumentException>(() => Identity.ParseLink($"gitpadplus://note/{doc}?block={block}&selection={Guid.CreateVersion7()}"));
        Assert.Throws<ArgumentException>(() => Identity.ParseLink($"gitpadplus://note/{Guid.NewGuid()}"));
        Assert.Throws<ArgumentException>(() => Identity.ParseLink($"gitpadplus://note/{doc}/"));
        Assert.Throws<ArgumentException>(() => Identity.ParseLink($"gitpadplus://note/{doc:N}"));
    }
    [Fact] public void UnpackagedActivationExtractsOnlyAValidatedNoteArgument()
    {
        var link=$"gitpadplus://note/{Guid.CreateVersion7()}?block={Guid.CreateVersion7()}";
        Assert.Equal(link,Identity.LinkFromActivationArguments(link));
        Assert.Equal(link,Identity.LinkFromActivationArguments("\"C:\\Program Files\\GitPad+\\GitPadPlus.App.exe\" \""+link+"\""));
        Assert.Null(Identity.LinkFromActivationArguments("prefix-"+link));
        Assert.Null(Identity.LinkFromActivationArguments("gitpadplus://note/"+Guid.NewGuid()));
        Assert.Null(Identity.LinkFromActivationArguments(null));
    }
    [Fact] public void CalendarCountsProjectOnlyAuthorizedDaysAndKeepTheOriginalQuery()
    {
        var store = Store();
        store.Create("2026-01-02","private title");
        store.Create("2026-01-02","same date");
        store.Create("2026-02-12","another date");
        var bridge = new Bridge(store);
        JsonElement Call(string method, object parameters) =>
            JsonSerializer.Deserialize<JsonElement>(bridge.Handle(JsonSerializer.Serialize(
                new { protocolVersion = 1, requestId = "counts", method, @params = parameters })));
        const string pluginId = "official-calendar-stats";
        JsonElement Query(object args) => Call("plugins.invoke", new { pluginId, method = "calendar.query", @params = args });
        var all = new { countsOnly = true };
        Assert.Equal("Forbidden", Query(all).GetProperty("error").GetProperty("code").GetString());
        Assert.Equal(JsonValueKind.Null, Call("plugins.activate", new { pluginId }).GetProperty("error").ValueKind);
        var counts = Query(all).GetProperty("result");
        Assert.Equal(2, counts.GetArrayLength());
        Assert.Equal("2026-01-02",counts[0].GetProperty("date").GetString());
        Assert.Equal(2,counts[0].GetProperty("count").GetInt32());
        Assert.Equal(1,counts[1].GetProperty("count").GetInt32());
        Assert.All(counts.EnumerateArray(), row => Assert.Equal(2,row.EnumerateObject().Count()));
        Assert.Equal(0,Query(new { countsOnly = true, date = "2026-01-03" }).GetProperty("result").GetArrayLength());
        Assert.Equal(1,Query(new { countsOnly = true, date = "2026-01-02" }).GetProperty("result").GetArrayLength());
        Assert.NotEqual(JsonValueKind.Null,Query(new { countsOnly = true, date = "invalid" }).GetProperty("error").ValueKind);
        Assert.NotEqual(JsonValueKind.Null,Query(new { countsOnly = true, search = "x" }).GetProperty("error").ValueKind);
        var previous = Query(new { }).GetProperty("result");
        Assert.Equal(3,previous.GetArrayLength());
        Assert.Contains(previous.EnumerateArray(),row => row.GetProperty("title").GetString()=="private title");
        Call("plugins.deactivate", new { pluginId });
        Assert.Equal("Forbidden", Query(all).GetProperty("error").GetProperty("code").GetString());
    }

    [Fact] public void NativeCoreEnforcesPackagedPluginCapabilities()
    {
        var bridge = new Bridge(Store());
        string Call(string method, object parameters) => bridge.Handle(JsonSerializer.Serialize(new { protocolVersion = 1, requestId = "plugin", method, @params = parameters }));
        bool Failed(string response) => JsonDocument.Parse(response).RootElement.GetProperty("error").ValueKind != JsonValueKind.Null;
        Assert.True(Failed(Call("plugins.invoke", new { pluginId = "official-calendar-stats", method = "calendar.query", @params = new { } })));
        Assert.False(Failed(Call("plugins.activate", new { pluginId = "official-calendar-stats" })));
        Assert.False(Failed(Call("plugins.invoke", new { pluginId = "official-calendar-stats", method = "calendar.query", @params = new { } })));
        Assert.True(Failed(Call("plugins.invoke", new { pluginId = "official-calendar-stats", method = "app.clearLocalData", @params = new { confirmation = "forged" } })));
        Call("plugins.deactivate", new { pluginId = "official-calendar-stats" });
        Assert.True(Failed(Call("plugins.invoke", new { pluginId = "official-calendar-stats", method = "calendar.query", @params = new { } })));
    }
    [Fact] public void BridgeRejectsMissingAndNullRequiredFields()
    {
        var bridge = new Bridge(Store());
        foreach (var parameters in new[] { "{}", "{\"date\":\"2026-10-31\",\"title\":null}" })
        {
            var result = bridge.Handle("{\"protocolVersion\":1,\"requestId\":\"bad\",\"method\":\"documents.create\",\"params\":" + parameters + "}");
            Assert.NotEqual(JsonValueKind.Null, JsonDocument.Parse(result).RootElement.GetProperty("error").ValueKind);
        }
    }
    [Fact] public void AnchorResolverUsesUtf16AndRefusesDuplicateQuoteJumps()
    {
        var anchor = new SelectionAnchor(Guid.CreateVersion7(), Guid.CreateVersion7(), "same", "", "", 0, 4);
        Assert.Equal("ambiguous", AnchorEngine.Resolve(anchor, "same same").State);
        Assert.Equal(2, AnchorEngine.Resolve(anchor, "😀same").Start);
        Assert.Equal("missing", AnchorEngine.Resolve(anchor, "gone").State);
        var contextual = anchor with { Prefix = "left ", Suffix = " right" };
        Assert.Equal(10, AnchorEngine.Resolve(contextual, "same left same right").Start);
        Assert.Equal("ambiguous", AnchorEngine.Resolve(contextual, "unrelated same elsewhere").State);
    }
    [Fact] public void InvalidNoteDoesNotPreventReadingOtherNotes()
    {
        var store = Store(); var good = store.Create("2026-10-31", "Good"); var broken = store.Create("2026-10-31", "Broken");
        File.WriteAllText(store.Safe("Journal", broken.Header.Id + ".md"), "---\nmalformed: [\n---\n");
        var reopened = Store(); Assert.Equal(good.Header.Id, Assert.Single(reopened.List()).Id); Assert.NotEmpty(reopened.RecoveryIssues);
        Assert.Throws<RecoveryRequiredException>(() => reopened.Load(broken.Header.Id));
    }
    [Fact] public void WorkspaceRestoresAndRejectsLateStateUpdates()
    {
        var store = Store(); var id = store.Create("2026-10-31", "Workspace").Header.Id;
        store.SetWorkspace(new([id], id, 2)); store.SetWorkspace(new([], null, 1));
        var restored = Store().GetWorkspace(); Assert.Equal(id, Assert.Single(restored.Tabs)); Assert.Equal(id, restored.ActiveId);
        Assert.Throws<ArgumentException>(() => store.SetWorkspace(new([], id, 3)));
    }
    [Fact] public void IncrementalIndexKeepsUnchangedNotesAndFlagsExternalMarkdownEdit()
    {
        var store = Store();
        var stable = store.Create("2026-10-31", "Stable");
        var edited = store.Create("2026-10-31", "Edited");
        Assert.Equal(2, Store().List().Length);
        File.AppendAllText(store.Safe("Journal", edited.Header.Id + ".md"), " external");
        var reopened = Store();
        Assert.Equal(stable.Header.Id, Assert.Single(reopened.List()).Id);
        Assert.Contains(reopened.RecoveryIssues, issue => issue.DocumentId == edited.Header.Id && issue.Code == "MetadataMismatch");
        Assert.Equal("Stable", reopened.Load(stable.Header.Id).Header.Title);
        Assert.Throws<RecoveryRequiredException>(() => reopened.Load(edited.Header.Id));
    }
    [Fact] public void IncrementalIndexDetectsLengthPreservingExternalEdit()
    {
        var store = Store(); var note = store.Create("2026-10-31", "Same");
        var path = store.Safe("Journal", note.Header.Id + ".md");
        var text = File.ReadAllText(path); var replaced = text.Replace("Same", "SAME");
        Assert.Equal(text.Length, replaced.Length);
        File.WriteAllText(path, replaced);
        var reopened = Store();
        Assert.Contains(reopened.RecoveryIssues, issue => issue.DocumentId == note.Header.Id && issue.Code == "MetadataMismatch");
        Assert.Throws<RecoveryRequiredException>(() => reopened.Load(note.Header.Id));
    }
    [Fact] public void IncrementalIndexDetectsExternalEditWithBackdatedTimestamp()
    {
        var store = Store(); var note = store.Create("2026-10-31", "Backdated");
        var path = store.Safe("Journal", note.Header.Id + ".md");
        File.AppendAllText(path, " external");
        File.SetLastWriteTimeUtc(path, DateTime.UtcNow.AddDays(-30));
        var reopened = Store();
        Assert.Contains(reopened.RecoveryIssues, issue => issue.DocumentId == note.Header.Id && issue.Code == "MetadataMismatch");
        Assert.Throws<RecoveryRequiredException>(() => reopened.Load(note.Header.Id));
    }
    [Fact] public void IncrementalIndexFlagsExternalSidecarEdit()
    {
        var store = Store(); var note = store.Create("2026-10-31", "Sidecar");
        File.AppendAllText(store.Safe(".gitpad", "anchors", note.Header.Id + ".json"), " ");
        var reopened = Store();
        Assert.Empty(reopened.List());
        Assert.Contains(reopened.RecoveryIssues, issue => issue.DocumentId == note.Header.Id);
        Assert.Throws<RecoveryRequiredException>(() => reopened.Load(note.Header.Id));
    }
    [Fact] public void IncrementalIndexDropsRowsForFilesRemovedOutsideTrash()
    {
        var store = Store();
        var kept = store.Create("2026-10-31", "Kept"); var removed = store.Create("2026-10-31", "Gone");
        Assert.Single(store.List("2026-10-31", "Gone"));
        File.Delete(store.Safe("Journal", removed.Header.Id + ".md"));
        var reopened = Store();
        Assert.Equal(kept.Header.Id, Assert.Single(reopened.List()).Id);
        Assert.Empty(reopened.List("2026-10-31", "Gone"));
        Assert.Equal(kept.Header.Id, Assert.Single(reopened.List("2026-10-31", "Kept")).Id);
    }
    [Fact] public void RefreshWithoutChangesIsIdempotentAndDoesNotDuplicateIssues()
    {
        var store = Store(); var good = store.Create("2026-10-31", "Good");
        File.WriteAllText(store.Safe("Journal", "not-a-guid.md"), "unrelated");
        store.RefreshIndex(); var first = store.RecoveryIssues.Count; store.RefreshIndex();
        Assert.Equal(first, store.RecoveryIssues.Count);
        Assert.Equal(good.Header.Id, Assert.Single(store.List()).Id);
    }
    [Fact] public void IndexFromEarlierReleaseWithoutFileStampsIsRebuilt()
    {
        var store = Store(); var note = store.Create("2026-10-31", "Legacy");
        using (var connection = new Microsoft.Data.Sqlite.SqliteConnection("Data Source=" + store.Safe(".gitpad", "index.sqlite") + ";Pooling=False"))
        {
            connection.Open();
            using var command = connection.CreateCommand();
            command.CommandText = "DROP TABLE files;";
            command.ExecuteNonQuery();
        }
        var reopened = Store();
        Assert.Equal(note.Header.Id, Assert.Single(reopened.List()).Id);
        Assert.Empty(reopened.RecoveryIssues);
    }
    [Fact] public void ManualVerificationFindsExternalEditsEvenWithSpoofedStamps()
    {
        var store = Store();
        var note = store.Create("2026-03-01", "Alpha");
        var path = store.Safe("Journal", note.Header.Id + ".md");
        var stamp = File.GetLastWriteTimeUtc(path);
        File.WriteAllText(path, File.ReadAllText(path).Replace("Alpha", "Bravo"));
        File.SetLastWriteTimeUtc(path, stamp);
        Assert.Throws<RecoveryRequiredException>(() => store.Load(note.Header.Id));
        store.RefreshIndex(verifyContents: true);
        Assert.Empty(store.List());
        Assert.Equal(note.Header.Id, Assert.Single(store.RecoveryIssues).DocumentId);
        Assert.Contains("Bravo", File.ReadAllText(path));
    }

    [Fact] public void KeysetPagesRespectTiesSearchUnicodeAndInclusiveDateRange()
    {
        var store = Store();
        foreach (var day in new[] { "2026-02-28", "2026-03-01", "2026-03-01", "2026-03-01", "2026-03-02", "2026-04-01" })
            store.Create(day, "中文 日本語 한국어");
        var expected = store.List().Where(note => note.Date.StartsWith("2026-03", StringComparison.Ordinal)).Select(n => n.Id).ToArray();
        Assert.Equal([new DayCount("2026-03-01", 3), new DayCount("2026-03-02", 1)], store.Month("2026-03"));
        foreach (var term in new[] { "中文", "日本語", "한국어", null })
        {
            var page = new PageQuery(2, "2026-03-01", "2026-03-02", term);
            var first = store.Page(page);
            Assert.Equal(2, first.Length);
            var second = store.Page(page with { After = new(first[^1].Date, first[^1].Id) });
            Assert.Equal(expected, first.Concat(second).Select(n => n.Id));
            Assert.Empty(store.Page(page with { After = new(second[^1].Date, second[^1].Id) }));
        }
        Assert.Throws<ArgumentException>(() => store.Page(new(501)));
        Assert.Throws<ArgumentException>(() => store.Page(new(1, "2025-02-29")));
        Assert.Throws<ArgumentException>(() => store.Month("2026-13"));
        Assert.Empty(store.Page(new(2, Search: "\" OR banana")));
        var bridge = new Bridge(store);
        var result = bridge.Handle("""{"protocolVersion":1,"requestId":"p","method":"documents.page","params":{"limit":1}}""");
        using var envelope = JsonDocument.Parse(result);
        Assert.Equal(1, envelope.RootElement.GetProperty("result").GetArrayLength());
    }

    [Fact] public void SearchTracksReplacementsTrashRestoreAndOldRowNumbering()
    {
        var store = Store();
        var first = store.Create("2026-03-01", "Before");
        var second = store.Create("2026-03-02", "Unaffected");
        var edit = store.Save(Edit(first, "Delta") with { Title = "After" });
        Assert.Empty(store.List(search: "Before"));
        Assert.Equal(first.Header.Id, Assert.Single(store.List(search: "After")).Id);
        store.Delete(first.Header.Id, edit.Sidecar.Revision);
        Assert.Empty(store.List(search: "Delta"));
        store.Restore(first.Header.Id);
        using (var connection = new Microsoft.Data.Sqlite.SqliteConnection("Data Source=" + store.Safe(".gitpad", "index.sqlite") + ";Pooling=False"))
        {
            connection.Open();
            using var command = connection.CreateCommand();
            command.CommandText = "UPDATE search SET rowid=rowid+20;";
            command.ExecuteNonQuery();
            command.CommandText = "EXPLAIN QUERY PLAN SELECT id,date,title,tags FROM notes WHERE date >= '2026-01-01' AND date <= '2026-03-31' ORDER BY date DESC,id LIMIT 100";
            using var plan = command.ExecuteReader();
            Assert.True(plan.Read());
            Assert.Contains("notes_date_id", plan.GetString(3));
        }
        var reopened = Store();
        Assert.Equal(first.Header.Id, Assert.Single(reopened.List(search: "Delta")).Id);
        Assert.Equal(second.Header.Id, Assert.Single(reopened.List(search: "Unaffected")).Id);
        reopened.RebuildIndex();
        Assert.Equal(2, reopened.List().Length);
    }

    [Fact] public void NoOpWithDeserializedPathsAndAliasesKeepsRevisionAndStillVerifiesThePair()
    {
        var store = Store();
        var note = store.Create("2026-03-01", "Anchors");
        var block = new BlockAnchor(Guid.CreateVersion7(), "paragraph", 0, 2, Aliases: [Guid.CreateVersion7()], Path: [0]);
        var saved = store.Save(Edit(note, "文档", [block]));
        var checkedStore = Store(_ => throw new InvalidOperationException("No-op must not stage anything."));
        Assert.Equal(saved.Sidecar.Revision, checkedStore.Save(Edit(saved, "文档", [block])).Sidecar.Revision);
        File.AppendAllText(store.Safe(".gitpad", "anchors", note.Header.Id + ".json"), " ");
        Assert.Throws<RecoveryRequiredException>(() => checkedStore.Save(Edit(saved, "文档", [block])));
    }

    [Fact] public void ExternalSidecarRaceDuringStagingRetainsAllCopies()
    {
        var store = Store();
        var note = store.Create("2026-03-01", "Conflict");
        var path = store.Safe(".gitpad", "anchors", note.Header.Id + ".json");
        var external = File.ReadAllText(path) + " ";
        var raced = Store(point => { if (point == "Staged") File.WriteAllText(path, external); });
        Assert.Throws<RecoveryRequiredException>(() => raced.Save(Edit(note, "user edits")));
        Assert.Equal(external, File.ReadAllText(path));
        var stage = Assert.Single(Directory.EnumerateDirectories(store.Safe(".gitpad", "transactions")));
        Assert.Contains("user edits", File.ReadAllText(Path.Combine(stage, "new.md")));
    }
}
