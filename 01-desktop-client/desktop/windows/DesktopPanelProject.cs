using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.IO;
using System.Linq;
using System.Text;
using System.Text.RegularExpressions;
using System.Threading.Tasks;
using System.Web.Script.Serialization;
using System.Windows.Forms;
using Microsoft.Win32;

internal sealed partial class StudioWindow
{
    private readonly Dictionary<string, string> panelProjectRepositories = new Dictionary<string, string>();
    private bool panelProjectBusy;

    private async void HandlePanelProject(string message, Uri source)
    {
        string[] parts = message.Split('|');
        Guid request;
        if (parts.Length != 3 || !Guid.TryParseExact(parts[0], "D", out request)) return;
        var response = new Dictionary<string, object> { { "panelProjectRequest", parts[0] } };
        if (panelProjectBusy) {
            response["error"] = "已有本机项目操作正在运行。";
            PostPanelProjectResponse(source, response);
            return;
        }
        panelProjectBusy = true;
        try {
            if (remoteOrigin != null) throw new InvalidOperationException("请从本机工作台使用此操作。");
            string scope = PanelProjectScope(parts[2]);
            string current;
            panelProjectRepositories.TryGetValue(scope, out current);
            switch (parts[1]) {
                case "pickGit":
                    string picked = PickPanelProjectFolder(current, "选择要查看变更的本机 Git 仓库根目录");
                    if (picked == null) { response["result"] = new { cancelled = true }; break; }
                    response["result"] = await Task.Run(() => ReadPanelGit(picked));
                    panelProjectRepositories[scope] = picked;
                    break;
                case "status":
                    response["result"] = current == null ? null : await Task.Run(() => ReadPanelGit(current));
                    break;
                default: throw new ArgumentException("未知项目面板操作。");
            }
        } catch (Exception error) { response["error"] = error.Message; }
        finally { panelProjectBusy = false; }
        PostPanelProjectResponse(source, response);
    }

    private void PostPanelProjectResponse(Uri source, Dictionary<string, object> response)
    {
        if (IsDisposed || web.Source != source) return;
        try { web.CoreWebView2.PostWebMessageAsJson(new JavaScriptSerializer().Serialize(response)); }
        catch (InvalidOperationException) { }
    }

    private static string PanelProjectScope(string value)
    {
        string[] parts = value.Split('/');
        Guid workspace, account, item;
        if (parts.Length != 4 || (parts[2] != "project" && parts[2] != "chat") ||
            !Guid.TryParseExact(parts[0], "D", out workspace) || !Guid.TryParseExact(parts[1], "D", out account) ||
            !Guid.TryParseExact(parts[3], "D", out item))
            throw new ArgumentException("请先选择已登录工作区的项目或会话。");
        return workspace.ToString("D") + "/" + account.ToString("D") + "/" + parts[2] + "/" + item.ToString("D");
    }

    private string PickPanelProjectFolder(string selected, string title)
    {
        using (var dialog = new FolderBrowserDialog { Description = title, SelectedPath = selected ?? "", ShowNewFolderButton = false })
            return dialog.ShowDialog(this) == DialogResult.OK ? LocalPanelProjectFolder(dialog.SelectedPath) : null;
    }

    private static string LocalPanelProjectFolder(string path)
    {
        var folder = new DirectoryInfo(Path.GetFullPath(path));
        if (folder.FullName.StartsWith(@"\\") || !folder.Exists || new DriveInfo(folder.Root.FullName).DriveType == DriveType.Network)
            throw new IOException("请选择可访问的本机文件夹。");
        for (var parent = folder; parent != null; parent = parent.Parent)
            if ((parent.Attributes & FileAttributes.ReparsePoint) != 0)
                throw new IOException("请选择本机文件夹的实际位置。");
        return folder.FullName;
    }

    private static object ReadPanelGit(string path)
    {
        string directory = LocalPanelProjectFolder(path);
        string metadata = Path.Combine(directory, ".git");
        if (!Directory.Exists(metadata)) throw new InvalidOperationException("请选择包含 .git 文件夹的仓库根目录。");
        LocalPanelProjectFolder(metadata);
        if (File.Exists(Path.Combine(metadata, "commondir")) ||
            File.Exists(Path.Combine(metadata, @"objects\info\alternates")) ||
            File.Exists(Path.Combine(metadata, @"objects\info\http-alternates")))
            throw new InvalidOperationException("此预览需要在仓库目录内保存完整 Git 元数据。");
        string config = Path.Combine(metadata, "config");
        var configInfo = new FileInfo(config);
        if (!configInfo.Exists || (configInfo.Attributes & FileAttributes.ReparsePoint) != 0 || configInfo.Length > 65536)
            throw new InvalidOperationException("无法读取仓库的 Git 配置。");

        string git = FindPanelGit();
        if (git == null) throw new InvalidOperationException("未找到 Git for Windows，请安装后重试。");
        using (new FileStream(config, FileMode.Open, FileAccess.Read, FileShare.Read))
            return ReadPanelGitChanges(git, directory);
    }

    private static string FindPanelGit()
    {
        var roots = new List<string> {
            Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.ProgramFiles), "Git"),
            Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData), @"Programs\Git") };
        foreach (var hive in new[] { Registry.CurrentUser, Registry.LocalMachine }) {
            using (var entry = hive.OpenSubKey(@"SOFTWARE\GitForWindows")) {
                var installed = entry == null ? null : entry.GetValue("InstallPath") as string;
                if (!String.IsNullOrEmpty(installed) && Path.IsPathRooted(installed) && !installed.StartsWith(@"\\")) roots.Add(installed);
            }
        }
        return roots.Select(root => Path.Combine(root, @"cmd\git.exe")).FirstOrDefault(File.Exists);
    }

    private static object ReadPanelGitChanges(string git, string directory)
    {
        // A read-only Git command can still launch a filter or fsmonitor program from repository configuration.
        var keys = RunPanelGit(git, directory, "config --file .git/config --no-includes --null --name-only --list");
        if (keys.Truncated || keys.Text.Split(new[] { '\0' }, StringSplitOptions.RemoveEmptyEntries).Any(key =>
            !Regex.IsMatch(key, @"\A(?:core\.(?:repositoryformatversion|filemode|bare|logallrefupdates|symlinks|ignorecase|autocrlf|eol|safecrlf)|remote\..+\.(?:url|fetch|pushurl|push|tagopt|prune)|branch\..+\.(?:remote|merge|rebase)|user\.(?:name|email)|init\.defaultbranch)\z", RegexOptions.IgnoreCase)))
            throw new InvalidOperationException("此仓库使用额外的 Git 配置，暂时无法安全预览变更。");

        string options = "--no-optional-locks --no-pager -c core.fsmonitor=false -c core.quotePath=false ";
        var lineEndings = RunPanelGit(git, directory, "config --null --get-regexp ^core[.](autocrlf|eol|safecrlf)$", true);
        foreach (var entry in lineEndings.Text.Split(new[] { '\0' }, StringSplitOptions.RemoveEmptyEntries)) {
            var setting = entry.Split('\n');
            if (setting.Length == 2 && Regex.IsMatch(setting[0], @"\Acore\.(autocrlf|eol|safecrlf)\z") &&
                Regex.IsMatch(setting[1], @"\A(true|false|yes|no|on|off|1|0|input|warn|crlf|lf|native)\z", RegexOptions.IgnoreCase))
                options += "-c " + setting[0] + "=" + setting[1] + " ";
        }
        var status = RunPanelGit(git, directory, options + "status --porcelain=v1 -z --untracked-files=all --ignore-submodules=all --no-renames");
        var unstaged = RunPanelGit(git, directory, options + "diff --no-ext-diff --no-textconv --no-color --ignore-submodules=all --");
        var staged = RunPanelGit(git, directory, options + "diff --cached --no-ext-diff --no-textconv --no-color --ignore-submodules=all --");
        return new { directory = new DirectoryInfo(directory).Name,
            status = status.Truncated ? status.Text.Substring(0, status.Text.LastIndexOf('\0') + 1) : status.Text,
            unstaged = unstaged.Text, staged = staged.Text,
            truncated = status.Truncated || unstaged.Truncated || staged.Truncated };
    }

    private sealed class PanelGitOutput
    {
        public string Text;
        public bool Truncated;
    }

    private static async Task<PanelGitOutput> ReadPanelGitOutput(StreamReader stream)
    {
        const int max = 80000;
        var buffer = new char[4096];
        var text = new StringBuilder();
        bool truncated = false;
        int count;
        while ((count = await stream.ReadAsync(buffer, 0, buffer.Length).ConfigureAwait(false)) != 0) {
            int accepted = Math.Min(count, max - text.Length);
            text.Append(buffer, 0, accepted);
            if (accepted < count) truncated = true;
        }
        return new PanelGitOutput { Text = text.ToString(), Truncated = truncated };
    }

    private static PanelGitOutput RunPanelGit(string git, string folder, string args, bool readLineEndings = false)
    {
        var start = new ProcessStartInfo(git, args) {
            WorkingDirectory = folder, UseShellExecute = false, CreateNoWindow = true,
            RedirectStandardOutput = true, RedirectStandardError = true,
            StandardOutputEncoding = Encoding.UTF8, StandardErrorEncoding = Encoding.UTF8 };
        foreach (string key in start.EnvironmentVariables.Keys.Cast<string>().ToArray())
            if (key.StartsWith("GIT_", StringComparison.OrdinalIgnoreCase)) start.EnvironmentVariables.Remove(key);
        if (!readLineEndings) {
            start.EnvironmentVariables["GIT_CONFIG_NOSYSTEM"] = "1";
            start.EnvironmentVariables["GIT_CONFIG_GLOBAL"] = "NUL";
        }
        start.EnvironmentVariables["GIT_TERMINAL_PROMPT"] = "0";
        start.EnvironmentVariables["GIT_NO_LAZY_FETCH"] = "1";
        using (var process = Process.Start(start)) {
            if (process == null) throw new InvalidOperationException("未能启动 Git。");
            var output = ReadPanelGitOutput(process.StandardOutput);
            var error = ReadPanelGitOutput(process.StandardError);
            if (!process.WaitForExit(8000)) {
                try { process.Kill(); } catch (InvalidOperationException) { }
                throw new TimeoutException("读取 Git 变更超时，请重试。");
            }
            if (!Task.WaitAll(new Task[] { output, error }, 2000)) throw new TimeoutException("读取 Git 输出超时。");
            if (process.ExitCode != 0 && !(readLineEndings && process.ExitCode == 1))
                throw new InvalidOperationException("无法读取此仓库的 Git 变更。");
            return output.Result;
        }
    }
}
