// SPDX-License-Identifier: AGPL-3.0-only
using System.Diagnostics;
using System.Text.Json;
using Microsoft.Data.Sqlite;

namespace GitPadPlus.Benchmarks;

// This experiment owns its database. It never accepts a user vault or changes
// the application's connection pooling, journal or synchronous settings.
internal static class SqlitePolicies
{
    public static bool TryRun(string[] args)
    {
        if (args.Length == 0 || args[0] != "--sqlite-policies") return false;
#if DEBUG
        throw new InvalidOperationException("Use Release.");
#else
        if (args.Length != 2 || Directory.Exists(args[1])) throw new IOException("Choose a new probe directory.");
        var root = Path.GetFullPath(args[1]);
        Directory.CreateDirectory(root);
        using var raw = new StreamWriter(Path.Combine(root,"raw.jsonl")) { AutoFlush = true };
        foreach (var journal in new[] { "DELETE", "WAL" })
        foreach (bool reuse in new[] { false, true })
        {
            string path = Path.Combine(root,$"{journal}-{reuse}.sqlite");
            var config = new SqliteConnectionStringBuilder { DataSource = path, Pooling = false }.ToString();
            using var db = new SqliteConnection(config);
            db.Open();
            using var command = db.CreateCommand();
            command.CommandText = "PRAGMA journal_mode="+journal;
            if (!journal.Equals((string?)command.ExecuteScalar(),StringComparison.OrdinalIgnoreCase))
                throw new InvalidDataException("Requested journal unavailable.");
            command.CommandText = """
                PRAGMA synchronous=FULL;
                CREATE TABLE notes(id INTEGER PRIMARY KEY, date TEXT NOT NULL, title TEXT NOT NULL);
                CREATE INDEX notes_date_id ON notes(date DESC,id);
                WITH RECURSIVE ids(n) AS (VALUES(1) UNION ALL SELECT n+1 FROM ids WHERE n < 10000)
                INSERT INTO notes SELECT n,'2026-01-01','original' FROM ids;
                """;
            command.ExecuteNonQuery();
            const string update = "UPDATE notes SET title=$title WHERE id=$id";
            command.CommandText = update;
            command.Parameters.Add("$title",SqliteType.Text);
            command.Parameters.Add("$id",SqliteType.Integer);
            if (reuse) command.Prepare();
            for (int i = 0; i < 51; i++)
            {
                var start = Stopwatch.GetTimestamp();
                using var temporary = reuse ? null : new SqliteConnection(config);
                var connection = temporary ?? db;
                temporary?.Open();
                if (!reuse)
                {
                    using var full = connection.CreateCommand();
                    full.CommandText = "PRAGMA synchronous=FULL";
                    full.ExecuteNonQuery();
                }
                using var local = reuse ? null : connection.CreateCommand();
                var write = local ?? command;
                if (!reuse)
                {
                    write.CommandText = update;
                    write.Parameters.Add("$title",SqliteType.Text);
                    write.Parameters.Add("$id",SqliteType.Integer);
                }
                var ready = Stopwatch.GetTimestamp();
                using var transaction = connection.BeginTransaction();
                write.Transaction = transaction;
                write.Parameters["$title"].Value = "changed " + i;
                write.Parameters["$id"].Value = i + 1;
                if (write.ExecuteNonQuery() != 1) throw new InvalidDataException("Update missed.");
                var committing = Stopwatch.GetTimestamp();
                transaction.Commit();
                write.Transaction = null;
                var end = Stopwatch.GetTimestamp();
                raw.WriteLine(JsonSerializer.Serialize(new {
                    journal, reuse, i, version = db.ServerVersion, synchronous = "FULL",
                    setupMs = Stopwatch.GetElapsedTime(start,ready).TotalMilliseconds,
                    commitMs = Stopwatch.GetElapsedTime(committing,end).TotalMilliseconds,
                    totalMs = Stopwatch.GetElapsedTime(start,end).TotalMilliseconds
                }));
            }
            using var check = db.CreateCommand();
            check.CommandText = "SELECT COUNT(*) FROM notes WHERE title <> 'original'";
            if ((long)check.ExecuteScalar()! != 51) throw new InvalidDataException("Wrong update count.");
            check.CommandText = "PRAGMA integrity_check";
            if ((string?)check.ExecuteScalar() != "ok") throw new InvalidDataException("Database integrity failure.");
        }
        return true;
#endif
    }
}
