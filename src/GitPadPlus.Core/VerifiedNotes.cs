// SPDX-License-Identifier: AGPL-3.0-only
namespace GitPadPlus.Core;

public sealed partial class VaultStore
{
    // Under gate. Cache parsed values only. Every lookup still reads and hashes
    // both files and checks the current head. Never expose cached arrays.
    private sealed record ParsedPair(Note Note, string Yaml, string SidecarHash, int Units);
    private readonly List<ParsedPair> recent = [];
    private const int MaxRecent = 8;
    private const int MaxSourceUnits = 4 * 1024 * 1024;

    private static Note CopyNote(Note note) => new(
        note.Header with { Tags = [.. note.Header.Tags] }, note.Body,
        note.Sidecar with {
            Blocks = note.Sidecar.Blocks.Select(block =>
                block.Aliases is null && block.Path is null ? block : block with
                {
                    Aliases = block.Aliases?.ToArray(),
                    Path = block.Path?.ToArray()
                }).ToArray(),
            Selections = [.. note.Sidecar.Selections]
        });

    private ParsedPair? Recall(Guid id, string markdownHash, string sidecarHash)
    {
        int index = recent.FindIndex(p => p.Note.Header.Id == id);
        if (index < 0) return null;
        var entry = recent[index];
        recent.RemoveAt(index);
        if (entry.Note.Sidecar.ContentHash != markdownHash || entry.SidecarHash != sidecarHash) return null;
        recent.Insert(0, entry);
        return entry;
    }

    private void Remember(Note note, string yaml, string sidecarHash, long units)
    {
        if (units > MaxSourceUnits) return;
        while (recent.Count >= MaxRecent || recent.Sum(p => p.Units) + units > MaxSourceUnits)
            recent.RemoveAt(recent.Count - 1);
        recent.Insert(0, new(CopyNote(note), yaml, sidecarHash, (int)units));
    }
}
