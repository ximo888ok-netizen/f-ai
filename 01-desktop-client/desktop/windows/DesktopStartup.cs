using System;
using System.Diagnostics;
using System.Drawing;
using System.Drawing.Drawing2D;
using System.Runtime.InteropServices;
using System.Windows.Forms;
using Microsoft.Win32;

internal sealed class DesktopStartup : Control
{
    private readonly Timer timer = new Timer { Interval = 33 };
    private readonly Stopwatch elapsed = Stopwatch.StartNew();
    private const uint GetClientAreaAnimation = 0x1042;
    [DllImport("user32.dll", EntryPoint = "SystemParametersInfoW")]
    private static extern bool SystemParametersInfo(uint action, uint param, out int value, uint flags);

    private readonly bool animate;
    private readonly Color surface, border, ink, muted, accent, track;
    private string phase = "正在准备工作台…";
    private string failure;
    private bool browserReady, serviceReady, loading, remote;
    private Rectangle activityBounds;

    internal DesktopStartup()
    {
        bool dark = ReadDarkTheme();
        bool contrast = SystemInformation.HighContrast;
        int animationEnabled;
        animate = !contrast && SystemParametersInfo(GetClientAreaAnimation, 0, out animationEnabled, 0) && animationEnabled != 0;
        BackColor = contrast ? SystemColors.Window : dark ? Color.FromArgb(22, 26, 33) : Color.FromArgb(240, 244, 248);
        surface = contrast ? SystemColors.Window : dark ? Color.FromArgb(29, 35, 44) : Color.FromArgb(250, 252, 254);
        border = contrast ? SystemColors.WindowText : dark ? Color.FromArgb(57, 69, 84) : Color.FromArgb(215, 226, 236);
        ink = contrast ? SystemColors.WindowText : dark ? Color.FromArgb(237, 244, 252) : Color.FromArgb(24, 39, 54);
        muted = contrast ? SystemColors.WindowText : dark ? Color.FromArgb(172, 188, 206) : Color.FromArgb(74, 94, 114);
        accent = contrast ? SystemColors.Highlight : dark ? Color.FromArgb(129, 195, 235) : Color.FromArgb(31, 95, 138);
        track = contrast ? SystemColors.ControlDark : dark ? Color.FromArgb(54, 69, 85) : Color.FromArgb(222, 232, 240);
        Dock = DockStyle.Fill;
        DoubleBuffered = true;
        ResizeRedraw = true;
        AccessibleRole = AccessibleRole.StaticText;
        AccessibleName = "寰球 AI";
        AccessibleDescription = phase;
        timer.Tick += (sender, args) => { if (!activityBounds.IsEmpty) Invalidate(activityBounds); };
    }

    private static bool ReadDarkTheme()
    {
        try
        {
            return object.Equals(Registry.GetValue(@"HKEY_CURRENT_USER\Software\Microsoft\Windows\CurrentVersion\Themes\Personalize",
                "AppsUseLightTheme", 1), 0);
        }
        catch (System.Security.SecurityException) { return false; }
        catch (UnauthorizedAccessException) { return false; }
    }

    internal void Prepare(bool remoteMode) { remote = remoteMode; UpdatePhase(); }
    internal void BrowserReady() { browserReady = true; UpdatePhase(); }
    internal void ServiceReady() { serviceReady = true; UpdatePhase(); }
    internal void LoadPage() { loading = true; UpdatePhase(); }

    internal void Fail(string message)
    {
        failure = message;
        timer.Stop();
        AccessibleDescription = "无法启动工作台。" + message;
        Invalidate();
    }

    private void UpdatePhase()
    {
        phase = loading ? (remote ? "正在连接工作区…" : "正在载入工作台…") :
            remote || serviceReady ? "正在准备显示组件…" :
            browserReady ? "正在连接本地服务…" : "正在准备本地工作台…";
        AccessibleDescription = phase;
        Invalidate();
    }

    protected override void OnVisibleChanged(EventArgs args)
    {
        base.OnVisibleChanged(args);
        if (!Disposing && !IsDisposed) timer.Enabled = Visible && failure == null && animate;
    }

    protected override void OnPaint(PaintEventArgs args)
    {
        base.OnPaint(args);
        var g = args.Graphics;
        g.SmoothingMode = SmoothingMode.AntiAlias;
        g.TextRenderingHint = System.Drawing.Text.TextRenderingHint.ClearTypeGridFit;
        float scale = g.DpiX / 96f;
        float w = ClientSize.Width / scale;
        float h = ClientSize.Height / scale;
        g.ScaleTransform(scale, scale);

        bool failed = failure != null;
        float width = Math.Min(failed ? 480 : 340, w - 32);
        float height = failed ? 272 : 224;
        if (width < 100 || h < height) return;
        float x = (w - width) / 2, y = (h - height) / 2;
        using (var panel = Round(x, y, width, height, 18))
        using (var fill = new SolidBrush(surface))
        using (var edge = new Pen(border))
        {
            g.FillPath(fill, panel);
            g.DrawPath(edge, panel);
            float center = w / 2;
            DrawMark(g, center, y + 52);
            DrawText(g, failed ? "无法启动工作台" : "寰球 AI", ink, 26, FontStyle.Bold, new RectangleF(x, y + 92, width, 38));
            DrawText(g, failed ? failure : phase, muted, 14, FontStyle.Regular,
                new RectangleF(x + 24, y + 140, width - 48, failed ? 104 : 25));
            if (!failed)
            {
                activityBounds = Rectangle.Ceiling(new RectangleF((center - 64) * scale, (y + 183) * scale, 128 * scale, 7 * scale));
                DrawActivity(g, center - 62, y + 185);
            }
        }
    }

    private void DrawMark(Graphics g, float cx, float cy)
    {
        using (var seal = Round(cx - 24, cy - 24, 48, 48, 11))
        using (var back = Round(cx - 13, cy - 13, 19, 19, 4))
        using (var front = Round(cx - 3, cy - 3, 19, 19, 4))
        using (var fill = new SolidBrush(surface))
        using (var tint = new SolidBrush(Color.FromArgb(24, accent)))
        using (var outline = new Pen(ink, 2.2f))
        using (var blue = new Pen(accent, 2.2f))
        {
            g.FillPath(tint, seal);
            g.DrawPath(outline, back);
            g.FillPath(fill, front);
            g.DrawPath(blue, front);
        }
    }

    private void DrawActivity(Graphics g, float x, float y)
    {
        using (var bar = Round(x, y, 124, 3, 1.5f))
        using (var baseBrush = new SolidBrush(track))
        using (var pulse = new SolidBrush(accent))
        {
            g.FillPath(baseBrush, bar);
            float t = (float)(elapsed.Elapsed.TotalSeconds % 1.8 / 1.8);
            var state = g.Save();
            g.SetClip(bar, CombineMode.Intersect);
            g.FillRectangle(pulse, x + (timer.Enabled ? t * 162 - 38 : 43), y, 38, 3);
            g.Restore(state);
        }
    }

    private static void DrawText(Graphics g, string text, Color color, float size, FontStyle style, RectangleF box)
    {
        using (var font = new Font(SystemFonts.MessageBoxFont.FontFamily, size, style, GraphicsUnit.Pixel))
        using (var brush = new SolidBrush(color))
        using (var format = new StringFormat { Alignment = StringAlignment.Center, LineAlignment = StringAlignment.Center,
            Trimming = StringTrimming.EllipsisCharacter })
            g.DrawString(text, font, brush, box, format);
    }

    private static GraphicsPath Round(float x, float y, float width, float height, float radius)
    {
        var path = new GraphicsPath();
        float d = radius * 2;
        path.AddArc(x, y, d, d, 180, 90);
        path.AddArc(x + width - d, y, d, d, 270, 90);
        path.AddArc(x + width - d, y + height - d, d, d, 0, 90);
        path.AddArc(x, y + height - d, d, d, 90, 90);
        path.CloseFigure();
        return path;
    }

    protected override void Dispose(bool disposing)
    {
        if (disposing) timer.Dispose();
        base.Dispose(disposing);
    }
}
