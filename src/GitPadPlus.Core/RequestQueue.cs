// SPDX-License-Identifier: AGPL-3.0-only
using System.Text.Json;

namespace GitPadPlus.Core;

/// <summary>A per-WebView scheduler. The vault's own correctness lock remains in force.</summary>
public sealed class RequestQueue
{
    private readonly object gate = new();
    private readonly LinkedList<Work> pending = [];
    private int readers, promotions;
    private bool exclusive;

    private enum Lane { Interactive, Search, Resource, Write, Plugin, Maintenance }
    private sealed record Work(Lane Lane, string Id)
    {
        public bool Exclusive => Lane is Lane.Write or Lane.Plugin or Lane.Maintenance;
        public TaskCompletionSource<bool> Admission { get; } = new(TaskCreationOptions.RunContinuationsAsynchronously);
    }

    private static Work Classify(string json)
    {
        // Do not parse large save or import payloads twice. Unknown, malformed
        // and oversized envelopes are barriers and still go to normal validation.
        if (json.Length <= 8192)
        {
            try
            {
                var request = Bridge.Parse(json);
                if (request.ProtocolVersion != Bridge.Version || string.IsNullOrWhiteSpace(request.RequestId)
                    || request.RequestId.Length > 100) return new(Lane.Maintenance, "");
                var lane = request.Method switch
                {
                    "documents.load" or "documents.list" or "documents.page" or "settings.get" or
                    "workspace.get" or "calendar.month" or "calendar.query" or "git.status" => Lane.Interactive,
                    "documents.search" => Lane.Search,
                    "media.read" or "media.prefix" => Lane.Resource,
                    "documents.save" or "documents.create" or "documents.delete" or "documents.restore"
                        or "anchors.create" or "documents.dirty" or "workspace.save" => Lane.Write,
                    _ when request.Method.StartsWith("plugins.",StringComparison.Ordinal) => Lane.Plugin,
                    _ => Lane.Maintenance
                };
                return new(lane, request.RequestId);
            }
            catch (Exception ex) when (ex is JsonException or ArgumentException) { }
        }
        return new(Lane.Maintenance, "");
    }

    public async Task<string> RunAsync(string json, Func<string,Task<string>> execute)
    {
        var item = Classify(json);
        lock (gate)
        {
            if (item.Lane == Lane.Search)
            {
                // Only this shell's explicit replaceable search operation can
                // supersede work. Never cancel list refreshes, plugins or writes.
                for (var p = pending.Last; p != null && !p.Value.Exclusive; p = p.Previous)
                {
                    if (p.Value.Lane != Lane.Search) continue;
                    pending.Remove(p);
                    p.Value.Admission.SetResult(false);
                    break;
                }
            }
            pending.AddLast(item);
            Admit();
        }
        if (!await item.Admission.Task.ConfigureAwait(false))
            return JsonSerializer.Serialize(new RpcResponse(Bridge.Version, item.Id, null,
                new("Superseded","A newer search replaced this queued request.")), ProtocolJson.Default.RpcResponse);
        try { return await execute(item.Lane.ToString()).ConfigureAwait(false); }
        finally
        {
            lock (gate)
            {
                if (item.Exclusive) exclusive = false;
                else readers--;
                Admit();
            }
        }
    }

    private void Admit()
    {
        while (!exclusive && readers < 2 && pending.First is { } first)
        {
            var next = first;
            if (first.Value.Exclusive)
            {
                if (readers > 0) return;
                exclusive = true;
            }
            else
            {
                // Prioritize a direct read within the current read-only group.
                // Limit bypasses so even a steady stream cannot starve images.
                if (promotions < 3 && first.Value.Lane != Lane.Interactive)
                {
                    for (var p = first.Next; p != null && !p.Value.Exclusive; p = p.Next)
                    {
                        if (p.Value.Lane >= next.Value.Lane) continue;
                        next = p;
                        if (p.Value.Lane == Lane.Interactive) break;
                    }
                }
                readers++;
            }
            promotions = next == first ? 0 : promotions + 1;
            pending.Remove(next);
            next.Value.Admission.SetResult(true);
        }
    }
}
