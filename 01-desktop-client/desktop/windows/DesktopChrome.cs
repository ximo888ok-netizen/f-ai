using System;
using System.Drawing;
using System.Runtime.InteropServices;
using System.Windows.Forms;

internal sealed partial class StudioWindow
{
    // Keep the WebView flush with the HWND. These hit targets draw nothing over its content.
    private const string edgeScript = @"if (window === window.top) {
      const bridge = window.chrome.webview;
      addEventListener('DOMContentLoaded', () => {
        const grips = document.createElement('div');
        grips.dataset.windowResizeGrips = '';
        grips.setAttribute('aria-hidden', 'true');
        grips.hidden = true;
        const edge = '0', thickness = '6px', corner = '10px';
        const targets = [
          ['ew-resize', [corner, 'auto', corner, edge], thickness, 'auto'],
          ['ew-resize', [corner, edge, corner, 'auto'], thickness, 'auto'],
          ['ns-resize', [edge, corner, 'auto', corner], 'auto', thickness],
          ['nwse-resize', [edge, 'auto', 'auto', edge], corner, corner],
          ['nesw-resize', [edge, edge, 'auto', 'auto'], corner, corner],
          ['ns-resize', ['auto', corner, edge, corner], 'auto', thickness],
          ['nesw-resize', ['auto', 'auto', edge, edge], corner, corner],
          ['nwse-resize', ['auto', edge, edge, 'auto'], corner, corner],
        ];
        targets.forEach(([cursor, inset, width, height], index) => {
          const target = document.createElement('div');
          target.dataset.windowResize = String(index + 1);
          Object.assign(target.style, { position: 'fixed', zIndex: '2147483646', inset: inset.join(' '), width, height, cursor, touchAction: 'none' });
          target.style.setProperty('-webkit-app-region', 'no-drag');
          target.addEventListener('pointerdown', event => {
            if (event.button !== 0 || !event.isTrusted) return;
            event.preventDefault();
            bridge.postMessage('window-resize:' + (index + 1));
          });
          grips.append(target);
        });
        document.body.append(grips);
        bridge.addEventListener('message', ({data}) => {
          if (typeof data?.windowCanResize === 'boolean') grips.hidden = !data.windowCanResize;
        });
        bridge.postMessage('window-edge-state');
      }, { once: true });
    }";

    [DllImport("user32.dll")] private static extern bool ReleaseCapture();
    [DllImport("user32.dll")] private static extern short GetAsyncKeyState(int key);
    [DllImport("user32.dll")] private static extern bool PostMessage(IntPtr handle, uint message, IntPtr value, IntPtr data);

    private FormWindowState? webResizeState;

    private void UpdateWebResizeState(bool force = false)
    {
        if (web == null || web.CoreWebView2 == null || !force && webResizeState == WindowState) return;
        webResizeState = WindowState;
        try { web.CoreWebView2.PostWebMessageAsJson(WindowState == FormWindowState.Normal ?
            "{\"windowCanResize\":true}" : "{\"windowCanResize\":false}"); }
        catch (InvalidOperationException) { }
    }

    private void BeginEdgeResize(int direction)
    {
        if (WindowState != FormWindowState.Normal || direction < 1 || direction > 8 || GetAsyncKeyState(1) >= 0) return;
        Point cursor = Cursor.Position;
        Point point = PointToClient(cursor);
        int tolerance = Math.Max(12, DeviceDpi / 8);
        if (!ClientRectangle.Contains(point)) return;
        bool left = point.X < tolerance, right = point.X >= ClientSize.Width - tolerance;
        bool top = point.Y < tolerance, bottom = point.Y >= ClientSize.Height - tolerance;
        if (!(new[] { left, right, top, top && left, top && right, bottom, bottom && left, bottom && right })[direction - 1]) return;
        ReleaseCapture();
        // SC_SIZE plus a WMSZ edge keeps system snapping and minimum-window sizing.
        PostMessage(Handle, 0x0112, (IntPtr)(0xf000 | direction), (IntPtr)((cursor.X & 0xffff) | (cursor.Y << 16)));
    }

    private int EdgeResizeDirection(Point point, int grip)
    {
        bool left = point.X < grip, right = point.X >= ClientSize.Width - grip;
        if (point.Y < grip) return left ? 4 : right ? 5 : 3;
        if (point.Y >= ClientSize.Height - grip) return left ? 7 : right ? 8 : 6;
        return left ? 1 : right ? 2 : 0;
    }
}
