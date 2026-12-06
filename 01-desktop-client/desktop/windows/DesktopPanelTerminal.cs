using System;
using System.Collections.Generic;
using System.IO;
using System.Threading.Tasks;
using System.Web.Script.Serialization;
using System.Windows.Forms;

internal sealed partial class StudioWindow
{
    private readonly JavaScriptSerializer panelTerminalJson = new JavaScriptSerializer();
    private readonly Dictionary<Guid, PanelTerminalSession> panelTerminals = new Dictionary<Guid, PanelTerminalSession>();
    private bool waitingForTerminals, terminalShutdownReady;

    private sealed class PanelTerminalInput
    {
        public string action { get; set; }
        public string id { get; set; }
        public string scope { get; set; }
        public string data { get; set; }
        public int columns { get; set; }
        public int rows { get; set; }
    }

    private sealed class PanelTerminalSession
    {
        public bool Closing;
        public bool Writing;
        public DesktopPseudoConsole Console;
        public Task Completion;
    }

    private static bool ValidTerminalSize(PanelTerminalInput input)
    {
        return input.columns >= 2 && input.columns <= 500 && input.rows >= 2 && input.rows <= 300;
    }

    private async void HandlePanelTerminal(string json, Uri source)
    {
        if (waitingForTerminals || remoteOrigin != null || !source.Equals(web.Source) || json.Length > 40000) return;
        PanelTerminalInput input;
        try { input = panelTerminalJson.Deserialize<PanelTerminalInput>(json); }
        catch (ArgumentException) { return; }
        catch (InvalidOperationException) { return; }
        Guid id;
        if (input == null || !Guid.TryParseExact(input.id, "D", out id)) return;
        PanelTerminalSession session;
        if (input.action == "start") {
            if (panelTerminals.ContainsKey(id)) return;
            if (panelTerminals.Count >= 3) { PostPanelTerminal(source, id, "error", "请先结束其他终端会话。"); return; }
            session = new PanelTerminalSession();
            if (!ValidTerminalSize(input)) return;
            panelTerminals.Add(id, session);
            session.Completion = RunPanelTerminal(input, id, source, session);
            await session.Completion;
        } else if (panelTerminals.TryGetValue(id, out session) && !session.Closing) {
            if (input.action == "close") StopPanelTerminal(session);
            else if (input.action == "resize" && session.Console != null && ValidTerminalSize(input)) session.Console.Resize(input.columns, input.rows);
            else if (input.action == "input" && session.Console != null && !session.Writing && input.data != null && input.data.Length <= 32768) {
                session.Writing = true;
                try {
                    await session.Console.Write(input.data);
                    PostPanelTerminal(source, id, "input", "");
                } catch (IOException) {
                    StopPanelTerminal(session);
                } catch (ObjectDisposedException) {
                    StopPanelTerminal(session);
                } finally { session.Writing = false; }
            }
        }
    }

    private async Task RunPanelTerminal(PanelTerminalInput input, Guid id, Uri source, PanelTerminalSession session)
    {
        try {
            string scope = PanelProjectScope(input.scope ?? "");
            string folder;
            if (!panelProjectRepositories.TryGetValue(scope, out folder) || !Directory.Exists(folder))
                folder = Environment.GetFolderPath(Environment.SpecialFolder.UserProfile);
            var terminal = session.Console = new DesktopPseudoConsole(Path.Combine(Environment.SystemDirectory, "cmd.exe"),
                "/D", folder, input.columns, input.rows);
            PostPanelTerminal(source, id, "started", folder);
            var output = ReadPanelTerminal(terminal, source, id, session);
            uint exitCode = await terminal.WaitForExit();
            session.Console = null;
            await Task.Run((Action)terminal.CloseTerminal);
            try { await output; }
            finally { terminal.Dispose(); }
            PostPanelTerminal(source, id, "closed", session.Closing || exitCode == 0 ?
                "CMD 会话已结束。" : "CMD 会话已退出（状态码 " + exitCode + "）。");
        } catch (Exception error) {
            if (!session.Closing) PostPanelTerminal(source, id, "error", error.Message);
        } finally { panelTerminals.Remove(id); }
    }

    private async Task ReadPanelTerminal(DesktopPseudoConsole terminal, Uri source, Guid id, PanelTerminalSession session)
    {
        byte[] output = new byte[8192];
        int count;
        while ((count = await terminal.Output.ReadAsync(output, 0, output.Length)) != 0)
            if (!session.Closing) PostPanelTerminal(source, id, "output", Convert.ToBase64String(output, 0, count));
    }

    private void PostPanelTerminal(Uri source, Guid id, string state, string data)
    {
        if (IsDisposed || !source.Equals(web.Source)) return;
        try { web.CoreWebView2.PostWebMessageAsJson(panelTerminalJson.Serialize(new { panelTerminal = id.ToString("D"), state, data })); }
        catch (InvalidOperationException) { }
    }

    private static void StopPanelTerminal(PanelTerminalSession session)
    {
        session.Closing = true;
        if (session.Console != null) session.Console.Stop();
    }

    private void ClosePanelTerminals()
    {
        foreach (var session in panelTerminals.Values) StopPanelTerminal(session);
    }

    protected override async void OnFormClosing(FormClosingEventArgs args)
    {
        base.OnFormClosing(args);
        if (args.Cancel || terminalShutdownReady || panelTerminals.Count == 0 || args.CloseReason == CloseReason.WindowsShutDown) return;
        args.Cancel = true;
        if (waitingForTerminals) return;
        waitingForTerminals = true;
        ClosePanelTerminals();
        var pending = new List<Task>();
        foreach (var session in panelTerminals.Values)
            if (session.Completion != null) pending.Add(session.Completion);
        await Task.WhenAny(Task.WhenAll(pending), Task.Delay(5000));
        terminalShutdownReady = true;
        if (!IsDisposed) BeginInvoke((Action)Close);
    }
}
