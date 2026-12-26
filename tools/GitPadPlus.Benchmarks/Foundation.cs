// SPDX-License-Identifier: AGPL-3.0-only
using System.Diagnostics;
using System.Globalization;
using System.Runtime.InteropServices;
using System.Security.Cryptography;
using System.Text;
using System.Text.Json;
using GitPadPlus.Core;
using Microsoft.Data.Sqlite;

namespace GitPadPlus.Benchmarks;

internal static class Foundation
{
    private const int Seed = 261226;
    private const string Format = "foundation-1";
    private static readonly DateTimeOffset Epoch = new(2026, 1, 1, 0, 0, 0, TimeSpan.Zero);
    private static readonly JsonSerializerOptions Json = new() { WriteIndented = true };
    private static Guid Id(int n, int group = 0) => new($"019b76da-a800-7{group:x3}-8000-{n + Seed:x12}");

    private static int Count(string scenario) => scenario switch
    {
        "dual" or "disabled" => 8,
        "250k" or "1m" or "anchors" or "mixed" or "images" or "photos" => 1,
        _ when int.TryParse(scenario, out var count) && count is 0 or 1 or 100 or 1000 or 10000 or 100000 => count,
        _ => throw new ArgumentException("Expected a supported Foundation scenario.")
    };

    private static string LongText(int length)
    {
        const string paragraph = "记录 试验 👩🏽‍💻 עברית العربية 日本語 한국어 synthetic paragraph repeated. ";
        var body = new StringBuilder(length);
        while (body.Length + paragraph.Length * 4 + 2 <= length)
        {
            for (int i = 0; i < 4; i++) body.Append(paragraph);
            body.Append("\n\n");
        }
        return body.Append('x', length - body.Length).ToString();
    }

    private static (Guid Id, string Markdown, string Metadata) Pair(int index, string scenario, string? image)
    {
        var id = Id(index);
        var time = Epoch.AddMinutes(index);
        var date = Epoch.AddDays(index % 365).ToString("yyyy-MM-dd", CultureInfo.InvariantCulture);
        var header = new DocumentHeader(1, id, date, $"Entry {index}", ["synthetic"], time, time);
        var blocks = new List<BlockAnchor>();
        var anchors = new List<SelectionAnchor>();
        string body;
        if (scenario == "anchors")
        {
            const string paragraph = "repeat 目标 repeat 👋 עברית";
            var builder = new StringBuilder();
            for (int i = 0; i < 2000; i++)
            {
                var offset = builder.Length;
                blocks.Add(new(Id(i, 1), "paragraph", offset, offset + paragraph.Length, false, [], [i]));
                anchors.Add(new(Id(i, 2), Id(i, 1), "目标", "repeat ", " repeat 👋 עברית", 7, 9));
                builder.Append(paragraph).Append("\n\n");
            }
            body = builder.ToString();
        }
        else body = scenario switch
        {
            "250k" => LongText(250_000),
            "1m" => LongText(1_000_000),
            "mixed" => string.Concat(Enumerable.Repeat("> - nested 中文\n>   - 子項\n\n|A|B|\n|-|-|\n|אב|日|\n\n$$\nx^2\n$$\n\n~~~ts\nlet n = 42\n~~~\n\n:::opaque\nkeep\n:::\n\n", 128)),
            "photos" => "Large photo collection\n\n" + image,
            "images" => "Image collection\n\n" + string.Concat(Enumerable.Repeat($"![synthetic]({image})\n\n", 256)),
            _ => $"journal token{index} 中文 测试 日本語 한국어 مرحبا 👋\n\nDeterministic fixture {index}.\n"
        };
        var markdown = Frontmatter.Encode(header, body);
        var metadata = JsonSerializer.Serialize(new Sidecar(1, id, 1, Identity.Hash(markdown), [.. blocks], [.. anchors]), DataJson.Default.Sidecar);
        return (id, markdown, metadata);
    }

    // Only operate on new synthetic directories. Verification never opens or repairs a vault.
    private static string Materialize(string directory, string scenario, bool verify)
    {
        int count = Count(scenario);
        string vault = Path.Combine(directory, "Vault");
        if (!verify && Directory.Exists(directory)) throw new IOException("Choose a new output directory.");
        var store = verify ? null : new VaultStore(vault);
        string? image = null;
        if (scenario == "images")
        {
            var bytes = Convert.FromBase64String("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=");
            image = "../Assets/" + Convert.ToHexStringLower(SHA256.HashData(bytes)) + ".png";
            if (verify ? !File.ReadAllBytes(Path.Combine(vault, "Assets", Path.GetFileName(image))).SequenceEqual(bytes)
                : store!.ImportImage("pixel.png", bytes) != image) throw new InvalidDataException("Image mismatch.");
        }
        if (scenario == "photos")
        {
            var references = new StringBuilder();
            for (int i = 0; i < 16; i++)
            {
                var bytes = PhotoFixture.Create(Seed, i);
                string path = "../Assets/" + Convert.ToHexStringLower(SHA256.HashData(bytes)) + ".png";
                if (verify ? !File.ReadAllBytes(Path.Combine(vault, "Assets", Path.GetFileName(path))).SequenceEqual(bytes)
                    : store!.ImportImage("panel.png", bytes) != path) throw new InvalidDataException("Photo mismatch.");
                references.Append($"![panel {i}]({path})\n\n");
            }
            image = references.ToString();
        }
        string journal = Path.Combine(vault, "Journal"), anchors = Path.Combine(vault, ".gitpad", "anchors");
        using var digest = IncrementalHash.CreateHash(HashAlgorithmName.SHA256);
        void PairFile(string path, string text)
        {
            var bytes = Encoding.UTF8.GetBytes(text);
            if (verify)
            {
                if (!File.ReadAllBytes(path).SequenceEqual(bytes)) throw new InvalidDataException("Fixture pair mismatch.");
            }
            else File.WriteAllBytes(path, bytes);
            digest.AppendData(SHA256.HashData(bytes));
        }
        for (int i = 0; i < count; i++)
        {
            var pair = Pair(i, scenario, image);
            PairFile(Path.Combine(journal, pair.Id + ".md"), pair.Markdown);
            PairFile(Path.Combine(anchors, pair.Id + ".json"), pair.Metadata);
            if ((i + 1) % 10000 == 0) Console.WriteLine($"Pairs {i + 1}/{count}");
        }
        if (Directory.EnumerateFiles(journal).Count() != count || Directory.EnumerateFiles(anchors).Count() != count)
            throw new InvalidDataException("Unexpected number of pairs.");
        var manifest = JsonSerializer.Serialize(new { Format, Seed, scenario, count, sha256 = Convert.ToHexStringLower(digest.GetHashAndReset()) }, Json);
        var file = Path.Combine(directory, "fixture.json");
        if (verify)
        {
            if (File.ReadAllText(file) != manifest) throw new InvalidDataException("Fixture manifest mismatch.");
        }
        else
        {
            if (count > 0) store!.SetWorkspace(new(Enumerable.Range(0, Math.Min(8, count)).Select(i => Id(i)).ToArray(), Id(0), 1,
                scenario is "dual" or "disabled" ? Id(1) : null));
            if (scenario == "disabled") store!.SetSettings(new(DisabledPlugins: ["official-toolbar", "official-calendar-stats"]));
            File.WriteAllText(file, manifest);
        }
        Console.WriteLine(manifest);
        return vault;
    }

    public static bool TryRun(string[] args)
    {
        if (args.Length == 0 || args[0] is not ("--foundation" or "--fixture" or "--catalog" or "--verify-fixture")) return false;
#if DEBUG
        throw new InvalidOperationException("Run Foundation measurements with -c Release.");
#else
        if (args.Length is < 3 or > 4) throw new ArgumentException("Expected mode, output directory, scenario, optional sample count.");
        CultureInfo.CurrentCulture = CultureInfo.InvariantCulture;
        var directory = Path.GetFullPath(args[1]);
        string scenario = args[2];
        int iterations = args.Length == 4 ? int.Parse(args[3]) : 21;
        if (iterations is < 1 or > 10000) throw new ArgumentOutOfRangeException(nameof(iterations));
        if (args[0] == "--catalog")
        {
            if (Directory.Exists(directory)) throw new IOException("Use a fresh output directory.");
            var source = Path.GetFullPath(args[2]);
            using var run = JsonDocument.Parse(File.ReadAllText(Path.Combine(source, "summary.json")));
            var info = run.RootElement.GetProperty("environment");
            scenario = info.GetProperty("scenario").GetString() ?? "";
            if (info.GetProperty("Format").GetString() != Format || info.GetProperty("Seed").GetInt32() != Seed ||
                scenario is not ("1" or "100" or "1000" or "10000" or "100000") ||
                !run.RootElement.GetProperty("milliseconds").TryGetProperty("rebuild", out _))
                throw new InvalidDataException("Expected a completed numerical Foundation run.");
            var vault = Path.Combine(source, "Vault");
            if (!File.Exists(Path.Combine(vault, ".gitpad-owned")) || !File.Exists(Path.Combine(vault, ".gitpad", "index.sqlite")))
                throw new InvalidDataException("Missing completed benchmark vault.");
            Directory.CreateDirectory(directory);
            Measure(directory, vault, scenario, iterations, catalog: true);
            return true;
        }
        var root = Materialize(directory, scenario, args[0] == "--verify-fixture");
        if (args[0] == "--foundation") Measure(directory, root, scenario, iterations);
        return true;
#endif
    }

    private static void Measure(string directory, string root, string scenario, int iterations, bool catalog = false)
    {
        int count = Count(scenario);
        var environment = new
        {
            Format, Seed, scenario, count, iterations, catalog, scope = "Core Release (no WebView or MAUI)",
            os = RuntimeInformation.OSDescription, runtime = RuntimeInformation.FrameworkDescription,
            arch = RuntimeInformation.ProcessArchitecture.ToString(), cores = Environment.ProcessorCount,
            source = typeof(VaultStore).Assembly.ManifestModule.ModuleVersionId,
            timestamp = DateTimeOffset.UtcNow
        };
        File.WriteAllText(Path.Combine(directory, "environment.json"), JsonSerializer.Serialize(environment, Json));
        var samples = new Dictionary<string, List<double>>();
        using var raw = new StreamWriter(Path.Combine(directory, "raw.jsonl")) { AutoFlush = true };
        using var process = Process.GetCurrentProcess();
        T Time<T>(string metric, Func<T> operation)
        {
            var cpu = process.TotalProcessorTime;
            var allocated = GC.GetTotalAllocatedBytes();
            var start = Stopwatch.GetTimestamp();
            var result = operation();
            var elapsed = Stopwatch.GetElapsedTime(start).TotalMilliseconds;
            var bytes = GC.GetTotalAllocatedBytes() - allocated;
            process.Refresh();
            if (!samples.TryGetValue(metric, out var values)) samples.Add(metric, values = []);
            values.Add(elapsed);
            raw.WriteLine(JsonSerializer.Serialize(new { metric, iteration = values.Count, elapsed, bytes,
                cpuMs = (process.TotalProcessorTime - cpu).TotalMilliseconds, workingSet = process.WorkingSet64,
                gc = new[] { GC.CollectionCount(0), GC.CollectionCount(1), GC.CollectionCount(2) } }));
            return result;
        }
        Console.WriteLine("Opening fixture and indexing source pairs");
        var store = Time(catalog ? "catalogReopen" : "initialIndex", () => new VaultStore(root));
        if (store.List().Length != count || store.RecoveryIssues.Count != 0) throw new InvalidDataException("Index lost notes.");
        if (catalog)
        {
            var expected = Enumerable.Range(0, count).Select(i => Id(i)).ToHashSet();
            NoteCursor? after = null;
            while (true)
            {
                var page = Time("page", () => store.Page(new PageQuery(500, After: after)));
                if (page.Length == 0) break;
                foreach (var note in page)
                {
                    if (!expected.Remove(note.Id) || (after is not null &&
                        (string.CompareOrdinal(note.Date, after.Date) > 0 || (note.Date == after.Date && note.Id.CompareTo(after.Id) <= 0))))
                        throw new InvalidDataException("Unexpected cursor result.");
                    after = new(note.Date, note.Id);
                }
            }
            if (expected.Count != 0) throw new InvalidDataException("Incomplete traversal.");
            var hot = Math.Min(count, 8);
            for (int i = 0; i < iterations; i++)
            {
                var month = Time("month", () => store.Month("2026-01"));
                if (month.Sum(day => day.Count) != count / 365 * 31 + Math.Min(31, count % 365))
                    throw new InvalidDataException("Calendar aggregation mismatch.");
                foreach (var (metric, term) in new[] { ("zh", "中文"), ("ja", "日本語"), ("ko", "한국어") })
                {
                    var matches = Time(metric, () => store.Page(new PageQuery(50, Search: term)));
                    if (matches.Length != Math.Min(50, count)) throw new InvalidDataException("Missing CJK matches.");
                }
                for (int j = 0; j < hot; j++)
                {
                    var note = Time(i == 0 ? "firstLoad" : "repeatLoad", () => store.Load(Id(j)));
                    if (note.Header.Id != Id(j) || !note.Body.Contains($"token{j} ", StringComparison.Ordinal))
                        throw new InvalidDataException("Wrong document.");
                }
            }
            WriteSummary();
            return;
        }
        var bridge = new Bridge(store);
        string request = JsonSerializer.Serialize(new { protocolVersion = 1, requestId = "bench", method = "documents.list", @params = new { date = "2026-01-01" } });
        var connectionString = new SqliteConnectionStringBuilder { DataSource = store.Safe(".gitpad", "index.sqlite"), Pooling = false }.ToString();
        for (int i = 0; i < iterations; i++)
        {
            using var connection = new SqliteConnection(connectionString);
            Time("connect", () => { connection.Open(); return true; });
            using var command = connection.CreateCommand();
            command.CommandText = "SELECT id FROM notes WHERE date='2026-01-01' ORDER BY id";
            Time("prepare", () => { command.Prepare(); return true; });
            var day = Time("calendar", () => store.List("2026-01-01"));
            if (day.Length != (count + 364) / 365) throw new InvalidDataException("Calendar count mismatch.");
            var response = Time("bridgeDay", () => bridge.Handle(request));
            using var result = JsonDocument.Parse(response);
            if (result.RootElement.GetProperty("result").GetArrayLength() != day.Length) throw new InvalidDataException("Bridge count mismatch.");
            if (count == 0) continue;
            var found = Time("search", () => store.List(search: "Entry 0"));
            if (found.Length != 1 || found[0].Id != Id(0)) throw new InvalidDataException("Search mismatch.");
            var note = Time("load", () => store.Load(Id(0)));
            var save = new SaveRequest(Id(0), note.Body, note.Header.Title, note.Header.Tags, note.Sidecar.Revision,
                note.Sidecar.ContentHash, note.Sidecar.Blocks, note.Sidecar.Selections);
            if (Time("noop", () => store.Save(save)).Sidecar.Revision != save.ExpectedRevision) throw new InvalidDataException("No-op wrote.");
            var edit = save with { Body = save.Body + "." };
            var saved = Time("durableSave", () => store.Save(edit));
            if (saved.Sidecar.Revision != edit.ExpectedRevision + 1 || store.Load(Id(0)).Body != edit.Body)
                throw new InvalidDataException("Durable round trip failed.");
        }
        for (int i = 0; i < Math.Min(iterations, 5); i++)
        {
            var reopened = Time("reopen", () => new VaultStore(root));
            if (reopened.RecoveryIssues.Count != 0) throw new InvalidDataException("Reopen failed.");
            Time("refresh", () => { reopened.RefreshIndex(); return true; });
        }
        Time("rebuild", () => { store.RebuildIndex(); return true; });
        if (store.List().Length != count || store.RecoveryIssues.Count != 0) throw new InvalidDataException("Rebuild lost notes.");
        WriteSummary();
        void WriteSummary()
        {
            var summary = samples.ToDictionary(pair => pair.Key, pair =>
            {
                double[] sorted = [.. pair.Value.Order()];
                double Percentile(double p) => sorted[(int)Math.Ceiling(p * sorted.Length) - 1];
                return new { n = sorted.Length, p50 = Percentile(.50), p95 = Percentile(.95), p99 = Percentile(.99), max = sorted[^1] };
            });
            var report = JsonSerializer.Serialize(new { environment, milliseconds = summary, indexBytes = new FileInfo(store.Safe(".gitpad", "index.sqlite")).Length }, Json);
            File.WriteAllText(Path.Combine(directory, "summary.json"), report);
            Console.WriteLine(report);
        }
    }
}
