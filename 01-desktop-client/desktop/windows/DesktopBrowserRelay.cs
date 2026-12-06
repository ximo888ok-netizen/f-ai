using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.IO;
using System.Text;
using System.Web.Script.Serialization;

internal sealed partial class StudioWindow
{
    private Process browserRelay;

    private void RelayReply(string json)
    {
        if (IsDisposed || web.Source == null || !IsLocal(web.Source)) return;
        try { web.CoreWebView2.PostWebMessageAsJson(json); }
        catch (InvalidOperationException) { }
    }

    private void HandleBrowserRelay(string command)
    {
        var fields = command.Split(':');
        Guid request, account, workspace;
        if (fields.Length != 5 || !Guid.TryParseExact(fields[1], "D", out request) ||
            !Guid.TryParseExact(fields[2], "D", out account) || !Guid.TryParseExact(fields[3], "D", out workspace)) return;
        string action = fields[4];
        if (action != "pair" && action != "status" && action != "disconnect" &&
            action != "up" && action != "down" && action != "selection") return;
        var json = new JavaScriptSerializer();
        var response = new Dictionary<string,object>{{"type","agent-relay"},{"id",request.ToString("D")},{"ok",true}};
        try {
            if (browserRelay == null || browserRelay.HasExited) {
                if (action == "status" || action == "disconnect") {
                    response["connected"] = false; RelayReply(json.Serialize(response)); return;
                }
                if (action != "pair") throw new InvalidOperationException("请先配对当前电脑。");
                StopBrowserRelay();
                string app = Path.Combine(AppDomain.CurrentDomain.BaseDirectory, "app");
                var start = new ProcessStartInfo(Path.Combine(app,"node.exe"), "src/desktop-browser-relay.js") {
                    WorkingDirectory = Path.Combine(app,"backend"), UseShellExecute = false, CreateNoWindow = true,
                    RedirectStandardInput = true, RedirectStandardOutput = true, StandardOutputEncoding = Encoding.UTF8
                };
                start.EnvironmentVariables.Remove("NODE_OPTIONS");
                start.EnvironmentVariables.Remove("NODE_PATH");
                browserRelay = new Process {StartInfo=start};
                var child = browserRelay;
                child.OutputDataReceived += (sender,e) => {
                    if (e.Data == null || e.Data.Length > 40000 || IsDisposed) return;
                    try { BeginInvoke(new Action(() => { if (browserRelay == child) RelayReply(e.Data); })); }
                    catch (InvalidOperationException) { }
                };
                child.Start(); child.BeginOutputReadLine();
            }
            browserRelay.StandardInput.WriteLine(json.Serialize(new {
                id=request.ToString("D"),key=account.ToString("D")+"/"+workspace.ToString("D"),action=action
            }));
            browserRelay.StandardInput.Flush();
        } catch (Exception error) {
            StopBrowserRelay();
            response["ok"] = false; response["error"] = error.Message;
            RelayReply(json.Serialize(response));
        }
    }

    private void StopBrowserRelay()
    {
        var child = browserRelay; browserRelay = null;
        if (child == null) return;
        try { if (!child.HasExited) { child.StandardInput.Close(); if (!child.WaitForExit(500)) child.Kill(); } }
        catch (InvalidOperationException) { }
        catch (System.ComponentModel.Win32Exception) { }
        finally { child.Dispose(); }
    }
}
