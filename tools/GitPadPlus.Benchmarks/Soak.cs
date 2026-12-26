// SPDX-License-Identifier: AGPL-3.0-only
using System.Diagnostics;
using System.Runtime.InteropServices;
using System.Text.Json;
using GitPadPlus.Core;

namespace GitPadPlus.Benchmarks;

internal static class Soak
{
    public static bool TryRun(string[] args)
    {
        if (args.Length == 0 || args[0] != "--storage-soak") return false;
        if (args.Length != 3 || !int.TryParse(args[2], out int seconds) || seconds is < 1 or > 604800)
            throw new ArgumentException("Expected a new output directory and 1..604800 seconds.");
#if DEBUG
        throw new InvalidOperationException("Use a Release build.");
#else
        string output = Path.GetFullPath(args[1]);
        if (Directory.Exists(output)) throw new IOException("Choose a new output directory.");
        Directory.CreateDirectory(output);
        string root = Path.Combine(output, "Vault");
        var store = new VaultStore(root);
        var notes = new[] {store.Create("2026-01-01", "Left"), store.Create("2026-01-02", "Right")};
        var ids = new[] {Guid.CreateVersion7(), Guid.CreateVersion7()};
        using var process = Process.GetCurrentProcess();
        var start = DateTimeOffset.UtcNow;
        var timer = Stopwatch.StartNew();
        File.WriteAllText(Path.Combine(output, "environment.json"), JsonSerializer.Serialize(new {
            scope = "Release Core only", start, seconds, RuntimeInformation.OSDescription,
            RuntimeInformation.FrameworkDescription, Environment.ProcessorCount, version = 1, seed = 261226
        }));
        using var samples = new StreamWriter(Path.Combine(output, "raw.jsonl")) { AutoFlush = true };
        int iteration = 0;
        do
        {
            int pane = iteration % 2;
            var note = notes[pane];
            string body = $"Entry {iteration} · 中文 👋 עברית\n\n" + new string('x', 1000 + iteration % 1000);
            var block = new BlockAnchor(ids[pane], "paragraph", 0, body.IndexOf('\n'), Path: [0]);
            long writeStart = Stopwatch.GetTimestamp();
            var saved = store.Save(new(note.Header.Id, body, note.Header.Title, note.Header.Tags,
                note.Sidecar.Revision, note.Sidecar.ContentHash, [block], []));
            double commitMs = Stopwatch.GetElapsedTime(writeStart).TotalMilliseconds;
            if (saved.Sidecar.Revision != note.Sidecar.Revision + 1 || saved.Body != body)
                throw new InvalidDataException("Write lost.");
            notes[pane] = saved;
            if (iteration % 20 == 0) store = new VaultStore(root);
            foreach (var expected in notes)
            {
                var actual = store.Load(expected.Header.Id);
                if (actual.Body != expected.Body || actual.Sidecar.Revision != expected.Sidecar.Revision ||
                    actual.Sidecar.ContentHash != expected.Sidecar.ContentHash ||
                    !actual.Sidecar.Blocks.Select(b => b.Id).SequenceEqual(expected.Sidecar.Blocks.Select(b => b.Id)))
                    throw new InvalidDataException("Pair changed across open.");
            }
            if (store.RecoveryIssues.Count != 0 || store.List(search: $"Entry {iteration}").Single().Id != saved.Header.Id)
                throw new InvalidDataException("Projection mismatch.");
            process.Refresh();
            samples.WriteLine(JsonSerializer.Serialize(new {
                iteration, pane, seconds = timer.Elapsed.TotalSeconds, commitMs, process.WorkingSet64, process.PrivateMemorySize64,
                cpuMs = process.TotalProcessorTime.TotalMilliseconds, allocated = GC.GetTotalAllocatedBytes(),
                heap = GC.GetTotalMemory(false), gen0 = GC.CollectionCount(0), gen1 = GC.CollectionCount(1), gen2 = GC.CollectionCount(2)
            }));
            iteration++;
            double remaining = seconds - timer.Elapsed.TotalSeconds;
            if (remaining > 0) Thread.Sleep(TimeSpan.FromSeconds(Math.Min(3, remaining)));
        } while (timer.Elapsed.TotalSeconds < seconds);
        File.WriteAllText(Path.Combine(output, "completed.json"), JsonSerializer.Serialize(new {
            start, end = DateTimeOffset.UtcNow, elapsed = timer.Elapsed.TotalSeconds, iteration
        }));
        return true;
#endif
    }
}
