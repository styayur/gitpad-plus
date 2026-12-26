// SPDX-License-Identifier: AGPL-3.0-only
using System.Text.Json;
using GitPadPlus.Core;

namespace GitPadPlus.App;
public sealed class MainPage : ContentPage
{
    private readonly HybridWebView editor;
    private readonly Task<Bridge> bridge;
    private readonly RequestQueue requests = new();
    private static readonly object vaultGate=new();
    private static VaultStore? sharedVault;
    private VaultStore? openedVault;
    private Action? detach;
#if WINDOWS
    private WindowAppearance? appearance;
    private bool appearanceReady;
    public void AttachAppearance(Microsoft.UI.Xaml.Window window,TitleBar titleBar) => appearance = new WindowAppearance(window,titleBar, message=>{if(appearanceReady)editor.SendRawMessage(message);});
#endif
    public bool HasUnsavedChanges => bridge.IsCompletedSuccessfully && bridge.Result.HasUnsavedChanges;
    public event Action? Flushed;
    public MainPage()
    {
        StartupTrace.Mark("page.ctor.start");
#if ANDROID
        // MAUI 10 defaults to edge-to-edge; include soft-input insets so the
        // real HybridWebView viewport shrinks above Android's software keyboard.
        SafeAreaEdges=Microsoft.Maui.SafeAreaEdges.All;
#endif
        var overrideVault=Environment.GetEnvironmentVariable("GITPAD_ACCEPTANCE_VAULT");
#if ANDROID
        // Android's OS-provided /data/user/0 alias can itself be a symlink.
        // Resolve the trusted app-private base before applying VaultStore's
        // unchanged rejection of links inside the managed vault and its parents.
        var appData=Android.App.Application.Context.FilesDir?.CanonicalPath??throw new InvalidOperationException("Private application data directory unavailable.");
#else
        var appData=FileSystem.AppDataDirectory;
#endif
#if ANDROID
        var trustedBase=overrideVault is null?appData:null;
#else
        string? trustedBase=null;
#endif
        var vaultPath=Path.GetFullPath(overrideVault??Path.Combine(appData,"Vault"));
        // The pair is authoritative on disk; opening it and refreshing the
        // disposable index is file work that does not need the UI thread.
        // The WebView below is created in parallel instead of after it.
        var vaultTask=Task.Run(()=>{
            VaultStore vault;
            lock(vaultGate){sharedVault??=VaultStore.OpenMonitored(vaultPath,trustedPlatformBase:trustedBase);if(sharedVault.Root!=vaultPath)throw new InvalidOperationException("The process already owns a different vault.");vault=sharedVault;}
            Volatile.Write(ref openedVault,vault);
            StartupTrace.Mark("index.open");
            StartupTrace.Mark("vault.ready");
            return vault;
        });
        editor = new HybridWebView { HybridRoot = "wwwroot", DefaultFile = "index.html" };
        StartupTrace.Mark("webview.created");
        var images = new ImageResources(vaultTask);
        editor.WebResourceRequested += images.Handle;
        var attached=true;
        var ready=false;
        VaultStore.IndexMonitor? monitor=null;
        void StartMonitoring()
        {
            if (monitor != null || Volatile.Read(ref openedVault) is not { } store) return;
            monitor = new(store, (state, count, total, changed) =>
            {
                MainThread.BeginInvokeOnMainThread(() =>
                {
                    if (!attached || monitor is null) return;
                    if (state is "ready" or "polling") StartupTrace.Mark("index.ready");
                    editor.SendRawMessage(JsonSerializer.Serialize(new {type="index-state",state,count,total,changed}));
                });
            });
        }
        void StopMonitoring()
        {
            if (monitor is not null) _ = monitor.DisposeAsync();
            monitor = null;
        }
        void ApplyTheme(){if(Volatile.Read(ref openedVault) is not { } vault||Application.Current is not { } app)return;app.UserAppTheme=vault.GetSettings().Theme switch{"light"=>AppTheme.Light,"dark"=>AppTheme.Dark,_=>AppTheme.Unspecified};
#if WINDOWS
            appearance?.Refresh();
#endif
#if ANDROID
            MainActivity.UpdateSystemBars();
#endif
        }
        Action<string> stateChanged=state => MainThread.BeginInvokeOnMainThread(() => {if(!attached)return;if(state=="Visible")StartupTrace.Mark("app.visible");else if(state=="Ready"){ready=true;StartupTrace.Mark("workspace.restored");StartupTrace.Mark("app.ready");Activate();StartMonitoring();
#if WINDOWS
            appearanceReady=true;
            appearance?.Refresh();
#endif
        }else if(state=="Cleared")StopMonitoring();else if(state=="CheckIndex")monitor?.Invalidate();else if(state=="Flushed")Flushed?.Invoke();else if(state=="EditorReady")StartupTrace.Mark("editor.ready");else if(state=="Settings")ApplyTheme();});
        bridge=Task.Run(()=>{
            var vault=vaultTask.GetAwaiter().GetResult();
            using var registry=typeof(MainPage).Assembly.GetManifestResourceStream("GitPadPlus.PackagedPlugins.json")??throw new InvalidOperationException("Packaged plugin registry missing.");
            Func<string, byte[], string?>? saveMarkdown = null;
#if WINDOWS
            saveMarkdown = (filename, bytes) => NativeFilePicker.SaveMarkdown(filename, bytes, Window, vault.Root);
#endif
            var created=new Bridge(vault,JsonSerializer.Deserialize(registry,DataJson.Default.PackagedPluginArray),NativeClipboard.ReadImage,NativeFilePicker.Pick,saveMarkdown) { ImagePrefix = images.Prefix };
            // Subscribe before the first RPC can observe Ready so the trace
            // mark and activation routing cannot race the opening task.
            created.StateChanged+=stateChanged;
            MainThread.BeginInvokeOnMainThread(()=>{try{ApplyTheme();}catch(Exception ex)when(ex is IOException or JsonException){/* Settings RPC reports retained corrupt data without blocking the editor. */}});
            return created;
        });
        Action? showNativeCalendar=null;
#if WINDOWS
        var editorHost=new Grid();editorHost.Add(editor);
        var nativeFileDrop=new NativeFileDrop(editorHost,editor,()=>vaultTask.GetAwaiter().GetResult());
#endif
        editor.RawMessageReceived += async (_, args) =>
        {
            var message = args.Message;
            if (message is null||!attached) return;
            if(message=="{\"type\":\"show-native-calendar\"}")
            {
                MainThread.BeginInvokeOnMainThread(()=>{if(attached)showNativeCalendar?.Invoke();});
                return;
            }
            var queued = System.Diagnostics.Stopwatch.GetTimestamp();
            var response = await requests.RunAsync(message, async lane =>
            {
                var handler = await bridge.ConfigureAwait(false);
                return await Task.Run(() =>
                {
                    var start = System.Diagnostics.Stopwatch.GetTimestamp();
                    var result = handler.Handle(message);
                    StartupTrace.Request(queued, start, message, result, lane);
                    return result;
                }).ConfigureAwait(false);
            });
            MainThread.BeginInvokeOnMainThread(() => {if(attached)editor.SendRawMessage(response);});
        };
        void Activate() => MainThread.BeginInvokeOnMainThread(()=>{if(attached&&ready&&ActivationRouter.Take() is string uri)editor.SendRawMessage(JsonSerializer.Serialize(new {type="navigate",uri}));});
        ActivationRouter.Changed+=Activate;
        detach=()=>{attached=false;StopMonitoring();editor.WebResourceRequested-=images.Handle;ActivationRouter.Changed-=Activate;if(bridge.IsCompletedSuccessfully)bridge.Result.StateChanged-=stateChanged;
#if WINDOWS
            ExitDiagnostics.Record("detach.started");
            nativeFileDrop.Dispose();
            appearanceReady=false;
            appearance?.Dispose();
            ExitDiagnostics.Record("detach.completed");
#endif
        };
        var nativeCalendar = new CalendarHost { HeightRequest = 300, IsVisible=false };
        nativeCalendar.DateSelected += date => editor.SendRawMessage(JsonSerializer.Serialize(new { type = "native-date", date = date.ToString("yyyy-MM-dd") }));
#if WINDOWS
            var calendar=new Microsoft.UI.Xaml.Controls.CalendarView{SelectionMode=Microsoft.UI.Xaml.Controls.CalendarViewSelectionMode.Single,IsTodayHighlighted=true};
            calendar.SelectedDatesChanged+=(_,_)=>{if(calendar.SelectedDates.Count>0)editor.SendRawMessage(JsonSerializer.Serialize(new{type="native-date",date=calendar.SelectedDates[0].ToString("yyyy-MM-dd")}));};
            var acrylic=new Microsoft.UI.Xaml.Media.AcrylicBrush{TintOpacity=0.8};
            var style=new Microsoft.UI.Xaml.Style(typeof(Microsoft.UI.Xaml.Controls.FlyoutPresenter));
            style.Setters.Add(new Microsoft.UI.Xaml.Setter(Microsoft.UI.Xaml.Controls.Control.BackgroundProperty,acrylic));
            var flyout=new Microsoft.UI.Xaml.Controls.Flyout{Content=calendar,FlyoutPresenterStyle=style};
            flyout.Opening+=(_,_)=>{
                var dark=App.EffectiveTheme==AppTheme.Dark;
                var color=Microsoft.UI.ColorHelper.FromArgb(255,dark?(byte)48:(byte)245,dark?(byte)49:(byte)246,dark?(byte)54:(byte)248);
                var highContrast=appearance?.HighContrast??false;
                if(highContrast)color=new Windows.UI.ViewManagement.UISettings().GetColorValue(Windows.UI.ViewManagement.UIColorType.Background);
                acrylic.TintColor=color;acrylic.FallbackColor=color;acrylic.AlwaysUseFallback=highContrast;
            };
            showNativeCalendar=()=>{if(editor.Handler?.PlatformView is Microsoft.UI.Xaml.FrameworkElement anchor)flyout.ShowAt(anchor);};
#else
        showNativeCalendar=()=>nativeCalendar.IsVisible=!nativeCalendar.IsVisible;
#endif
        var grid = new Grid { RowDefinitions = { new RowDefinition(GridLength.Auto), new RowDefinition(GridLength.Star) } };
#if ANDROID
        // The layout owning the WebView must opt in too: Layout defaults to
        // Container, which deliberately permits content underneath the IME.
        grid.SafeAreaEdges=Microsoft.Maui.SafeAreaEdges.All;
#endif
        grid.Add(nativeCalendar, 0, 0);
#if WINDOWS
        grid.Add(editorHost, 0, 1);
#else
        grid.Add(editor, 0, 1);
#endif
        Content = grid;
        StartupTrace.Mark("page.ctor.end");
    }
    public void RequestFlush() => MainThread.BeginInvokeOnMainThread(() => editor.SendRawMessage("{\"type\":\"flush\"}"));
    public void Detach()=>Interlocked.Exchange(ref detach,null)?.Invoke();
}
