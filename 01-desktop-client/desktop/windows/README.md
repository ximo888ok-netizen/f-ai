# F-AI Studio Windows 安装包

适用于 x64 版 Windows 10 和 Windows 11，运行需要 .NET Framework 4.6.2 或更高版本及 Microsoft Edge WebView2 Runtime。按当前 Windows 用户安装，开始菜单中打开 **F-AI Studio**。本机后端只监听 `127.0.0.1:18261`，随工作台窗口启动和关闭。首次打开空数据库时，保留预填的「本机测试账号」，手动输入测试密码 `1` 并登录。测试账号可在账户积分页加测试积分。再次启动沿用原测试工作区。已有普通账号时点击「登录已有账号」。商品草稿、素材和运营台账等数据保存在 `%LOCALAPPDATA%\F-AI Studio\data`。卸载保留该目录和 WebView2 用户配置。桌面包包含 Node.js 和视频处理工具，打开本机工作台与导出已上传的 MP4 无需配置第三方账号。

## 本机 Harness 扩展

在已配置 DeepSeek Harness 的电脑上，可从「能力中心 → 管理技能 → Harness 插件」管理本机个人工作区的扩展。启动 F/AI Studio 前，将 `FAI_HARNESS_CLI` 设为官方 `@deepseek-ai/dsh` 的 `lib/bin.js` 绝对路径，并让 pnpm 位于该安装的 `node_modules/.bin` 或系统 PATH。验收使用 Node.js 24.14、Harness 0.2.2-rc.5 和 pnpm 10.33。每个个人工作区使用桌面数据目录下独立的 `harness/<workspaceId>` 作为 `DSH_HOME`。启停修改下一次启动的 `web` profile。

## 右侧栏 CMD 终端

在右侧栏选择「打开终端」即可启动本机 Windows CMD。会话使用普通用户权限，起始目录为当前面板已选的本机 Git 仓库，未选仓库时打开用户目录。

## 构建

在 x64 Windows 上准备 PowerShell 7、.NET Framework 的 C# 编译器、NSIS 3、带 npm 的 Windows x64 Node.js 24 ZIP、Microsoft.Web.WebView2 NuGet 包及带 `libopenh264` 的 Windows x64 FFmpeg LGPL 构建。解压各依赖并按上游提供的信息核对完整性。WebView2 包需要包含 `lib/net462` 和 `runtimes/win-x64/native`。FFmpeg 需要包含 `bin/ffmpeg.exe`、`bin/ffprobe.exe` 及对应的 DLL。安装包内附带依赖的许可证和 FFmpeg 构建出处。

```powershell
$build = @{
    NodeDirectory  = 'C:\fai-build\node-win-x64'
    WebViewSdk     = 'C:\fai-build\webview2'
    MediaDirectory = 'C:\fai-build\ffmpeg-lgpl-win64'
    MediaSource    = 'https://github.com/FFmpeg-Builds/FFmpeg-Builds/releases'
    MakeNsis       = 'C:\fai-build\nsis\makensis.exe'
    BuildDirectory = 'C:\fai-build\stage'
    OutputFile     = 'C:\fai-build\F-AI-Studio-Setup-x64.exe'
}
.\desktop\windows\Build-Installer.ps1 @build
```

将 `MediaSource` 替换为所使用的 FFmpeg 下载链接。使用全新的构建目录及目标文件。脚本按后端的锁文件安装依赖，合并 Windows 工作台样式，并将源码中的应用图标嵌入启动器和安装包。安装后可从桌面或开始菜单打开工作台。安装包内含 `build-info.json`，记录源码提交、是否含有本地跟踪文件变更和构建时间。安装包旁边生成 SHA-256 校验文件。

可用 `F-AI-Studio-Setup-x64.exe /S` 静默安装。安装前先关闭正在运行的工作台。常规构建生成的安装包未做 Authenticode 签名。

## 内测分发

在 GitHub Actions 手动运行 Windows desktop installer，从 windows-installer 下载 EXE 和 SHA-256 文件。推送与 backend/package.json 版本匹配的 v号测试 标签时，工作流还会把文件附到 GitHub 预发布版本，供内测分发。
