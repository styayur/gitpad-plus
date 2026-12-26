// SPDX-License-Identifier: AGPL-3.0-only
using GitPadPlus.Core;

namespace GitPadPlus.App;

// The prefix is private to a single WebView. Only same-origin image GETs
// can reach this handler. Never mount the vault or hand a file path to JS.
internal sealed class ImageResources(Task<VaultStore> vault)
{
    private readonly SemaphoreSlim slots = new(2, 2);
    internal string Prefix { get; } = "/__gitpad_images/" + Guid.NewGuid().ToString("N") + "/";

    internal void Handle(object? sender, WebViewWebResourceRequestedEventArgs request)
    {
        var uri = request.Uri;
        if (!uri.IsAbsoluteUri || !uri.AbsolutePath.StartsWith(Prefix, StringComparison.Ordinal)) return;
        request.Handled = true;
        if (request.Method != "GET" || uri.Scheme != Uri.UriSchemeHttps || uri.Host != "0.0.0.1" ||
            !uri.IsDefaultPort || uri.UserInfo.Length != 0 || uri.Query.Length != 0 || uri.Fragment.Length != 0)
        {
            request.SetResponse(403, "Forbidden");
            return;
        }
        string path = "../Assets/" + uri.AbsolutePath[Prefix.Length..];
        string mime;
        try { mime = VaultStore.ImageType(path); }
        catch (UnauthorizedAccessException) { request.SetResponse(404, "Not Found"); return; }
        request.SetResponse(200, "OK", new Dictionary<string,string>
        {
            ["Content-Type"] = mime,
            ["Cache-Control"] = "no-store",
            ["X-Content-Type-Options"] = "nosniff",
            ["Cross-Origin-Resource-Policy"] = "same-origin"
        }, OpenAsync(path));
    }

    private async Task<Stream?> OpenAsync(string path)
    {
        await slots.WaitAsync().ConfigureAwait(false);
        try
        {
            var store = await vault.ConfigureAwait(false);
            var bytes = await Task.Run(() => store.ReadImage(path)).ConfigureAwait(false);
            StartupTrace.Mark("image.response", $"bytes={bytes.Length}");
            return new MemoryStream(bytes, writable:false);
        }
        catch (Exception ex) when (ex is IOException or UnauthorizedAccessException or ArgumentException)
        {
            // An empty stream cannot decode as a valid image or expose source bytes.
            StartupTrace.Mark("image.rejected");
            return Stream.Null;
        }
        finally { slots.Release(); }
    }
}
