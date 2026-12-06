# 01-desktop-client（独立用户桌面端分发包）

本目录完全自包含桌面端所需前端（仅用户工作台，无任何管理后台页面）、本地采集后端及 Windows WebView2 客户端源码，可直接打包分发。

## 1. 连接远端服务器配置
复制 `desktop-config.example.json` 为 `desktop-config.json`：
- **mode = "local"**（推荐，保留桌面本地浏览器店铺采集与自动化）：填写 `apiBaseUrl`（用户后端地址）和 `adminApiBaseUrl`（后台总后端地址），保持 `authMode: "bearer"`。
- **mode = "remote"**（纯桌面套壳）：填写 `webUrl` 直接加载远端用户 Web 前端域名。

## 2. 本地调试启动 / 构建 Windows 安装包
- 独立目录首次启动需要 Windows x64、Node.js 24 和 npm。在本目录运行 `powershell -ExecutionPolicy Bypass -File .\start-desktop-local.ps1`，打开终端 `Studio desktop ready at ...` 打印的完整地址。默认本机体验入口为 `http://127.0.0.1:18261/?desktopTrial=1`，使用预填的“本机测试账号”和密码 1。连接远端 API 后，终端会打印普通登录地址，请使用远端账号。
- 默认配置把本地体验数据保存在 `%LOCALAPPDATA%/F-AI Studio/source-data`。如需分镜视频导出，将 FFmpeg、ffprobe 加入 PATH。默认使用 libx264；使用支持 libopenh264 的构建时设置 `VIDEO_EXPORT_ENCODER=libopenh264`。
- 构建原生安装包需要可验证来源的 Git 检出。请保留仓库的 `.git`，从该检出运行 `01-desktop-client/desktop/windows/Build-Installer.ps1`，构建参数见 `desktop/windows/README.md`。
