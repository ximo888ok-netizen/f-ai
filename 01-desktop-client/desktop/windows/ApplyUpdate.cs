using System;
using System.Collections.Generic;
using System.IO;
using System.Text;

// Runs only inside the signed/verified update installation flow. The staged payload
// and rollback copies live on the target volume. User data stays outside this tree.
internal static class ApplyUpdate
{
    private const string Owner = "F-AI Studio update transaction v1";
    private static string install, work, stage, backup, journal;

    private static int Main(string[] args)
    {
        try
        {
            if (args.Length < 2) throw new ArgumentException("Missing update arguments.");
            install = Path.GetFullPath(args[1]).TrimEnd(Path.DirectorySeparatorChar);
            if (!Path.IsPathRooted(install) || Path.GetPathRoot(install).TrimEnd('\\') == install ||
                !File.Exists(Path.Combine(install, "F-AI Studio.exe")) ||
                !File.Exists(Path.Combine(install, "build-info.json")))
                throw new IOException("未找到原有 F-AI Studio 安装目录。");
            NoReparse(install);
            work = install + ".fai-update";
            stage = Path.Combine(work, "payload");
            backup = Path.Combine(work, "backup");
            journal = Path.Combine(work, "files.txt");
            if (args[0] == "prepare" && args.Length == 3) Prepare(long.Parse(args[2]));
            else if (args[0] == "commit" && args.Length == 2) Commit();
            else throw new ArgumentException("Unknown update action.");
            return 0;
        }
        catch (Exception error)
        {
            Console.Error.WriteLine(error.Message);
            return 1;
        }
    }

    private static void NoReparse(string path)
    {
        if ((File.GetAttributes(path) & FileAttributes.ReparsePoint) != 0)
            throw new IOException("更新路径包含重解析点：" + path);
    }

    private static void VerifyWork()
    {
        NoReparse(work);
        string marker = Path.Combine(work, "owner.txt");
        NoReparse(marker);
        if (File.ReadAllText(marker) != Owner) throw new IOException("更新目录已被占用。");
    }

    private static string Inside(string directory, string relative)
    {
        if (Path.IsPathRooted(relative) || relative.IndexOf(':') >= 0)
            throw new IOException("Invalid update path.");
        string full = Path.GetFullPath(Path.Combine(directory, relative));
        if (!full.StartsWith(directory + "\\", StringComparison.OrdinalIgnoreCase))
            throw new IOException("Invalid update path.");
        for (string path = full; path.Length >= directory.Length; path = Path.GetDirectoryName(path))
            if (File.Exists(path) || Directory.Exists(path)) NoReparse(path);
        return full;
    }

    private static void Prepare(long bytes)
    {
        if (Directory.Exists(work))
        {
            VerifyWork();
            if (File.Exists(journal) && !File.Exists(Path.Combine(work, "committed"))) Rollback();
            DeleteWorkTree(work);
        }
        if (bytes <= 0 || new DriveInfo(Path.GetPathRoot(install)).AvailableFreeSpace < checked(bytes + 32L * 1024 * 1024))
            throw new IOException("安装盘空间不足，原有程序仍可使用。");
        Directory.CreateDirectory(work);
        File.WriteAllText(Path.Combine(work, "owner.txt"), Owner);
        Directory.CreateDirectory(stage);
        Directory.CreateDirectory(backup);
    }

    private static void Commit()
    {
        VerifyWork();
        if (File.Exists(journal)) throw new IOException("未完成上一次更新恢复。");
        if (!File.Exists(Path.Combine(stage, "F-AI Studio.exe")) || !File.Exists(Path.Combine(stage, "Uninstall.exe")))
            throw new IOException("更新文件不完整。");
        var entries = new List<string>();
        foreach (string file in Directory.GetFiles(stage, "*", SearchOption.AllDirectories))
        {
            string relative = file.Substring(stage.Length + 1);
            Inside(stage, relative);
            entries.Add((File.Exists(Inside(install, relative)) ? "1 " : "0 ") + relative);
        }
        // Persist the complete recovery plan before replacing the first file.
        string temp = journal + ".tmp";
        using (var stream = new FileStream(temp, FileMode.CreateNew, FileAccess.Write, FileShare.None))
        using (var writer = new StreamWriter(stream, new UTF8Encoding(false)))
        {
            foreach (string entry in entries) writer.WriteLine(entry);
            writer.Flush();
            stream.Flush(true);
        }
        File.Move(temp, journal);
        try
        {
            foreach (string entry in entries)
            {
                string relative = entry.Substring(2);
                string source = Inside(stage, relative), target = Inside(install, relative);
                Directory.CreateDirectory(Path.GetDirectoryName(target));
                if (entry[0] == '1')
                {
                    string old = Inside(backup, relative);
                    Directory.CreateDirectory(Path.GetDirectoryName(old));
                    File.Replace(source, target, old, true);
                }
                else File.Move(source, target);
            }
            File.WriteAllText(Path.Combine(work, "committed"), Owner);
        }
        catch
        {
            Rollback();
            File.Delete(journal);
            throw;
        }
        // An interrupted cleanup is retried on the next update.
        try { DeleteWorkTree(work); }
        catch (IOException) { }
        catch (UnauthorizedAccessException) { }
    }

    private static void Rollback()
    {
        string[] entries = File.ReadAllLines(journal);
        for (int i = entries.Length - 1; i >= 0; i--)
        {
            string entry = entries[i];
            if (entry.Length < 3 || entry[1] != ' ' || (entry[0] != '0' && entry[0] != '1'))
                throw new IOException("Invalid update journal.");
            string relative = entry.Substring(2);
            string target = Inside(install, relative), old = Inside(backup, relative);
            if (entry[0] == '1' && File.Exists(old))
            {
                if (File.Exists(target)) File.Replace(old, target, null, true);
                else File.Move(old, target);
            }
            else if (entry[0] == '0' && !File.Exists(Inside(stage, relative)) && File.Exists(target))
                File.Delete(target);
        }
    }

    private static void DeleteWorkTree(string path)
    {
        // Remove only transaction files. Never follow mount points or directory links.
        NoReparse(path);
        foreach (string child in Directory.GetDirectories(path)) DeleteWorkTree(child);
        foreach (string file in Directory.GetFiles(path))
        {
            NoReparse(file);
            if (path == work && (Path.GetFileName(file) == "owner.txt" || Path.GetFileName(file) == "committed" || file == journal)) continue;
            File.Delete(file);
        }
        if (path == work)
        {
            File.Delete(journal);
            File.Delete(Path.Combine(work, "committed"));
            File.Delete(Path.Combine(work, "owner.txt"));
        }
        Directory.Delete(path);
    }
}
