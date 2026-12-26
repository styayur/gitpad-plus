// SPDX-License-Identifier: AGPL-3.0-only
using System.Diagnostics;
using System.Text.Json;
using GitPadPlus.Core;

namespace GitPadPlus.Benchmarks;

internal static class Faults
{
    private static readonly string[] Stages = ["Staged","MarkdownReplaced","SidecarReplaced","HeadReplaced","IndexCommitting"];
    private const string Body = "Durable interruption probe 中文 👋";

    public static bool TryRun(string[] args)
    {
        if (args.Length == 0 || args[0] is not ("--faults" or "--pause-save")) return false;
#if DEBUG
        throw new InvalidOperationException("Use Release.");
#else
        if (args.Length < 2 || Directory.Exists(args[1])) throw new IOException("Choose a new probe directory.");
        var output = Path.GetFullPath(args[1]);
        if (args[0] == "--pause-save")
        {
            if (args.Length != 3 || !Stages.Contains(args[2]) || !Console.IsOutputRedirected)
                throw new ArgumentException("Expected child process invocation.");
            var note = new VaultStore(output).Create("2026-01-01", "Synthetic crash fixture");
            var store = new VaultStore(output, stage =>
            {
                if (stage != args[2]) return;
                Console.WriteLine($"{stage} {note.Header.Id:D}");
                Console.Out.Flush();
                Thread.Sleep(TimeSpan.FromMinutes(2));
                throw new TimeoutException("No parent termination.");
            });
            store.Save(new(note.Header.Id,Body,note.Header.Title,[],note.Sidecar.Revision,note.Sidecar.ContentHash,[],[]));
            throw new InvalidDataException("Checkpoint was missed.");
        }
        if (args.Length != 2) throw new ArgumentException("Expected --faults and output directory.");
        Directory.CreateDirectory(output);
        using var log = new StreamWriter(Path.Combine(output,"process-exits.jsonl")) { AutoFlush = true };
        foreach (var stage in Stages)
        {
            var vault = Path.Combine(output,stage);
            var executable = Environment.ProcessPath ?? throw new InvalidOperationException("Unknown executable.");
            var info = new ProcessStartInfo(executable) { UseShellExecute = false, RedirectStandardOutput = true, CreateNoWindow = true };
            if (Path.GetFileNameWithoutExtension(executable).Equals("dotnet",StringComparison.OrdinalIgnoreCase))
                info.ArgumentList.Add(typeof(Faults).Assembly.Location);
            info.ArgumentList.Add("--pause-save");
            info.ArgumentList.Add(vault);
            info.ArgumentList.Add(stage);
            using var child = Process.Start(info) ?? throw new IOException("Launch failed.");
            Guid id;
            try
            {
                var line = child.StandardOutput.ReadLineAsync().WaitAsync(TimeSpan.FromSeconds(60)).GetAwaiter().GetResult();
                if (line?.Split(' ') is not [var reached, var text] || reached != stage || !Guid.TryParseExact(text,"D",out id))
                    throw new InvalidDataException("Child exited before the requested checkpoint.");
                if (child.HasExited) throw new InvalidDataException("Child was not suspended.");
            }
            finally
            {
                // Only the child created above can be terminated. No arbitrary PID input.
                if (!child.HasExited) child.Kill();
                if (!child.WaitForExit(30000)) throw new TimeoutException("Child did not exit.");
            }
            var reopened = new VaultStore(vault);
            var result = reopened.Load(id);
            if (child.ExitCode == 0 || result.Body != Body || result.Sidecar.Revision != 2 ||
                reopened.List(search:"interruption").Single().Id != id || reopened.RecoveryIssues.Count != 0 ||
                Directory.EnumerateDirectories(reopened.Safe(".gitpad","transactions")).Any())
                throw new InvalidDataException("Interrupted save failed readback.");
            log.WriteLine(JsonSerializer.Serialize(new { stage, child.ExitCode, id, result.Sidecar.Revision, result.Sidecar.ContentHash,
                runtime = Environment.Version.ToString(), os = Environment.OSVersion.VersionString, time = DateTimeOffset.UtcNow }));
        }
        return true;
#endif
    }
}
