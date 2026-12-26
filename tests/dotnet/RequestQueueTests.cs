// SPDX-License-Identifier: AGPL-3.0-only
using System.Text.Json;
using GitPadPlus.Core;
using Xunit;

namespace GitPadPlus.Tests;

public sealed class RequestQueueTests
{
    private static string Request(string method, string id = "a") =>
        JsonSerializer.Serialize(new { protocolVersion=1, requestId=id, method, @params = new {} });
    private static TaskCompletionSource Signal() => new(TaskCreationOptions.RunContinuationsAsynchronously);

    [Fact] public async Task OverlapsTwoReadsButNeverCrossesAWriteOrGlobalBarrier()
    {
        var queue = new RequestQueue();
        var release = Signal();
        int readers = 0, order = 0;
        async Task<string> Read(string lane)
        {
            Interlocked.Increment(ref readers);
            await release.Task;
            Interlocked.Decrement(ref readers);
            return lane;
        }
        var a = queue.RunAsync(Request("documents.load"), Read);
        var b = queue.RunAsync(Request("calendar.month"), Read);
        var c = queue.RunAsync(Request("documents.page"), Read);
        Assert.Equal(2, Volatile.Read(ref readers));
        Assert.False(c.IsCompleted);
        Task<string> Ordered(string method, int sequence) => queue.RunAsync(Request(method), lane =>
        {
            Assert.Equal(0, Volatile.Read(ref readers));
            Assert.Equal(sequence, Interlocked.Increment(ref order));
            return Task.FromResult(lane);
        });
        var save = Ordered("documents.save",1);
        var second = Ordered("documents.save",2);
        var maintenance = Ordered("app.clearLocalData",3);
        var last = Ordered("documents.load",4);
        Assert.Equal(0, Volatile.Read(ref order));
        release.SetResult();
        await Task.WhenAll(a,b,c,save,second,maintenance,last).WaitAsync(TimeSpan.FromSeconds(10));
        Assert.Equal("Write", await save);
        Assert.Equal("Maintenance", await maintenance);
        Assert.Equal("Interactive", await last);
    }

    [Fact] public async Task SupersedesOnlyQueuedSearchAndNeverAcrossAWrite()
    {
        var queue = new RequestQueue();
        var release = Signal();
        var blocked = queue.RunAsync(Request("plugins.invoke"), async lane => {await release.Task; return lane;});
        var old = queue.RunAsync(Request("documents.search","old"), _ => throw new InvalidOperationException("Superseded search ran"));
        var current = queue.RunAsync(Request("documents.search","new"), Task.FromResult);
        var save = queue.RunAsync(Request("documents.save"), Task.FromResult);
        var next = queue.RunAsync(Request("documents.search","later"), Task.FromResult);
        using var reply = JsonDocument.Parse(await old.WaitAsync(TimeSpan.FromSeconds(3)));
        Assert.Equal("old",reply.RootElement.GetProperty("requestId").GetString());
        Assert.Equal("Superseded",reply.RootElement.GetProperty("error").GetProperty("code").GetString());
        Assert.False(current.IsCompleted);
        release.SetResult();
        Assert.Equal(["Plugin","Search","Write","Search"], await Task.WhenAll(blocked,current,save,next).WaitAsync(TimeSpan.FromSeconds(10)));
    }

    [Fact] public async Task FailedRequestsReleaseTheQueueAndInteractiveWorkGetsABoundedLead()
    {
        var queue = new RequestQueue();
        var release = Signal();
        var blocker = queue.RunAsync("malformed",async _ => {await release.Task; throw new IOException("fault");});
        var interactiveGate = Signal();
        var resourceGate = Signal();
        var first = queue.RunAsync(Request("media.read"), async lane=>{await resourceGate.Task;return lane;});
        var second = queue.RunAsync(Request("media.read"), async lane=>{await resourceGate.Task;return lane;});
        var read = queue.RunAsync(Request("documents.load"), async lane=>{await interactiveGate.Task;return lane;});
        release.SetResult();
        await Assert.ThrowsAsync<IOException>(async()=>await blocker.WaitAsync(TimeSpan.FromSeconds(3)));
        interactiveGate.SetResult();
        Assert.Equal("Interactive",await read.WaitAsync(TimeSpan.FromSeconds(3)));
        resourceGate.SetResult();
        Assert.Equal(["Resource","Resource"],await Task.WhenAll(first,second).WaitAsync(TimeSpan.FromSeconds(3)));
    }
}
