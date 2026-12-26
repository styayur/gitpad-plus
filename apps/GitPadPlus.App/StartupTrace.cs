// SPDX-License-Identifier: AGPL-3.0-only
using System.Diagnostics;
using System.Text.Json;
using System.Text.Json.Serialization;

namespace GitPadPlus.App;

// Opt-in startup marks for the local performance harness. Disabled builds pay
// one null check per mark. Marks are appended immediately so an external
// process can stop timing at the first editable frame.
internal static class StartupTrace
{
    private static readonly string? destination = Environment.GetEnvironmentVariable("GITPAD_STARTUP_TRACE");
    private static readonly long started = Stopwatch.GetTimestamp();
    private static readonly object gate = new();

    internal static void Request(long queued, long start, string request, string response, string lane)
    {
        if (string.IsNullOrWhiteSpace(destination)) return;
        var elapsed = Stopwatch.GetElapsedTime(start);
        var delay = Stopwatch.GetElapsedTime(queued, start);
        // Record sizes and timings only. Never log user-controlled RPC values.
        Mark("bridge.request", FormattableString.Invariant($"lane={lane} queueMs={delay.TotalMilliseconds:F3} executeMs={elapsed.TotalMilliseconds:F3} sent={System.Text.Encoding.UTF8.GetByteCount(request)} received={System.Text.Encoding.UTF8.GetByteCount(response)}"));
    }

    internal static void Mark(string phase, string? detail = null)
    {
        if (string.IsNullOrWhiteSpace(destination)) return;
        var entry = new StartupMark(phase, Stopwatch.GetElapsedTime(started).TotalMilliseconds, DateTimeOffset.UtcNow, detail);
        lock (gate)
        {
            try { File.AppendAllText(destination, JsonSerializer.Serialize(entry, StartupJsonContext.Default.StartupMark) + Environment.NewLine); }
            catch (Exception ex) when (ex is IOException or UnauthorizedAccessException) { /* Diagnostics must never block startup. */ }
        }
    }
}

internal sealed record StartupMark(string Phase, double ElapsedMs, DateTimeOffset Utc, string? Detail = null);

[JsonSerializable(typeof(StartupMark))]
internal partial class StartupJsonContext : JsonSerializerContext;
