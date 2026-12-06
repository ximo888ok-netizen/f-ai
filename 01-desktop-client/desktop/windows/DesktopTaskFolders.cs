using System;
using System.Collections.Generic;
using System.IO;
using System.Text;
using System.Web.Script.Serialization;
using System.Windows.Forms;

internal sealed partial class StudioWindow
{
    private object TaskFolderSetting(string command, string scope)
    {
        if (remoteOrigin != null || !String.IsNullOrEmpty(desktopConfig.ApiBaseUrl))
            throw new InvalidOperationException("此设置仅适用于本机任务服务。");
        string[] parts = scope.Split('/');
        Guid workspace, account;
        if (parts.Length != 2 || !Guid.TryParseExact(parts[0], "D", out workspace) || !Guid.TryParseExact(parts[1], "D", out account))
            throw new ArgumentException("请选择已登录的工作区。");
        string grants = Path.Combine(Program.State,"data","output-grants");
        Directory.CreateDirectory(grants);
        var json = new JavaScriptSerializer();
        string prefix = workspace.ToString("D") + "_" + account.ToString("D") + "_";
        var sources = Directory.GetFiles(grants, prefix + "*.json");
        Array.Sort(sources,StringComparer.Ordinal);
        string folder = null;
        int failures = 0;
        foreach (var source in sources) {
            var saved = json.Deserialize<Dictionary<string,object>>(File.ReadAllText(source));
            folder = saved["folder"] as string;
            var progress = Path.Combine(grants,"progress",Path.GetFileName(source));
            if (File.Exists(progress)) {
                var info = json.Deserialize<Dictionary<string,object>>(File.ReadAllText(progress));
                var entries = info["failed"] as Dictionary<string,object>;
                if (entries != null) failures += entries.Count;
            }
        }
        if (command != "taskFolder") {
            string picked = null;
            if(command == "pickTaskFolder") {
                using(var chooser = new FolderBrowserDialog { Description = "选择目录以自动保存本工作区新任务的结果",
                      SelectedPath = folder ?? "", ShowNewFolderButton = true }) {
                    if(chooser.ShowDialog(this) != DialogResult.OK) return new { folder, failures };
                    picked = Path.GetFullPath(chooser.SelectedPath);
                }
                // Verify create/write access before recording the grant.
                using (var probe = new FileStream(Path.Combine(picked, ".fai-"+Guid.NewGuid().ToString("N")+".tmp"),
                    FileMode.CreateNew, FileAccess.Write, FileShare.None, 1, FileOptions.DeleteOnClose)) probe.WriteByte(0);
            }
            if (!String.Equals(folder,picked,StringComparison.OrdinalIgnoreCase)) {
                long since = DateTimeOffset.UtcNow.ToUnixTimeMilliseconds();
                string file = Path.Combine(grants,prefix + since.ToString("D16")+"_"+Guid.NewGuid().ToString("N")+".json");
                var content = json.Serialize(new { workspace, account, since, folder=picked });
                File.WriteAllText(file+".tmp",content,new UTF8Encoding(false));
                File.Move(file+".tmp",file);
                folder = picked;
            }
        }
        return new { folder, failures };
    }
}
