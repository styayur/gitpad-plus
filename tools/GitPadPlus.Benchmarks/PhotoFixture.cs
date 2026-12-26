// SPDX-License-Identifier: AGPL-3.0-only
using System.Buffers.Binary;
using System.IO.Compression;

namespace GitPadPlus.Benchmarks;

// An offline 8-bit grayscale PNG. The paths and pixels differ, so a run
// cannot satisfy this workload by decoding the same tiny asset repeatedly.
internal static class PhotoFixture
{
    public static byte[] Create(int seed, int index)
    {
        const int width = 2048, height = 1536;
        using var png = new MemoryStream();
        png.Write([137, 80, 78, 71, 13, 10, 26, 10]);
        var header = new byte[13];
        BinaryPrimitives.WriteInt32BigEndian(header, width);
        BinaryPrimitives.WriteInt32BigEndian(header.AsSpan(4), height);
        header[8] = 8;
        Chunk(png, "IHDR"u8, header);
        using var pixels = new MemoryStream();
        using (var zlib = new ZLibStream(pixels, CompressionLevel.Fastest, true))
        {
            var row = new byte[width + 1];
            for (int y = 0; y < height; y++)
            {
                for (int x = 0; x < width; x++)
                    row[x + 1] = (byte)((seed + 13 * index + x / 8 + y / (index + 1)) & 255);
                zlib.Write(row);
            }
        }
        Chunk(png, "IDAT"u8, pixels.ToArray());
        Chunk(png, "IEND"u8, []);
        return png.ToArray();
    }

    private static void Chunk(Stream png, ReadOnlySpan<byte> type, ReadOnlySpan<byte> payload)
    {
        Span<byte> field = stackalloc byte[4];
        BinaryPrimitives.WriteInt32BigEndian(field, payload.Length);
        png.Write(field);
        png.Write(type);
        png.Write(payload);
        uint crc = uint.MaxValue;
        foreach (var part in new[] { type.ToArray(), payload.ToArray() })
        foreach (byte b in part)
        {
            crc ^= b;
            for (int bit = 0; bit < 8; bit++)
                crc = (crc >> 1) ^ ((crc & 1) == 1 ? 0xedb88320u : 0);
        }
        BinaryPrimitives.WriteUInt32BigEndian(field, ~crc);
        png.Write(field);
    }
}
