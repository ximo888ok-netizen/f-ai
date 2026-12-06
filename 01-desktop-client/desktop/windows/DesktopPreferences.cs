using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.IO;
using System.Runtime.InteropServices;
using System.Threading.Tasks;
using System.Web.Script.Serialization;
using System.Windows.Forms;
using Microsoft.Win32;
using Microsoft.Web.WebView2.Core;

internal sealed partial class StudioWindow
{
    private const string PrefKey = @"Software\F-AI Studio\Preferences";
    private const string RunKey = @"Software\Microsoft\Windows\CurrentVersion\Run";
    private const string AppName = "F-AI Studio";
    private bool sessionLocked, watching, workerBusy, powerHeld;

    [DllImport("kernel32.dll", SetLastError = true)]
    private static extern uint SetThreadExecutionState(uint flags);
    [DllImport("user32.dll", SetLastError = true)]
    private static extern IntPtr OpenInputDesktop(uint flags, bool inherit, uint access);
    [DllImport("user32.dll")]
    private static extern bool CloseDesktop(IntPtr desktop);

    private static bool ReadFlag(string key, bool fallback)
    {
        using (var pref = Registry.CurrentUser.OpenSubKey(PrefKey))
            return pref == null ? fallback : Convert.ToInt32(pref.GetValue(key, fallback ? 1 : 0)) == 1;
    }

    private static bool AutoStarts()
    {
        using (var key = Registry.CurrentUser.OpenSubKey(RunKey))
            return key != null && String.Equals(key.GetValue(AppName) as string, "\"" + Application.ExecutablePath + "\"", StringComparison.OrdinalIgnoreCase);
    }

    private bool WorkerPaused() { return sessionLocked && !ReadFlag("allowLocked", true); }

    private void StartSessionMonitor()
    {
        var desktop = OpenInputDesktop(0, false, 0x0100);
        sessionLocked = desktop == IntPtr.Zero;
        if (!sessionLocked) CloseDesktop(desktop);
        SystemEvents.SessionSwitch += OnSessionSwitch;
        watching = true;
    }

    private void OnSessionSwitch(object sender, SessionSwitchEventArgs e)
    {
        if (e.Reason != SessionSwitchReason.SessionLock && e.Reason != SessionSwitchReason.SessionUnlock) return;
        try { BeginInvoke((Action)(() => { sessionLocked = e.Reason == SessionSwitchReason.SessionLock; SendWorkerState(); })); }
        catch (InvalidOperationException) { }
    }

    private void SendWorkerState()
    {
        if (!watching || backend == null || stopping || backend.HasExited) return;
        try { backend.StandardInput.WriteLine(WorkerPaused() ? "worker-pause" : "worker-resume"); }
        catch (IOException) { }
    }

    private bool RefreshPower()
    {
        bool next = workerBusy && ReadFlag("keepAwake", false);
        if (next == powerHeld) return true;
        if (SetThreadExecutionState(next ? 0x80000001U : 0x80000000U) == 0) return false;
        powerHeld = next;
        return true;
    }

    private void StopSessionMonitor()
    {
        if (watching) SystemEvents.SessionSwitch -= OnSessionSwitch;
        watching = false;
        workerBusy = false;
        RefreshPower();
    }

    private static long FolderBytes(DirectoryInfo dir)
    {
        if (!dir.Exists || (dir.Attributes & FileAttributes.ReparsePoint) != 0) return 0;
        long size = 0;
        foreach (var file in dir.EnumerateFiles())
        {
            try { if ((file.Attributes & FileAttributes.ReparsePoint) == 0) size += file.Length; }
            catch (FileNotFoundException) { }
        }
        foreach (var child in dir.EnumerateDirectories())
        {
            try { size += FolderBytes(child); }
            catch (DirectoryNotFoundException) { }
        }
        return size;
    }

    private async void HandleGeneral(string message, CoreWebView2WebMessageReceivedEventArgs e)
    {
        string[] parts = message.Split('|');
        Guid request;
        if (parts.Length != 3 || !Guid.TryParseExact(parts[0], "D", out request)) return;
        var result = new Dictionary<string,object> { { "generalRequest", parts[0] } };
        try {
            string key = parts[1], value = parts[2];
            var cache = Path.Combine(web.CoreWebView2.Profile.ProfilePath, "Cache");
            switch (key) {
                case "taskFolder":
                case "pickTaskFolder":
                case "resetTaskFolder":
                    result["destination"] = TaskFolderSetting(key,value);
                    break;
                case "read":
                    result["settings"] = new { localWorker = remoteOrigin == null && String.IsNullOrEmpty(desktopConfig.ApiBaseUrl),
                        allowLocked = ReadFlag("allowLocked", true), keepAwake = ReadFlag("keepAwake", false),
                        autoStart = AutoStarts(), confirmLinks = ReadFlag("confirmLinks", false), cachePath = cache };
                    break;
                case "cacheSize":
                    result["bytes"] = await Task.Run(() => FolderBytes(new DirectoryInfo(cache)));
                    break;
                case "openCache":
                    if (!Directory.Exists(cache)) throw new DirectoryNotFoundException("本机尚未创建此缓存目录。");
                    Process.Start(new ProcessStartInfo(cache) { UseShellExecute = true });
                    break;
                case "systemProxy":
                    Process.Start(new ProcessStartInfo("ms-settings:network-proxy") { UseShellExecute = true });
                    break;
                case "openDocument":
                    var file = e.AdditionalObjects != null && e.AdditionalObjects.Count == 1 ? e.AdditionalObjects[0] as CoreWebView2File : null;
                    if (file == null || String.IsNullOrEmpty(file.Path) || !Path.IsPathRooted(file.Path) ||
                        file.Path.StartsWith(@"\\") || !File.Exists(file.Path) ||
                        !System.Text.RegularExpressions.Regex.IsMatch(Path.GetExtension(file.Path), @"^\.(txt|md|csv|log|pdf|docx|xlsx|pptx|png|jpe?g|webp)$",
                            System.Text.RegularExpressions.RegexOptions.IgnoreCase))
                        throw new InvalidOperationException("请从本机文件夹选择支持的文档或图片。");
                    if (MessageBox.Show(this,file.Path,"使用系统默认应用打开？",MessageBoxButtons.OKCancel,MessageBoxIcon.Question)==DialogResult.OK)
                        Process.Start(new ProcessStartInfo(file.Path) { UseShellExecute = true, Verb = "open" });
                    break;
                case "autoStart":
                case "allowLocked":
                case "keepAwake":
                case "confirmLinks":
                    if (value != "1" && value != "0") throw new ArgumentException("设置值无效。");
                    bool enabled = value == "1";
                    if (key == "autoStart") {
                        using (var run = Registry.CurrentUser.CreateSubKey(RunKey)) {
                            if (enabled) run.SetValue(AppName, "\"" + Application.ExecutablePath + "\"");
                            else run.DeleteValue(AppName, false);
                        }
                    } else {
                        bool old = ReadFlag(key, key == "allowLocked");
                        using (var pref = Registry.CurrentUser.CreateSubKey(PrefKey)) {
                            pref.SetValue(key, enabled ? 1 : 0);
                            if (key == "keepAwake" && !RefreshPower()) {
                                pref.SetValue(key, old ? 1 : 0);
                                throw new InvalidOperationException("Windows 无法设置电源请求。");
                            }
                        }
                        if (key == "allowLocked") SendWorkerState();
                    }
                    break;
                default: throw new ArgumentException("未知设备操作。");
            }
        } catch (Exception error) { result["error"] = error.Message; }
        if (IsDisposed || web.Source == null || !IsLocal(web.Source)) return;
        try { web.CoreWebView2.PostWebMessageAsJson(new JavaScriptSerializer().Serialize(result)); }
        catch (InvalidOperationException) { }
    }
}
