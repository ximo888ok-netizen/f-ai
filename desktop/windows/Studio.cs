using System;
using System.Diagnostics;
using System.Drawing;
using System.Drawing.Drawing2D;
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
    [DllImport("user32.dll", EntryPoint = "GetWindowLongW")]
    private static extern int GetWindowStyle(IntPtr window, int index);
    [DllImport("user32.dll", EntryPoint = "SetWindowLongW")]
    private static extern int SetWindowStyle(IntPtr window, int index, int value);

    [StructLayout(LayoutKind.Sequential)]
    private struct Position { public int X, Y; }
    [StructLayout(LayoutKind.Sequential)]
    private struct WindowLimits { public Position Reserved, MaxSize, MaxPosition, MinTrack, MaxTrack; }
    private const int CalculateClient = 0x83, HitTest = 0x84, GetSizeLimits = 0x24;
    private const int StyleChanging = 0x7c, StyleIndex = -16, ThickFrame = 0x00040000;
    private const int WindowCornerPreference = 33, PreferRoundedCorners = 2;
    private bool needsCornerRegion;

    private static readonly Color ChromeBackground = Color.FromArgb(24, 26, 32);
    private readonly Label status = new Label { Dock = DockStyle.Fill, TextAlign = ContentAlignment.MiddleCenter,
        Text = "正在启动工作台…", BackColor = ChromeBackground, ForeColor = Color.FromArgb(231, 233, 239) };
    private readonly WebView2 web = new WebView2 { Dock = DockStyle.Fill, Visible = false };
    private readonly Uri local = new Uri("http://127.0.0.1:18261/");
    private Process backend;
    private volatile bool stopping;
    private readonly Stopwatch startup = Stopwatch.StartNew();
    private readonly bool measure = Environment.GetEnvironmentVariable("FAI_DESKTOP_MEASURE") == "1";
    private readonly object logLock = new object();
    private bool loggedView;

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
            const int systemMenu = 0x00080000;
            const int minimize = 0x00020000, maximize = 0x00010000;
            parameters.Style |= systemMenu | minimize | maximize;
            return parameters;
        }
    }

    protected override void OnHandleCreated(EventArgs e)
    {
        base.OnHandleCreated(e);
        // Only the native frame needs WS_THICKFRAME for resizing. WinForms must use the
        // borderless client size when restoring a window whose non-client area is empty.
        SetWindowStyle(Handle, StyleIndex, GetWindowStyle(Handle, StyleIndex) | ThickFrame);
        int corners = PreferRoundedCorners;
        needsCornerRegion = DwmSetWindowAttribute(Handle, WindowCornerPreference, ref corners, sizeof(int)) < 0;
        UpdateCornerRegion();
        int noBorder = unchecked((int)0xfffffffe);
        DwmSetWindowAttribute(Handle, 34, ref noBorder, sizeof(int));
        SetWindowPos(Handle, IntPtr.Zero, 0, 0, 0, 0, 0x37);
    }

    protected override void OnSizeChanged(EventArgs e)
    {
        base.OnSizeChanged(e);
        UpdateCornerRegion();
    }

    // Windows 10 has no DWM corner preference. Clip the whole HWND, including the WebView child.
    private void UpdateCornerRegion()
    {
        if (!needsCornerRegion || !IsHandleCreated) return;
        if (WindowState != FormWindowState.Normal || ClientSize.IsEmpty)
        {
            Region = null;
            return;
        }
        int diameter;
        using (var graphics = CreateGraphics())
            diameter = Math.Min(Math.Min(ClientSize.Width, ClientSize.Height), (int)Math.Round(24 * graphics.DpiX / 96));
        if (diameter < 1) return;
        int right = ClientSize.Width - diameter, bottom = ClientSize.Height - diameter;
        using (var path = new GraphicsPath())
        {
            path.AddArc(0, 0, diameter, diameter, 180, 90);
            path.AddArc(right, 0, diameter, diameter, 270, 90);
            path.AddArc(right, bottom, diameter, diameter, 0, 90);
            path.AddArc(0, bottom, diameter, diameter, 90, 90);
            path.CloseFigure();
            Region = new Region(path);
        }
    }

    protected override void WndProc(ref Message message)
    {
        if (message.Msg == CalculateClient && message.WParam != IntPtr.Zero)
        {
            message.Result = IntPtr.Zero;
            return;
        }
        base.WndProc(ref message);
        if (message.Msg == StyleChanging && message.WParam == (IntPtr)StyleIndex && message.LParam != IntPtr.Zero)
        {
            // Preserve the native resize handles when WinForms reapplies its managed styles.
            const int newStyleOffset = sizeof(int); // STYLESTRUCT.styleNew follows styleOld.
            int style = Marshal.ReadInt32(message.LParam, newStyleOffset);
            Marshal.WriteInt32(message.LParam, newStyleOffset, style | ThickFrame);
        }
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
            await Task.WhenAll(StartBackend(), InitializeBrowser());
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
            web.Source = new Uri(local, "?desktopTrial=1");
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
        return target.Scheme == local.Scheme && target.Host == local.Host && target.Port == local.Port;
    }

    private void HandleWindowCommand(object sender, CoreWebView2WebMessageReceivedEventArgs e)
    {
        Uri source;
        if (!Uri.TryCreate(e.Source, UriKind.Absolute, out source) || !IsLocal(source) || source.AbsolutePath != "/") return;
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
        start.EnvironmentVariables["NODE_COMPILE_CACHE"] = Path.Combine(Program.State, "node-compile-cache");
        start.EnvironmentVariables["FAI_LOCAL_STUDIO_PORT"] = local.Port.ToString();
        start.EnvironmentVariables["VIDEO_FFMPEG_PATH"] = Path.Combine(tools, "ffmpeg.exe");
        start.EnvironmentVariables["VIDEO_FFPROBE_PATH"] = Path.Combine(tools, "ffprobe.exe");
        start.EnvironmentVariables["VIDEO_EXPORT_ENCODER"] = "libopenh264";

        var ready = new TaskCompletionSource<bool>();
        backend = new Process { StartInfo = start, EnableRaisingEvents = true };
        backend.OutputDataReceived += (sender, e) => {
            if (e.Data == "Studio desktop ready at " + local.GetLeftPart(UriPartial.Authority))
            {
                RecordTiming("backend-ready");
                ready.TrySetResult(true);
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
            if (!ready.TrySetResult(false) && !stopping)
            {
                try { BeginInvoke((Action)(() => ShowFailure("本地服务已停止。请重新打开工作台。"))); }
                catch (InvalidOperationException) { }
            }
        };
        if (!backend.Start()) throw new InvalidOperationException("无法启动本地服务。");
        backend.BeginOutputReadLine();
        backend.BeginErrorReadLine();

        if (await Task.WhenAny(ready.Task, Task.Delay(TimeSpan.FromSeconds(40))) != ready.Task || !await ready.Task)
            throw new InvalidOperationException("本地服务启动失败。请检查端口 18261 和日志。\n" +
                Path.Combine(Program.State, "studio.log"));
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
