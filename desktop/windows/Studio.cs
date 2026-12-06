using System;
using System.Diagnostics;
using System.Drawing;
using System.IO;
using System.Runtime.InteropServices;
using System.Threading;
using System.Threading.Tasks;
using System.Windows.Forms;
using Microsoft.Web.WebView2.Core;
using Microsoft.Web.WebView2.WinForms;

[assembly: System.Reflection.AssemblyVersion("0.3.5.0")]
[assembly: System.Reflection.AssemblyFileVersion("0.3.5.0")]

internal static class Program
{
    internal const string MutexName = @"Local\FAI.Studio.Desktop";
    internal static readonly string State = Path.Combine(
        Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData), "F-AI Studio");

    [STAThread]
    private static void Main()
    {
        Application.EnableVisualStyles();
        Application.SetCompatibleTextRenderingDefault(false);
        bool first;
        using (var mutex = new Mutex(true, MutexName, out first))
        {
            if (!first)
            {
                MessageBox.Show("工作台已在运行。", "F-AI Studio");
                return;
            }

            try
            {
                Directory.CreateDirectory(State);
                using (var lease = new FileStream(Path.Combine(State, "desktop.lock"),
                    FileMode.OpenOrCreate, FileAccess.ReadWrite, FileShare.None))
                using (var window = new StudioWindow())
                {
                    Application.Run(window);
                }
            }
            catch (Exception error)
            {
                MessageBox.Show("无法启动工作台。\n" + error.Message, "F-AI Studio",
                    MessageBoxButtons.OK, MessageBoxIcon.Error);
            }
        }
    }
}

internal sealed class StudioWindow : Form
{
    [DllImport("dwmapi.dll")]
    private static extern int DwmSetWindowAttribute(IntPtr window, int attribute, ref int value, int size);
    [DllImport("user32.dll")]
    private static extern bool SetWindowPos(IntPtr window, IntPtr insertAfter, int x, int y, int width, int height, uint flags);

    [StructLayout(LayoutKind.Sequential)]
    private struct Position { public int X, Y; }
    [StructLayout(LayoutKind.Sequential)]
    private struct WindowLimits { public Position Reserved, MaxSize, MaxPosition, MinTrack, MaxTrack; }
    private const int CalculateClient = 0x83, HitTest = 0x84, GetSizeLimits = 0x24;

    private static readonly Color ChromeBackground = Color.FromArgb(24, 26, 32);
    private readonly Label status = new Label { Dock = DockStyle.Fill, TextAlign = ContentAlignment.MiddleCenter,
        Text = "正在启动工作台…", BackColor = ChromeBackground, ForeColor = Color.FromArgb(231, 233, 239) };
    private readonly WebView2 web = new WebView2 { Dock = DockStyle.Fill, Visible = false };
    private Uri local = new Uri("http://127.0.0.1:18261/");
    private Uri remoteOrigin;
    private DesktopConfig desktopConfig;
    private Process backend;
    private volatile bool stopping;
    private readonly Stopwatch startup = Stopwatch.StartNew();
    private readonly bool measure = Environment.GetEnvironmentVariable("FAI_DESKTOP_MEASURE") == "1";
    private readonly object logLock = new object();
    private bool loggedView;

    private sealed class DesktopConfig
    {
        public string Mode = "local";
        public string WebUrl = "";
        public string ApiBaseUrl = "";
        public string AdminApiBaseUrl = "";
        public string AuthMode = "";
    }

    private static string ReadJsonField(string json, string key)
    {
        var m = System.Text.RegularExpressions.Regex.Match(json, @"""" + key + @"""\s*:\s*""([^""\\]*(?:\\.[^""\\]*)*)""");
        return m.Success ? m.Groups[1].Value.Replace(@"\/", "/").Trim() : "";
    }

    private static DesktopConfig LoadDesktopConfig()
    {
        var cfg = new DesktopConfig();
        foreach (string path in new[] { Path.Combine(Program.State, "desktop-config.json"), Path.Combine(AppDomain.CurrentDomain.BaseDirectory, "desktop-config.json") })
        {
            if (!File.Exists(path)) continue;
            try
            {
                string raw = File.ReadAllText(path);
                string mode = ReadJsonField(raw, "mode").ToLowerInvariant();
                if (mode == "local" || mode == "remote") cfg.Mode = mode;
                cfg.WebUrl = ReadJsonField(raw, "webUrl");
                cfg.ApiBaseUrl = ReadJsonField(raw, "apiBaseUrl");
                cfg.AdminApiBaseUrl = ReadJsonField(raw, "adminApiBaseUrl");
                cfg.AuthMode = ReadJsonField(raw, "authMode");
                return cfg;
            }
            catch (IOException) { }
        }
        return cfg;
    }

    internal StudioWindow()
    {
        Text = "F-AI Studio";
        Icon = System.Drawing.Icon.ExtractAssociatedIcon(Application.ExecutablePath);
        ShowIcon = true;
        FormBorderStyle = FormBorderStyle.None;
        Size = new Size(1360, 880);
        MinimumSize = new Size(840, 620);
        StartPosition = FormStartPosition.CenterScreen;
        BackColor = ChromeBackground;
        Controls.Add(status);
        Controls.Add(web);
        Shown += LoadWorkspace;
    }

    protected override CreateParams CreateParams
    {
        get
        {
            var parameters = base.CreateParams;
            const int resizable = 0x00040000, systemMenu = 0x00080000;
            const int minimize = 0x00020000, maximize = 0x00010000;
            parameters.Style |= resizable | systemMenu | minimize | maximize;
            return parameters;
        }
    }

    protected override void OnHandleCreated(EventArgs e)
    {
        base.OnHandleCreated(e);
        int noBorder = unchecked((int)0xfffffffe);
        DwmSetWindowAttribute(Handle, 34, ref noBorder, sizeof(int));
        SetWindowPos(Handle, IntPtr.Zero, 0, 0, 0, 0, 0x37);
    }

    protected override void WndProc(ref Message message)
    {
        if (message.Msg == CalculateClient && message.WParam != IntPtr.Zero)
        {
            message.Result = IntPtr.Zero;
            return;
        }
        base.WndProc(ref message);
        if (message.Msg == GetSizeLimits && message.LParam != IntPtr.Zero)
        {
            var screen = Screen.FromHandle(message.HWnd);
            var work = screen.WorkingArea;
            var bounds = screen.Bounds;
            var limits = (WindowLimits)Marshal.PtrToStructure(message.LParam, typeof(WindowLimits));
            limits.MaxPosition.X = work.Left - bounds.Left;
            limits.MaxPosition.Y = work.Top - bounds.Top;
            limits.MaxSize.X = work.Width;
            limits.MaxSize.Y = work.Height;
            Marshal.StructureToPtr(limits, message.LParam, false);
        }
        if (message.Msg != HitTest || WindowState != FormWindowState.Normal || message.Result != (IntPtr)1) return;
        long coordinates = message.LParam.ToInt64();
        var point = PointToClient(new Point((short)coordinates, (short)(coordinates >> 16)));
        int grip = Math.Max(6, SystemInformation.FrameBorderSize.Width);
        bool left = point.X < grip, right = point.X >= ClientSize.Width - grip;
        bool top = point.Y < grip, bottom = point.Y >= ClientSize.Height - grip;
        if (top) message.Result = (IntPtr)(left ? 13 : right ? 14 : 12);
        else if (bottom) message.Result = (IntPtr)(left ? 16 : right ? 17 : 15);
        else if (left || right) message.Result = (IntPtr)(left ? 10 : 11);
    }

    private async Task InitializeBrowser()
    {
        var profile = Path.Combine(Program.State, "browser");
        var environment = await CoreWebView2Environment.CreateAsync(null, profile, null);
        if (IsDisposed) return;
        await web.EnsureCoreWebView2Async(environment);
        var manifest = Path.Combine(AppDomain.CurrentDomain.BaseDirectory, "build-info.json");
        var revision = File.Exists(manifest) ? System.Text.RegularExpressions.Regex.Match(
            File.ReadAllText(manifest), @"""sourceCommit""\s*:\s*""([a-f0-9]{40})""").Groups[1].Value : "";
        if (revision.Length == 0) revision = Application.ProductVersion;
        var refresh = Path.Combine(Program.State, "desktop-ui-revision");
        if (!IsDisposed && (!File.Exists(refresh) || File.ReadAllText(refresh) != revision))
        {
            await web.CoreWebView2.Profile.ClearBrowsingDataAsync(CoreWebView2BrowsingDataKinds.DiskCache);
            File.WriteAllText(refresh, revision);
        }
        RecordTiming("webview-ready");
    }

    private void RecordTiming(string phase, string backendTiming = null)
    {
        if (!measure) return;
        try
        {
            lock (logLock) File.AppendAllText(Path.Combine(Program.State, "desktop-startup.log"),
                phase + "=" + startup.ElapsedMilliseconds + (backendTiming == null ? "" : " " + backendTiming) + Environment.NewLine);
        }
        catch (IOException) { }
        catch (UnauthorizedAccessException) { }
    }

    private async void LoadWorkspace(object sender, EventArgs args)
    {
        try
        {
            desktopConfig = LoadDesktopConfig();
            bool remoteMode = desktopConfig.Mode == "remote" && !string.IsNullOrEmpty(desktopConfig.WebUrl);
            if (remoteMode)
            {
                Uri candidate;
                if (!Uri.TryCreate(desktopConfig.WebUrl, UriKind.Absolute, out candidate) ||
                    (candidate.Scheme != Uri.UriSchemeHttps && !(candidate.Scheme == Uri.UriSchemeHttp && candidate.IsLoopback)))
                    throw new InvalidOperationException("remote webUrl 必须使用 HTTPS 或本机回环 HTTP。");
                remoteOrigin = candidate;
                await InitializeBrowser();
            }
            else
            {
                await Task.WhenAll(StartBackend(), InitializeBrowser());
            }
            if (IsDisposed) return;
            web.DefaultBackgroundColor = ChromeBackground;
            web.CoreWebView2.Settings.IsWebMessageEnabled = true;
            web.CoreWebView2.Settings.IsNonClientRegionSupportEnabled = true;
            web.CoreWebView2.Settings.AreHostObjectsAllowed = false;
            web.CoreWebView2.Settings.AreDevToolsEnabled = false;
            web.CoreWebView2.WebMessageReceived += HandleWindowCommand;
            web.CoreWebView2.NavigationStarting += (origin, e) => {
                Uri target;
                e.Cancel = !Uri.TryCreate(e.Uri, UriKind.Absolute, out target) || !IsLocal(target);
            };
            web.CoreWebView2.NewWindowRequested += OpenExternal;
            web.CoreWebView2.NavigationCompleted += (origin, e) => {
                if (e.IsSuccess)
                {
                    web.Visible = true;
                    status.Visible = false;
                }
                else if (status.Visible && e.WebErrorStatus != CoreWebView2WebErrorStatus.OperationCanceled)
                    ShowFailure("工作台页面加载失败。");
            };
            RecordTiming("navigate");
            web.Source = remoteMode ? remoteOrigin : local;
        }
        catch (WebView2RuntimeNotFoundException)
        {
            if (!IsDisposed) ShowFailure("请安装 Microsoft Edge WebView2 Runtime 后重新启动工作台。");
        }
        catch (Exception error)
        {
            if (!IsDisposed) ShowFailure(error.Message);
        }
    }

    private bool IsLocal(Uri target)
    {
        var anchor = remoteOrigin ?? local;
        return target.Scheme == anchor.Scheme && target.Host == anchor.Host && target.Port == anchor.Port;
    }

    private void HandleWindowCommand(object sender, CoreWebView2WebMessageReceivedEventArgs e)
    {
        Uri source;
        var anchor = remoteOrigin ?? local;
        if (!Uri.TryCreate(e.Source, UriKind.Absolute, out source) || source.Host != anchor.Host || source.Port != anchor.Port) return;
        string command;
        try { command = e.TryGetWebMessageAsString(); }
        catch (ArgumentException) { return; }
        if (command == "minimize") WindowState = FormWindowState.Minimized;
        if (command == "maximize") WindowState = WindowState == FormWindowState.Maximized ? FormWindowState.Normal : FormWindowState.Maximized;
        if (command == "close") Close();
        if (command == "view-ready" && !loggedView)
        {
            loggedView = true;
            RecordTiming("view-ready");
        }
    }

    private void OpenExternal(object sender, CoreWebView2NewWindowRequestedEventArgs e)
    {
        e.Handled = true;
        Uri url;
        if (!e.IsUserInitiated || !Uri.TryCreate(e.Uri, UriKind.Absolute, out url) || url.Scheme != Uri.UriSchemeHttps)
            return;
        try { Process.Start(new ProcessStartInfo(url.AbsoluteUri) { UseShellExecute = true }); }
        catch (System.ComponentModel.Win32Exception error)
        {
            MessageBox.Show(this, error.Message, "F-AI Studio", MessageBoxButtons.OK, MessageBoxIcon.Error);
        }
    }

    private async Task StartBackend()
    {
        string app = Path.Combine(AppDomain.CurrentDomain.BaseDirectory, "app");
        string tools = Path.Combine(app, "media");
        var start = new ProcessStartInfo(Path.Combine(app, "node.exe"), @"src\local-studio.js") {
            WorkingDirectory = Path.Combine(app, "backend"),
            UseShellExecute = false,
            CreateNoWindow = true,
            RedirectStandardInput = true,
            RedirectStandardOutput = true,
            RedirectStandardError = true
        };
        start.EnvironmentVariables.Remove("NODE_OPTIONS");
        start.EnvironmentVariables.Remove("NODE_PATH");
        start.EnvironmentVariables["FAI_DESKTOP_STATE_DIR"] = Path.Combine(Program.State, "data");
        start.EnvironmentVariables["FAI_DESKTOP_TRIAL"] = "1";
#if FAI_USER_DESKTOP
        start.EnvironmentVariables["FAI_SERVE_STUDIO"] = "user";
#endif
        start.EnvironmentVariables["NODE_COMPILE_CACHE"] = Path.Combine(Program.State, "node-compile-cache");
        start.EnvironmentVariables["FAI_LOCAL_STUDIO_PORT"] = local.Port.ToString();
        start.EnvironmentVariables["VIDEO_FFMPEG_PATH"] = Path.Combine(tools, "ffmpeg.exe");
        start.EnvironmentVariables["VIDEO_FFPROBE_PATH"] = Path.Combine(tools, "ffprobe.exe");
        start.EnvironmentVariables["VIDEO_EXPORT_ENCODER"] = "libopenh264";
        if (desktopConfig != null && !string.IsNullOrEmpty(desktopConfig.ApiBaseUrl)) start.EnvironmentVariables["FAI_USER_API_URL"] = desktopConfig.ApiBaseUrl;
        if (desktopConfig != null && !string.IsNullOrEmpty(desktopConfig.AdminApiBaseUrl)) start.EnvironmentVariables["FAI_ADMIN_API_URL"] = desktopConfig.AdminApiBaseUrl;
        if (desktopConfig != null && !string.IsNullOrEmpty(desktopConfig.AuthMode)) start.EnvironmentVariables["FAI_AUTH_MODE"] = desktopConfig.AuthMode;

        var ready = new TaskCompletionSource<Uri>();
        const string readyPrefix = "Studio desktop ready at ";
        var trialEntry = new Uri(local, "?desktopTrial=1");
        backend = new Process { StartInfo = start, EnableRaisingEvents = true };
        backend.OutputDataReceived += (sender, e) => {
            if (e.Data == readyPrefix + local.AbsoluteUri || e.Data == readyPrefix + trialEntry.AbsoluteUri)
            {
                RecordTiming("backend-ready");
                ready.TrySetResult(e.Data == readyPrefix + trialEntry.AbsoluteUri ? trialEntry : local);
            }
            else if (e.Data != null && e.Data.StartsWith("Studio timing ", StringComparison.Ordinal))
                RecordTiming("backend", e.Data.Substring("Studio timing ".Length));
        };
        backend.ErrorDataReceived += (sender, e) => {
            if (String.IsNullOrEmpty(e.Data)) return;
            try { File.AppendAllText(Path.Combine(Program.State, "studio.log"), e.Data + Environment.NewLine); }
            catch (IOException) { }
            catch (UnauthorizedAccessException) { }
        };
        backend.Exited += (sender, e) => {
            if (!ready.TrySetResult(null) && !stopping)
            {
                try { BeginInvoke((Action)(() => ShowFailure("本地服务已停止。请重新打开工作台。"))); }
                catch (InvalidOperationException) { }
            }
        };
        if (!backend.Start()) throw new InvalidOperationException("无法启动本地服务。");
        backend.BeginOutputReadLine();
        backend.BeginErrorReadLine();

        if (await Task.WhenAny(ready.Task, Task.Delay(TimeSpan.FromSeconds(40))) != ready.Task || ready.Task.Result == null)
            throw new InvalidOperationException("本地服务启动失败。请检查端口 18261 和日志。\n" +
                Path.Combine(Program.State, "studio.log"));
        local = ready.Task.Result;
    }

    private void ShowFailure(string message)
    {
        StopBackend();
        web.Visible = false;
        status.Text = message;
        status.Visible = true;
    }

    private void StopBackend()
    {
        if (backend == null) return;
        stopping = true;
        try
        {
            if (!backend.HasExited)
            {
                try { backend.StandardInput.Close(); }
                catch (IOException) { }
                if (!backend.WaitForExit(15000) && !backend.HasExited)
                {
                    backend.Kill();
                    backend.WaitForExit(5000);
                }
            }
        }
        catch (InvalidOperationException) { }
        catch (System.ComponentModel.Win32Exception) { }
        finally { backend.Dispose(); backend = null; }
    }

    protected override void OnFormClosed(FormClosedEventArgs e)
    {
        StopBackend();
        base.OnFormClosed(e);
    }
}
