using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.Drawing;
using System.Globalization;
using System.IO;
using System.Net;
using System.Reflection;
using System.Security.Cryptography;
using System.Text;
using System.Text.RegularExpressions;
using System.Threading.Tasks;
using System.Web.Script.Serialization;
using System.Windows.Forms;

// The host can serve HTTP for internal tests. Only a manifest signed with the
// embedded public key can authorize a package, and package URLs are fixed.
internal sealed class DesktopRelease
{
    internal const string Feed = "http://8.163.120.167/desktop-updates/";
    private const string Modulus = "wNjbrMegouiNJ5TOpyLqIzAbQ50Ifhnj+8nIbwKYPK9CnH62/Vlby5E4ouhTr8L6za7VHShnB1onOgxkvuTvqYBSo5OFcv73HbWUjrs8hlPCWtuSgguJfj4uc0GS2S9B9iHU56s3USVeEITttj0QPRLfR/8UG9CBbxYx+L8zA3eJuLrLXCVGDiX8sXLKiFOqFnIU/w3ijyjhlNccZzRdCtm+4zB9E96VbHACqwBP2mTD2VgklWpOUftlY/ytbS9mXPBoPIOwtaxvJfy3Ow3Bp9dWSZwxgRmGu5FVVTJG/FCwy1QK8wWUQSbLx+MizoC2+hStkiunO3G7lb9YKGOuuUSTfwYnhUL50nUKZs667mI46yoL1GtpLTw6yG5lBHGDkmRyZUuJzIG1yGR5iGINWGy+tgPHXk9iES3BznvgLhean2Cjy8a+cPiknafH+tC59Uy7oYR6tG6/y1u4dHQHXc+rQ+TyIxTKG+oMxhEvd/VvX2y+OgTiG5yX3bbmbxnh";
    internal readonly Version Number;
    internal readonly string Label, Hash;
    internal readonly long Size;
    private DesktopRelease(Version version, string label, long size, string hash)
    { Number = version; Label = label; Size = size; Hash = hash; }

    internal static DesktopRelease Parse(string json)
    {
        var fields = new JavaScriptSerializer { MaxJsonLength = 8192 }.Deserialize<Dictionary<string,object>>(json);
        string label = fields["version"] as string, hash = fields["sha256"] as string;
        string sizeText = Convert.ToString(fields["bytes"], CultureInfo.InvariantCulture);
        long size; Version number;
        if (!Regex.IsMatch(label ?? "", @"\A(0|[1-9][0-9]{0,3})\.(0|[1-9][0-9]{0,3})\.(0|[1-9][0-9]{0,3})\z")
            || !Version.TryParse(label, out number) || number.ToString(3) != label
            || !Regex.IsMatch(hash ?? "", @"\A[0-9a-f]{64}\z")
            || !Int64.TryParse(sizeText, NumberStyles.None, CultureInfo.InvariantCulture, out size)
            || size.ToString(CultureInfo.InvariantCulture) != sizeText || size < 1048576 || size > 1073741824)
            throw new InvalidDataException("更新清单格式不正确。");
        byte[] signed = Encoding.ASCII.GetBytes("FAI-Desktop-Update/1\n" + label + "\n" + sizeText + "\n" + hash + "\n");
        byte[] sig = Convert.FromBase64String((string)fields["signature"]);
        using (var rsa = new RSACryptoServiceProvider(new CspParameters(24))) {
            rsa.PersistKeyInCsp = false;
            rsa.ImportParameters(new RSAParameters { Modulus = Convert.FromBase64String(Modulus), Exponent = new byte[] {1,0,1} });
            if (!rsa.VerifyData(signed, CryptoConfig.MapNameToOID("SHA256"), sig))
                throw new InvalidDataException("更新清单签名验证失败。");
        }
        return new DesktopRelease(number, label, size, hash);
    }

    private static HttpWebResponse Open(string path, int timeout)
    {
        var request = (HttpWebRequest)WebRequest.Create(Feed + path);
        request.AllowAutoRedirect = false; request.Timeout = timeout; request.ReadWriteTimeout = timeout;
        request.CachePolicy = new System.Net.Cache.RequestCachePolicy(System.Net.Cache.RequestCacheLevel.BypassCache);
        var response = (HttpWebResponse)request.GetResponse();
        if (response.StatusCode != HttpStatusCode.OK) {
            response.Dispose(); throw new IOException("官网更新服务暂时不可用。");
        }
        return response;
    }
    internal static DesktopRelease Latest()
    {
        using (var response = Open("latest.json",8000))
        using (var body = response.GetResponseStream())
        using (var data = new MemoryStream()) {
            var chunk = new byte[2048]; int count;
            while ((count = body.Read(chunk,0,chunk.Length)) > 0) {
                if (data.Length + count > 8192) throw new InvalidDataException("更新清单过大。");
                data.Write(chunk,0,count);
            }
            return Parse(Encoding.UTF8.GetString(data.ToArray()));
        }
    }
    internal void Download(string file, IProgress<int> progress)
    {
        using (var response = Open(Label + "/F-AI-Studio-Setup-x64.exe",30000))
        using (var input = response.GetResponseStream())
        using (var output = new FileStream(file, FileMode.CreateNew, FileAccess.Write, FileShare.None))
        using (var sha = SHA256.Create()) {
            if (response.ContentLength >= 0 && response.ContentLength != Size) throw new InvalidDataException("安装包大小不符。");
            var buffer = new byte[65536]; int n, last = -1; long total = 0;
            var watch = Stopwatch.StartNew();
            while ((n = input.Read(buffer,0,buffer.Length)) > 0) {
                total += n;
                if (total > Size || watch.Elapsed > TimeSpan.FromMinutes(30)) throw new InvalidDataException("安装包下载未能完成。");
                sha.TransformBlock(buffer,0,n,buffer,0); output.Write(buffer,0,n);
                int percent = (int)(total * 100 / Size);
                if (percent != last) { progress.Report(percent); last = percent; }
            }
            sha.TransformFinalBlock(new byte[0],0,0);
            if (total != Size || BitConverter.ToString(sha.Hash).Replace("-","").ToLowerInvariant() != Hash)
                throw new InvalidDataException("安装包未通过完整性验证。");
            output.Flush(true);
        }
    }
}

internal sealed partial class StudioWindow
{
    private readonly Timer releaseTimer = new Timer { Interval = 10 * 60 * 1000 };
    private Button releaseButton;
    private DesktopRelease nextRelease;
    private bool checkingRelease, installingRelease;

    private async void StartUpdateChecks()
    {
        releaseTimer.Tick += async (sender, args) => await CheckDesktopRelease();
        FormClosed += (sender, args) => releaseTimer.Dispose();
        releaseTimer.Start();
        await CheckDesktopRelease();
    }
    private async Task CheckDesktopRelease()
    {
        if (checkingRelease || installingRelease || IsDisposed) return;
        checkingRelease = true;
        try {
            var release = await Task.Run(() => DesktopRelease.Latest());
            var installed = Assembly.GetExecutingAssembly().GetName().Version;
            if (IsDisposed || Disposing || release.Number <= new Version(installed.Major,installed.Minor,installed.Build)) return;
            if (nextRelease != null && release.Number < nextRelease.Number) return;
            nextRelease = release;
            if (releaseButton == null) {
                releaseButton = new Button { AutoSize = true, Height = 35, Anchor = AnchorStyles.Top | AnchorStyles.Right,
                    AccessibleName = "安装软件更新", UseVisualStyleBackColor = true, TabStop = true };
                releaseButton.Click += async (sender, args) => await InstallDesktopRelease();
                Controls.Add(releaseButton);
            }
            releaseButton.Text = "更新到 " + release.Label;
            releaseButton.Location = new Point(Math.Max(8,ClientSize.Width - releaseButton.PreferredSize.Width - 26),48);
            releaseButton.BringToFront();
        }
        catch (Exception e) { Trace.WriteLine("检查客户端更新失败：" + e.GetType().Name); }
        finally { checkingRelease = false; }
    }
    private async Task InstallDesktopRelease()
    {
        if (installingRelease || nextRelease == null) return;
        System.Threading.Mutex otherWindow;
        string otherMode = Program.CloudMode ? @"Local\FAI.Studio.DeviceTrial" : @"Local\FAI.Studio.Desktop";
        if (System.Threading.Mutex.TryOpenExisting(otherMode,out otherWindow)) {
            otherWindow.Dispose();
            MessageBox.Show(this,"请先关闭另外一个 F-AI Studio 窗口，再点击更新。","F-AI Studio");
            return;
        }
        installingRelease = true;
        releaseButton.Enabled = false;
        var release = nextRelease;
        string file = null; bool started = false;
        try {
            string dir = Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData),"F-AI Studio","updates");
            Directory.CreateDirectory(dir);
            file = Path.Combine(dir,"F-AI-" + release.Label + "-" + Guid.NewGuid().ToString("N") + ".exe");
            IProgress<int> progress = new Progress<int>(n => { if (!IsDisposed && !Disposing) releaseButton.Text = "正在下载 " + n + "%"; });
            await Task.Run(() => release.Download(file,progress));
            if (IsDisposed || Disposing) return;
            // Deny further writes or replacement from validation to process creation.
            using (var locked = new FileStream(file,FileMode.Open,FileAccess.Read,FileShare.Read))
            using (var sha = SHA256.Create()) {
                if (BitConverter.ToString(sha.ComputeHash(locked)).Replace("-","").ToLowerInvariant() != release.Hash)
                    throw new InvalidDataException("安装包在下载后发生变更。");
                string install = Path.GetFullPath(AppDomain.CurrentDomain.BaseDirectory).TrimEnd(Path.DirectorySeparatorChar);
                // NSIS takes the entire remainder of the command line as /D, including spaces.
                string arguments = (Program.CloudMode ? "/S /FAIUPDATE /FAICLOUD" : "/S /FAIUPDATE") + " /D=" + install;
                using (var installer = Process.Start(new ProcessStartInfo(file,arguments) {
                    UseShellExecute = false, WorkingDirectory = Path.GetDirectoryName(file)
                })) { if (installer == null) throw new IOException("无法启动安装程序。"); }
                started = true;
            }
            Close();
        } catch(Exception e) {
            if (!IsDisposed) MessageBox.Show(this,"更新未完成，可稍后重试。\n" + e.Message,"F-AI Studio",MessageBoxButtons.OK,MessageBoxIcon.Warning);
        } finally {
            if (!started && file != null) { try { File.Delete(file); } catch(IOException) {} catch(UnauthorizedAccessException) {} }
            if (!IsDisposed && !Disposing) { releaseButton.Enabled = true; releaseButton.Text = "更新到 " + release.Label; }
            installingRelease = false;
        }
    }
}
