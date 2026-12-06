// SPDX-License-Identifier: AGPL-3.0-only
using System.Text.Json;
using GitPadPlus.Core;

namespace GitPadPlus.Benchmarks;

internal static class StartupFixture
{
    // Materializes a disposable vault for native startup sampling. Direct
    // source-pair fixtures keep population cost outside the measured path.
    public static bool TryRun(string[] args)
    {
        if (args.Length < 2 || args[0] != "--startup-fixture") return false;
        var parent = Path.GetFullPath(args[1]);
        var count = args.Length > 2 ? int.Parse(args[2]) : 1;
        const int notesPerDay = 3;
        var vault = Path.Combine(parent, "Vault");
        if (Directory.Exists(vault) && Directory.EnumerateFileSystemEntries(vault).Any())
            throw new ArgumentException("Use a fresh startup fixture parent.");
        Directory.CreateDirectory(parent);
        var store = new VaultStore(vault);
        var ids = new List<Guid>();
        var paragraphs = Enumerable.Range(0, 12).Select(index => $"Synthetic startup paragraph {index} 中文 for a representative journal page.").ToArray();
        var body = string.Join("\n\n", paragraphs);
        for (var index = 0; index < count; index++)
        {
            var day = new DateOnly(2026, 10, 1).AddDays(index / notesPerDay % 365);
            var id = Guid.CreateVersion7();
            var now = DateTimeOffset.UtcNow;
            var header = new DocumentHeader(1, id, day.ToString("yyyy-MM-dd"), $"Startup fixture {index}", [], now, now);
            var markdown = Frontmatter.Encode(header, body + $"\n\nDocument {index}.\n");
            var sidecar = new Sidecar(1, id, 1, Identity.Hash(markdown), [], []);
            File.WriteAllText(store.Safe("Journal", id + ".md"), markdown);
            File.WriteAllText(store.Safe(".gitpad", "anchors", id + ".json"), JsonSerializer.Serialize(sidecar, DataJson.Default.Sidecar));
            ids.Add(id);
        }
        store.RebuildIndex();
        if (ids.Count > 0) store.SetWorkspace(new(ids.Take(Math.Min(8, ids.Count)).ToArray(), ids[0], 1));
        File.WriteAllText(Path.Combine(parent, "startup-fixture.json"), JsonSerializer.Serialize(new { notes = ids.Count, activeId = ids.FirstOrDefault(), vault }));
        Console.WriteLine($"Prepared startup fixture with {ids.Count} notes at {vault}");
        return true;
    }
}
