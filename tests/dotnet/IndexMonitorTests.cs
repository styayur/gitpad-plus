// SPDX-License-Identifier: AGPL-3.0-only
using GitPadPlus.Core;
using Xunit;

namespace GitPadPlus.Tests;

public sealed class IndexMonitorTests : IDisposable
{
    private readonly string root = Path.Combine(Path.GetTempPath(), "gitpad-index-monitor-" + Guid.NewGuid().ToString("N"));
    public void Dispose() { if (Directory.Exists(root)) Directory.Delete(root, true); }

    [Fact] public async Task LargeWorkspaceCanOpenBeforeItsFirstIndexAndIncompleteWorkResumes()
    {
        var store = new VaultStore(root);
        var ids = Enumerable.Range(0,513).Select(_ => Guid.CreateVersion7()).ToArray();
        const string body = "中文 fixture";
        foreach (var id in ids)
        {
            var markdown = Frontmatter.Encode(new(1,id,"2026-01-01","Entry",[],DateTimeOffset.UnixEpoch,DateTimeOffset.UnixEpoch),body);
            File.WriteAllText(store.Safe("Journal",id+".md"), markdown);
            var meta = new Sidecar(1,id,1,Identity.Hash(markdown),[],[]);
            File.WriteAllText(store.Safe(".gitpad","anchors",id+".json"),System.Text.Json.JsonSerializer.Serialize(meta,DataJson.Default.Sidecar));
        }
        store.SetWorkspace(new(ids[..8],ids[0],1,ids[1]));
        var opening = VaultStore.OpenMonitored(root);
        Assert.Equal(8,opening.List().Length);
        Assert.Equal(body,opening.Load(ids[1]).Body);
        // Simulate exiting after restoration, before the first background scan.
        var resumed = VaultStore.OpenMonitored(root);
        var complete = new TaskCompletionSource(TaskCreationOptions.RunContinuationsAsynchronously);
        await using var monitor = new VaultStore.IndexMonitor(resumed,(state,done,total,changed) =>
        {
            if (state == "ready" && done == ids.Length && done == total) complete.TrySetResult();
        });
        await complete.Task.WaitAsync(TimeSpan.FromSeconds(60));
        Assert.Empty(resumed.CurrentIssues());
        Assert.Equal(ids.Length,resumed.List(search:"中文").Length);
    }

    [Fact] public async Task InitialVerificationAndOverflowRepairSpoofedStampsWithoutTouchingSource()
    {
        var store = new VaultStore(root);
        var note = store.Create("2026-01-01", "Alpha");
        var id = note.Header.Id;
        var file = store.Safe("Journal", id + ".md");
        var original = File.ReadAllText(file);
        var time = File.GetLastWriteTimeUtc(file);
        File.WriteAllText(file, original.Replace("Alpha","Bravo"));
        File.SetLastWriteTimeUtc(file,time);
        var first = new TaskCompletionSource(TaskCreationOptions.RunContinuationsAsynchronously);
        var second = new TaskCompletionSource(TaskCreationOptions.RunContinuationsAsynchronously);
        await using var monitor = new VaultStore.IndexMonitor(store,(phase,count,total,changed) =>
        {
            if (!changed) return;
            if (store.CurrentIssues().Length != 0) first.TrySetResult();
            else second.TrySetResult();
        },capacity:1);
        await first.Task.WaitAsync(TimeSpan.FromSeconds(15));
        Assert.Empty(store.List());
        Assert.Contains("Bravo",File.ReadAllText(file));
        File.WriteAllText(file,original);
        File.SetLastWriteTimeUtc(file,time);
        monitor.Invalidate(Guid.CreateVersion7());
        monitor.Invalidate(Guid.CreateVersion7());
        await second.Task.WaitAsync(TimeSpan.FromSeconds(15));
        Assert.Empty(store.CurrentIssues());
        Assert.Equal(id,Assert.Single(store.List(search:"Alpha")).Id);
    }

    [Fact] public async Task ConfirmedClearReleasesWatchHandlesAndObservesNewDirectories()
    {
        var store = new VaultStore(root);
        store.Create("2026-01-01", "Old");
        var ready = new SemaphoreSlim(0);
        var changed = new TaskCompletionSource(TaskCreationOptions.RunContinuationsAsynchronously);
        await using var monitor = new VaultStore.IndexMonitor(store,(phase,count,total,updated) =>
        {
            if (phase == "ready") ready.Release();
            if (updated) changed.TrySetResult();
        });
        Assert.True(await ready.WaitAsync(TimeSpan.FromSeconds(15)));
        store.Clear(store.PreviewClear(false).Confirmation, false);
        Assert.False(store.ClearPending);
        Assert.Empty(store.List());
        Assert.True(await ready.WaitAsync(TimeSpan.FromSeconds(15)));
        var note = store.Create("2026-01-02","New");
        File.Delete(store.Safe("Journal",note.Header.Id+".md"));
        await changed.Task.WaitAsync(TimeSpan.FromSeconds(15));
        Assert.Empty(store.List());
    }

    [Fact] public async Task WatcherRemovesAnExternallyDeletedPairWithoutAManualRefresh()
    {
        var store = new VaultStore(root);
        var note = store.Create("2026-01-01","External");
        var stable = store.Create("2026-01-01","Kept");
        var ready = new TaskCompletionSource(TaskCreationOptions.RunContinuationsAsynchronously);
        var changed = new TaskCompletionSource(TaskCreationOptions.RunContinuationsAsynchronously);
        await using var monitor = new VaultStore.IndexMonitor(store,(phase,count,total,updated) =>
        {
            if (phase == "ready") ready.TrySetResult();
            if (updated) changed.TrySetResult();
        });
        await ready.Task.WaitAsync(TimeSpan.FromSeconds(15));
        File.Delete(store.Safe("Journal",note.Header.Id+".md"));
        await changed.Task.WaitAsync(TimeSpan.FromSeconds(15));
        Assert.Equal(stable.Header.Id,Assert.Single(store.List()).Id);
        Assert.Empty(store.List(search:"External"));
    }
}
