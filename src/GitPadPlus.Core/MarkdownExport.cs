// SPDX-License-Identifier: AGPL-3.0-only
namespace GitPadPlus.Core;

public static class MarkdownExport
{
    public static void Write(string selectedPath, byte[] bytes, string vaultRoot)
    {
        var path = Path.GetFullPath(selectedPath);
        var root = Path.TrimEndingDirectorySeparator(Path.GetFullPath(vaultRoot));
        if (Path.GetExtension(path).ToLowerInvariant() is not ".md" and not ".markdown")
            throw new ArgumentException("Select a Markdown file.");
        if (path.Equals(root, StringComparison.OrdinalIgnoreCase) ||
            path.StartsWith(root + Path.DirectorySeparatorChar, StringComparison.OrdinalIgnoreCase))
            throw new UnauthorizedAccessException("Export must be outside the managed vault.");
        // Reject aliases before writing so a selected junction cannot reach the vault.
        for (var current = path; !string.IsNullOrEmpty(current); current = Path.GetDirectoryName(current))
        {
            if ((File.Exists(current) || Directory.Exists(current)) &&
                (File.GetAttributes(current) & FileAttributes.ReparsePoint) != 0)
                throw new UnauthorizedAccessException("Export through a symbolic link is unsupported.");
            if (new FileInfo(current).LinkTarget is not null)
                throw new UnauthorizedAccessException("Export through a symbolic link is unsupported.");
        }
        var temporary = Path.Combine(Path.GetDirectoryName(path)!, ".gitpad-export-" + Guid.NewGuid().ToString("N") + ".tmp");
        try
        {
            using (var stream = new FileStream(temporary, FileMode.CreateNew, FileAccess.Write, FileShare.None))
            {
                stream.Write(bytes);
                stream.Flush(flushToDisk: true);
            }
            File.Move(temporary, path, overwrite: true);
        }
        finally
        {
            if (File.Exists(temporary)) File.Delete(temporary);
        }
    }
}
