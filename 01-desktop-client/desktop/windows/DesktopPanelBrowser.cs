using System;
using System.Collections.Generic;
using System.Drawing;
using System.IO;
using System.Text.RegularExpressions;
using System.Threading.Tasks;
using System.Web.Script.Serialization;
using System.Windows.Forms;
using Microsoft.Web.WebView2.Core;
using Microsoft.Web.WebView2.WinForms;

internal sealed partial class StudioWindow
{
    private const string PanelBrowserPrefix = "panel-browser:";
    private const string PanelBrowserUrlError = "只支持打开 HTTP 或 HTTPS 网页。";
    private static readonly Regex PanelBrowserId = new Regex(@"\A[A-Za-z0-9_-]{1,64}\z");
    private readonly JavaScriptSerializer panelBrowserJson = new JavaScriptSerializer { MaxJsonLength = 16000, RecursionLimit = 8 };
    private readonly Dictionary<string, PanelBrowserTab> panelBrowsers = new Dictionary<string, PanelBrowserTab>(StringComparer.Ordinal);
    private Task<CoreWebView2Environment> panelBrowserEnvironment;
    private string activePanelBrowser;
    private Rectangle panelBrowserBounds;

    private sealed class PanelBrowserTab
    {
        public string Id, Url = "", Error = "";
        public WebView2 View;
        public CoreWebView2 Core;
        public bool Loading, HasPage;
        public ulong NavigationId;
    }

    private sealed class PanelBrowserCommand
    {
        public string action { get; set; }
        public string id { get; set; }
        public string url { get; set; }
        public double x { get; set; }
        public double y { get; set; }
        public double width { get; set; }
        public double height { get; set; }
        public double scale { get; set; }
        public double viewportWidth { get; set; }
        public double viewportHeight { get; set; }
    }

    private void HandlePanelBrowser(string command, CoreWebView2WebMessageReceivedEventArgs e)
    {
        Uri source;
        if (IsDisposed || !web.Visible || command.Length > panelBrowserJson.MaxJsonLength ||
            !command.StartsWith(PanelBrowserPrefix, StringComparison.Ordinal) ||
            !Uri.TryCreate(e.Source, UriKind.Absolute, out source) || !IsLocal(source)) return;

        PanelBrowserCommand input;
        try { input = panelBrowserJson.Deserialize<PanelBrowserCommand>(command.Substring(PanelBrowserPrefix.Length)); }
        catch (ArgumentException) { return; }
        catch (InvalidOperationException) { return; }
        catch (FormatException) { return; }
        catch (OverflowException) { return; }
        if (input == null) return;
        if (input.action == "hide") { HidePanelBrowser(); return; }
        if (!PanelBrowserId.IsMatch(input.id ?? "")) return;

        PanelBrowserTab tab;
        panelBrowsers.TryGetValue(input.id, out tab);
        switch (input.action)
        {
            case "setBounds":
                activePanelBrowser = input.id;
                panelBrowserBounds = GetPanelBrowserBounds(web.Bounds, input.x, input.y, input.width, input.height,
                    input.scale, input.viewportWidth, input.viewportHeight);
                RefreshPanelBrowserVisibility();
                break;
            case "navigate":
                if (tab == null) panelBrowsers.Add(input.id, tab = new PanelBrowserTab { Id = input.id });
                NavigatePanelBrowser(tab, input.url);
                break;
            case "close":
                if (activePanelBrowser == input.id) HidePanelBrowser();
                if (tab != null) { panelBrowsers.Remove(input.id); DisposePanelBrowserView(tab); }
                break;
            case "reload":
                if (tab == null || tab.Url.Length == 0) break;
                if (tab.Core == null || tab.Error.Length != 0) NavigatePanelBrowser(tab, tab.Url);
                else tab.Core.Reload();
                break;
            case "back":
                if (tab != null && tab.Core != null && tab.Core.CanGoBack) tab.Core.GoBack();
                break;
            case "forward":
                if (tab != null && tab.Core != null && tab.Core.CanGoForward) tab.Core.GoForward();
                break;
        }
    }

    private static bool TryPanelBrowserUrl(string value, out Uri url)
    {
        url = null;
        return !string.IsNullOrEmpty(value) && value.Length <= 8192 &&
            Uri.TryCreate(value, UriKind.Absolute, out url) &&
            (url.Scheme == Uri.UriSchemeHttp || url.Scheme == Uri.UriSchemeHttps) &&
            url.Host.Length != 0 && url.UserInfo.Length == 0;
    }

    private static Rectangle GetPanelBrowserBounds(Rectangle viewport, double x, double y, double width,
        double height, double scale, double viewportWidth, double viewportHeight)
    {
        if (viewport.Width <= 0 || viewport.Height <= 0 || !(width > 0 && height > 0) || double.IsNaN(x) || double.IsNaN(y) ||
            double.IsInfinity(x) || double.IsInfinity(y) || double.IsInfinity(width) || double.IsInfinity(height))
            return Rectangle.Empty;
        if (!(scale > 0 && scale <= 10)) scale = 1;
        double scaleX = viewportWidth >= 1 && viewportWidth <= 100000 ? viewport.Width / viewportWidth : scale;
        double scaleY = viewportHeight >= 1 && viewportHeight <= 100000 ? viewport.Height / viewportHeight : scale;
        return Rectangle.FromLTRB(viewport.Left + PanelBrowserEdge(x * scaleX, viewport.Width),
            viewport.Top + PanelBrowserEdge(y * scaleY, viewport.Height),
            viewport.Left + PanelBrowserEdge((x + width) * scaleX, viewport.Width),
            viewport.Top + PanelBrowserEdge((y + height) * scaleY, viewport.Height));
    }

    private static int PanelBrowserEdge(double value, int limit)
    {
        return (int)Math.Round(Math.Max(0, Math.Min(value, limit)));
    }

    private void NavigatePanelBrowser(PanelBrowserTab tab, string address)
    {
        Uri target;
        if (!TryPanelBrowserUrl(address, out target))
        {
            tab.Loading = false;
            tab.Error = PanelBrowserUrlError;
            UpdatePanelBrowser(tab);
            return;
        }
        tab.Url = target.AbsoluteUri;
        tab.Error = "";
        tab.Loading = true;
        UpdatePanelBrowser(tab);
        if (tab.View == null) OpenPanelBrowser(tab);
        else if (tab.Core != null) tab.Core.Navigate(tab.Url);
    }

    private async void OpenPanelBrowser(PanelBrowserTab tab)
    {
        var view = new WebView2 { Visible = false, AccessibleName = "侧栏浏览器", TabIndex = web.TabIndex + 1 };
        tab.View = view;
        Task<CoreWebView2Environment> initialization = null;
        try
        {
            Controls.Add(view);
            // Keep site cookies, service workers and permissions out of the workbench profile.
            if (panelBrowserEnvironment == null)
                panelBrowserEnvironment = CoreWebView2Environment.CreateAsync(null, Path.Combine(Program.State, "panel-browser"), null);
            initialization = panelBrowserEnvironment;
            var environment = await initialization;
            if (IsDisposed || tab.View != view) return;
            await view.EnsureCoreWebView2Async(environment);
            if (IsDisposed || tab.View != view) return;
            view.AllowExternalDrop = false;
            tab.Core = view.CoreWebView2;
            ConfigurePanelBrowser(tab, view);
            if (tab.Error.Length == 0) tab.Core.Navigate(tab.Url);
        }
        catch (Exception)
        {
            if (initialization != null && initialization.IsFaulted && panelBrowserEnvironment == initialization)
                panelBrowserEnvironment = null;
            FailPanelBrowser(tab, view, "无法启动侧栏浏览器，请重试。");
        }
    }

    private void ConfigurePanelBrowser(PanelBrowserTab tab, WebView2 view)
    {
        var core = tab.Core;
        core.Settings.IsWebMessageEnabled = false;
        core.Settings.AreHostObjectsAllowed = false;
        core.Settings.AreDevToolsEnabled = false;
        core.Settings.AreDefaultScriptDialogsEnabled = false;
        core.LaunchingExternalUriScheme += (sender, args) => args.Cancel = true;
        core.DownloadStarting += (sender, args) => { args.Cancel = true; args.Handled = true; };
        core.NewWindowRequested += (sender, args) => {
            args.Handled = true;
            if (!args.IsUserInitiated) return;
            string target = args.Uri;
            BeginInvoke((Action)(() => { if (tab.View == view) NavigatePanelBrowser(tab, target); }));
        };
        core.NavigationStarting += (sender, args) => {
            Uri target;
            tab.NavigationId = args.NavigationId;
            args.Cancel = !TryPanelBrowserUrl(args.Uri, out target);
            tab.Loading = !args.Cancel;
            tab.Error = args.Cancel ? PanelBrowserUrlError : "";
            if (!args.Cancel) tab.Url = target.AbsoluteUri;
            UpdatePanelBrowser(tab);
        };
        core.NavigationCompleted += (sender, args) => {
            if (tab.NavigationId != args.NavigationId) return;
            tab.Loading = false;
            if (args.IsSuccess) tab.HasPage = true;
            else if (tab.Error.Length == 0) tab.Error = "网页加载失败（" + args.WebErrorStatus + "）。";
            UpdatePanelBrowser(tab);
        };
        core.SourceChanged += (sender, args) => {
            Uri target;
            if (tab.Error.Length == 0 && TryPanelBrowserUrl(core.Source, out target)) tab.Url = target.AbsoluteUri;
            UpdatePanelBrowser(tab);
        };
        core.HistoryChanged += (sender, args) => UpdatePanelBrowser(tab);
        core.DocumentTitleChanged += (sender, args) => UpdatePanelBrowser(tab);
        core.ProcessFailed += (sender, args) => {
            if (!IsDisposed && (args.ProcessFailedKind == CoreWebView2ProcessFailedKind.BrowserProcessExited ||
                args.ProcessFailedKind == CoreWebView2ProcessFailedKind.RenderProcessExited))
                BeginInvoke((Action)(() => FailPanelBrowser(tab, view, "网页进程已停止，请重新加载。")));
        };
        view.KeyDown += (sender, args) => {
            if (!view.Visible || !args.Control || args.Alt) return;
            string shortcut = args.KeyCode == Keys.T && !args.Shift ? "newTab" :
                args.KeyCode == Keys.B && args.Shift ? "toggle" : null;
            if (shortcut == null) return;
            args.SuppressKeyPress = true;
            BeginInvoke((Action)(() => SendPanelBrowserMessage(new { shortcut = shortcut })));
        };
    }

    private void UpdatePanelBrowser(PanelBrowserTab tab)
    {
        RefreshPanelBrowserVisibility();
        try
        {
            var core = tab.Core;
            string title = tab.HasPage && core != null ? core.DocumentTitle : "";
            SendPanelBrowserMessage(new {
                id = tab.Id, url = tab.Url, title = title.Length > 512 ? title.Substring(0, 512) : title,
                loading = tab.Loading, error = tab.Error,
                canGoBack = core != null && core.CanGoBack, canGoForward = core != null && core.CanGoForward
            });
        }
        catch (InvalidOperationException) { }
    }

    private void SendPanelBrowserMessage(object message)
    {
        if (IsDisposed || web.Source == null || !IsLocal(web.Source)) return;
        try { web.CoreWebView2.PostWebMessageAsString(PanelBrowserPrefix + panelBrowserJson.Serialize(message)); }
        catch (InvalidOperationException) { }
    }

    private void RefreshPanelBrowserVisibility()
    {
        var bounds = Rectangle.Intersect(panelBrowserBounds, web.Bounds);
        foreach (var tab in panelBrowsers.Values)
        {
            var view = tab.View;
            if (view == null) continue;
            bool visible = tab.Id == activePanelBrowser && tab.HasPage && tab.Error.Length == 0 &&
                web.Visible && bounds.Width > 0 && bounds.Height > 0;
            if (visible)
            {
                view.Bounds = bounds;
                view.BringToFront();
            }
            else if (view.ContainsFocus && web.Visible) web.Focus();
            view.Visible = visible;
        }
    }

    private void FailPanelBrowser(PanelBrowserTab tab, WebView2 view, string error)
    {
        if (IsDisposed || tab.View != view) return;
        tab.Error = error;
        tab.Loading = false;
        DisposePanelBrowserView(tab);
        UpdatePanelBrowser(tab);
    }

    private static void DisposePanelBrowserView(PanelBrowserTab tab)
    {
        var view = tab.View;
        tab.View = null;
        tab.Core = null;
        tab.HasPage = false;
        if (view != null) view.Dispose();
    }

    private void HidePanelBrowser()
    {
        activePanelBrowser = null;
        panelBrowserBounds = Rectangle.Empty;
        RefreshPanelBrowserVisibility();
    }

    private void ClosePanelBrowsers()
    {
        HidePanelBrowser();
        foreach (var tab in panelBrowsers.Values) DisposePanelBrowserView(tab);
        panelBrowsers.Clear();
    }
}
