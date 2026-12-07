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

[assembly: System.Reflection.AssemblyVersion("0.3.7.0")]
[assembly: System.Reflection.AssemblyFileVersion("0.3.7.0")]

internal static class Program
{
    internal static readonly string UserDirectory = Path.Combine(
        Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData), "F-AI Studio");
    internal static bool CloudMode { get; private set; }
    internal static string State { get { return CloudMode ? UserDirectory : Path.Combine(UserDirectory, "device-trial"); } }

    [STAThread]
    private static void Main(string[] args)
    {
        CloudMode = Array.Exists(args, arg => String.Equals(arg, "--cloud", StringComparison.OrdinalIgnoreCase));
        if (!CloudMode) Environment.SetEnvironmentVariable("WEBVIEW2_USER_DATA_FOLDER", null);
        Application.EnableVisualStyles();
        Application.SetCompatibleTextRenderingDefault(false);
        bool first;
        string mutexName = CloudMode ? @"Local\FAI.Studio.Desktop" : @"Local\FAI.Studio.DeviceTrial";
        using (var mutex = new Mutex(true, mutexName, out first))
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

internal sealed partial class StudioWindow : Form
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

    private readonly DesktopStartup status = new DesktopStartup();
    private readonly WebView2 web = new WebView2 { Dock = DockStyle.Fill, Visible = false };
    private Uri local = new Uri("http://127.0.0.1:18261/");
    private Uri remoteOrigin;
    private Process backend;
    private volatile bool stopping;
    private readonly Stopwatch startup = Stopwatch.StartNew();
    private readonly bool measure = Environment.GetEnvironmentVariable("FAI_DESKTOP_MEASURE") == "1";
    private readonly object logLock = new object();
    private bool loggedView;

    private static string ReadJsonField(string json, string key)
    {
        var m = System.Text.RegularExpressions.Regex.Match(json, @"""" + key + @"""\s*:\s*""([^""\\]*(?:\\.[^""\\]*)*)""");
        return m.Success ? m.Groups[1].Value.Replace(@"\/", "/").Trim() : "";
    }

    private static string LoadCloudUrl()
    {
        string install = AppDomain.CurrentDomain.BaseDirectory;
        foreach (string path in new[] { Path.Combine(Program.UserDirectory, "desktop-config.json"), Path.Combine(install, "desktop-config.json") })
        {
            if (!File.Exists(path)) continue;
            try
            {
                string raw = File.ReadAllText(path);
                string url = ReadJsonField(raw, "webUrl");
                if (String.Equals(ReadJsonField(raw, "mode"), "remote", StringComparison.OrdinalIgnoreCase) && url.Length > 0)
                    return url;
            }
            catch (IOException) { }
        }
        string manifest = Path.Combine(install, "build-info.json");
        string fallback = File.Exists(manifest) ? ReadJsonField(File.ReadAllText(manifest), "cloudWebUrl") : "";
        if (fallback.Length == 0) throw new InvalidOperationException("请在用户 desktop-config.json 中设置云端工作台地址。");
        return fallback;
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
        BackColor = status.BackColor;
        Controls.Add(status);
        Controls.Add(web);
        web.SizeChanged += (sender, args) => RefreshPanelBrowserVisibility();
        Shown += LoadWorkspace;
        Shown += (sender, args) => StartUpdateChecks();
    }

    protected override void OnResize(EventArgs e)
    {
        base.OnResize(e);
        UpdateWebResizeState();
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
        if (DwmSetWindowAttribute(Handle, 34, ref noBorder, sizeof(int)) != 0)
        {
            // Windows 10 has no DWMWA_BORDER_COLOR.
            int disableNonClientRendering = 1;
            DwmSetWindowAttribute(Handle, 2, ref disableNonClientRendering, sizeof(int));
        }
        SetWindowPos(Handle, IntPtr.Zero, 0, 0, 0, 0, 0x37);
    }

    protected override void WndProc(ref Message message)
    {
        if (message.Msg == CalculateClient)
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
        if (message.Msg != HitTest || WindowState != FormWindowState.Normal) return;
        long coordinates = message.LParam.ToInt64();
        var point = PointToClient(new Point((short)coordinates, (short)(coordinates >> 16)));
        if (!ClientRectangle.Contains(point)) return;
        int direction = EdgeResizeDirection(point, 6);
        if (direction != 0) message.Result = (IntPtr)(9 + direction);
    }

    private async Task InitializeBrowser()
    {
        var profile = Path.Combine(Program.State, "browser");
        var environment = await CoreWebView2Environment.CreateAsync(null, profile, null);
        if (IsDisposed) return;
        await web.EnsureCoreWebView2Async(environment);
        var manifest = Path.Combine(AppDomain.CurrentDomain.BaseDirectory, "build-info.json");
        var revision = File.Exists(manifest) ? ReadJsonField(File.ReadAllText(manifest), "builtAtUtc") : "";
        if (revision.Length == 0) revision = Application.ProductVersion;
        var refresh = Path.Combine(Program.State, "desktop-ui-revision");
        if (!IsDisposed && (!File.Exists(refresh) || File.ReadAllText(refresh) != revision))
        {
            await web.CoreWebView2.Profile.ClearBrowsingDataAsync(CoreWebView2BrowsingDataKinds.DiskCache);
            File.WriteAllText(refresh, revision);
        }
        RecordTiming("webview-ready");
        if (!IsDisposed) status.BrowserReady();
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
            bool remoteMode = Program.CloudMode;
            status.Prepare(remoteMode);
            if (remoteMode)
            {
                Uri candidate;
                if (!Uri.TryCreate(LoadCloudUrl(), UriKind.Absolute, out candidate) ||
                    (candidate.Scheme != Uri.UriSchemeHttps && !(candidate.Scheme == Uri.UriSchemeHttp &&
                        (candidate.IsLoopback || string.Equals(candidate.Host, "8.163.120.167", StringComparison.OrdinalIgnoreCase)))))
                    throw new InvalidOperationException("remote webUrl 必须使用 HTTPS、受信任云端地址或本机回环 HTTP。");
                remoteOrigin = candidate;
                await InitializeBrowser();
            }
            else
            {
                await Task.WhenAll(StartBackend(), InitializeBrowser());
            }
            if (IsDisposed) return;
            web.DefaultBackgroundColor = status.BackColor;
            var shellVersion = typeof(StudioWindow).Assembly.GetName().Version.ToString(3);
            web.CoreWebView2.Settings.UserAgent += " FAIStudio/" + shellVersion;
            web.CoreWebView2.Settings.IsWebMessageEnabled = true;
            web.CoreWebView2.Settings.IsNonClientRegionSupportEnabled = true;
            web.CoreWebView2.Settings.AreHostObjectsAllowed = false;
            web.CoreWebView2.Settings.AreDevToolsEnabled = false;
            string projectPanel = remoteMode ? "" : "Object.defineProperty(window,'__faiProjectPanel',{value:true});";
            await web.CoreWebView2.AddScriptToExecuteOnDocumentCreatedAsync(
                "if(window===window.top){Object.defineProperty(window,'__faiDesktop',{value:true});Object.defineProperty(window,'__faiAgentApps',{value:true});Object.defineProperty(window,'__faiPanelBrowser',{value:true});"+projectPanel+"}\n"+edgeScript);
            web.CoreWebView2.WebMessageReceived += HandleWindowCommand;
            web.CoreWebView2.NavigationStarting += (origin, e) => {
                Uri target;
                e.Cancel = !Uri.TryCreate(e.Uri, UriKind.Absolute, out target) || !IsLocal(target);
                if (!e.Cancel) { ClosePanelBrowsers(); ClosePanelTerminals(); }
            };
            web.CoreWebView2.NewWindowRequested += OpenExternal;
            web.CoreWebView2.NavigationCompleted += (origin, e) => {
                if (e.IsSuccess)
                {
                    web.Visible = true;
                    status.Visible = false;
                }
                else if (status.Visible && e.WebErrorStatus != CoreWebView2WebErrorStatus.OperationCanceled)
                    ShowFailure(remoteMode ? "无法连接到云端工作台，请检查网络连接后重试。" : "工作台页面加载失败。");
            };
            RecordTiming("navigate");
            status.LoadPage();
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
        if (!Uri.TryCreate(e.Source, UriKind.Absolute, out source) || !IsLocal(source)) return;
        string command;
        try { command = e.TryGetWebMessageAsString(); }
        catch (ArgumentException) { return; }
        if (command == "window-edge-state") { UpdateWebResizeState(true); return; }
        if (command.StartsWith("window-resize:", StringComparison.Ordinal))
        {
            int direction;
            if (Int32.TryParse(command.Substring(14), out direction)) BeginEdgeResize(direction);
            return;
        }
        if (command.StartsWith("panel-browser:", StringComparison.Ordinal)) { HandlePanelBrowser(command, e); return; }
        if (command.StartsWith("panel-project:", StringComparison.Ordinal)) { HandlePanelProject(command.Substring(14), source); return; }
        if (command.StartsWith("panel-terminal:", StringComparison.Ordinal)) { HandlePanelTerminal(command.Substring(15), source); return; }
        if (command.StartsWith("agent-relay:", StringComparison.Ordinal)) { HandleBrowserRelay(command); return; }
        if (command.StartsWith("agent-app:", StringComparison.Ordinal)) { OpenAgentApp(command, source); return; }
        if (command.StartsWith("general:", StringComparison.Ordinal)) { HandleGeneral(command.Substring(8), e); return; }
        if (command == "minimize") WindowState = FormWindowState.Minimized;
        if (command == "maximize") WindowState = WindowState == FormWindowState.Maximized ? FormWindowState.Normal : FormWindowState.Maximized;
        if (command == "close") Close();
        if (command == "view-ready" && !loggedView)
        {
            loggedView = true;
            RecordTiming("view-ready");
        }
    }

    private void OpenAgentApp(string command, Uri source)
    {
        string[] parts = command.Split(':');
        Guid request;
        if (parts.Length != 3 || !Guid.TryParseExact(parts[1], "D", out request)) return;
        string name, file;
        if (parts[2] == "calculator") { name = "计算器"; file = "calc.exe"; }
        else if (parts[2] == "notepad") { name = "记事本"; file = "notepad.exe"; }
        else return;
        string state = "cancelled";
        if (MessageBox.Show(this, "允许工作台打开 Windows " + name + "？", "智能体应用请求",
            MessageBoxButtons.OKCancel, MessageBoxIcon.Question, MessageBoxDefaultButton.Button2) == DialogResult.OK)
        {
            try {
                using (Process process = Process.Start(new ProcessStartInfo(Path.Combine(Environment.SystemDirectory, file)) { UseShellExecute = false }))
                    state = process != null ? "opened" : "failed";
            }
            catch (System.ComponentModel.Win32Exception) { state = "failed"; }
            catch (InvalidOperationException) { state = "failed"; }
        }
        if (!IsDisposed && web.Source == source) web.CoreWebView2.PostWebMessageAsString("agent-app:" + request.ToString("D") + ":" + state);
    }

    private void OpenExternal(object sender, CoreWebView2NewWindowRequestedEventArgs e)
    {
        e.Handled = true;
        Uri url;
        if (!e.IsUserInitiated || !Uri.TryCreate(e.Uri, UriKind.Absolute, out url) ||
            (url.Scheme != Uri.UriSchemeHttps && !(remoteOrigin != null && IsLocal(url))))
            return;
        try {
            if (ReadFlag("confirmLinks", false) && MessageBox.Show(this, url.AbsoluteUri, "使用默认浏览器打开链接？",
                MessageBoxButtons.OKCancel, MessageBoxIcon.Question) != DialogResult.OK) return;
            Process.Start(new ProcessStartInfo(url.AbsoluteUri) { UseShellExecute = true });
        }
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
        // A device workspace gets the Windows runtime environment, never the host's cloud service configuration.
        start.EnvironmentVariables.Clear();
        foreach (string name in new[] { "SystemRoot", "WINDIR", "SystemDrive", "ProgramFiles", "ProgramFiles(x86)",
            "ProgramData", "CommonProgramFiles", "ComSpec", "PATH", "PATHEXT", "TEMP", "TMP", "USERPROFILE",
            "USERNAME", "USERDOMAIN", "LOCALAPPDATA", "APPDATA", "COMPUTERNAME" })
        {
            string value = Environment.GetEnvironmentVariable(name);
            if (value != null) start.EnvironmentVariables[name] = value;
        }
        if (measure) start.EnvironmentVariables["FAI_DESKTOP_MEASURE"] = "1";
        start.EnvironmentVariables["FAI_DESKTOP_STATE_DIR"] = Path.Combine(Program.State, "data");
        start.EnvironmentVariables["FAI_DESKTOP_TRIAL"] = "1";
#if FAI_USER_DESKTOP
        start.EnvironmentVariables["FAI_SERVE_STUDIO"] = "user";
#endif
        StartSessionMonitor();
        start.EnvironmentVariables["FAI_WORKER_PAUSED"] = WorkerPaused() ? "1" : "0";
        start.EnvironmentVariables["NODE_COMPILE_CACHE"] = Path.Combine(Program.State, "node-compile-cache");
        start.EnvironmentVariables["FAI_LOCAL_STUDIO_PORT"] = local.Port.ToString();
        start.EnvironmentVariables["VIDEO_FFMPEG_PATH"] = Path.Combine(tools, "ffmpeg.exe");
        start.EnvironmentVariables["VIDEO_FFPROBE_PATH"] = Path.Combine(tools, "ffprobe.exe");
        start.EnvironmentVariables["VIDEO_EXPORT_ENCODER"] = "libopenh264";

        var ready = new TaskCompletionSource<Uri>();
        const string readyPrefix = "Studio desktop ready at ";
        var trialEntry = new Uri(local, "?desktopTrial=1");
        backend = new Process { StartInfo = start, EnableRaisingEvents = true };
        backend.OutputDataReceived += (sender, e) => {
            if (e.Data == "Studio worker busy" || e.Data == "Studio worker idle")
            {
                bool busy = e.Data == "Studio worker busy";
                try { BeginInvoke((Action)(() => { workerBusy = busy; RefreshPower(); })); }
                catch (InvalidOperationException) { }
                return;
            }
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
        if (!IsDisposed) status.ServiceReady();
    }

    private void ShowFailure(string message)
    {
        ClosePanelBrowsers();
        ClosePanelTerminals();
        workerBusy = false;
        RefreshPower();
        StopBackend();
        web.Visible = false;
        status.Fail(message);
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
        ClosePanelBrowsers();
        ClosePanelTerminals();
        StopSessionMonitor();
        StopBrowserRelay();
        StopBackend();
        base.OnFormClosed(e);
    }
}
