// SPDX-License-Identifier: AGPL-3.0-only
using System.Security.Cryptography;
using System.Text.RegularExpressions;

namespace GitPadPlus.Core;

public sealed partial class VaultStore
{
    [GeneratedRegex(@"\A\.\./Assets/([a-f0-9]{64})(\.png|\.jpg|\.gif)\z", RegexOptions.CultureInvariant)]
    private static partial Regex ImageReference();

    public static string ImageType(string path) => ImageReference().Match(path) is {Success:true} match
        ? match.Groups[2].Value switch { ".png" => "image/png", ".jpg" => "image/jpeg", _ => "image/gif" }
        : throw new UnauthorizedAccessException("Invalid image reference.");

    public byte[] ReadImage(string relative)
    {
        // Always construct the path locally. Never interpret arbitrary markup as a filename.
        string mime = ImageType(relative);
        byte[] bytes;
        lock (gate)
        {
            using var file = new FileStream(Safe("Assets", Path.GetFileName(relative)), FileMode.Open, FileAccess.Read, FileShare.Read);
            if (file.Length is 0 or > 16_000_000) throw new RecoveryRequiredException("Unexpected image length.");
            bytes = new byte[checked((int)file.Length)];
            file.ReadExactly(bytes);
        }
        var name = Path.GetFileNameWithoutExtension(relative);
        if (Convert.ToHexStringLower(SHA256.HashData(bytes)) != name)
            throw new RecoveryRequiredException("Asset content changed. File retained.");
        var valid = mime switch
        {
            "image/png" => bytes.AsSpan().StartsWith(new byte[] {137,80,78,71,13,10,26,10}),
            "image/jpeg" => bytes.AsSpan().StartsWith(new byte[] {255,216,255}),
            _ => bytes.AsSpan().StartsWith("GIF87a"u8) || bytes.AsSpan().StartsWith("GIF89a"u8)
        };
        if (!valid) throw new RecoveryRequiredException("Asset type mismatch.");
        return bytes;
    }
}
