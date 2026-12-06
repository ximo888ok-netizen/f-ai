# 01-desktop-client（独立用户桌面端分发包）

本目录完全自包含桌面端所需前端（仅用户工作台，无任何管理后台页面）、本地采集后端及 Windows WebView2 客户端源码，可直接打包分发。

## 1. 连接远端服务器配置
复制 `desktop-config.example.json` 为 `desktop-config.json`：
- **mode = "local"**（推荐，保留桌面本地浏览器店铺采集与自动化）：填写 `apiBaseUrl`（用户后端地址）和 `adminApiBaseUrl`（后台总后端地址），保持 `authMode: "bearer"`。
- **mode = "remote"**（纯桌面套壳）：填写 `webUrl` 直接加载远端用户 Web 前端域名。

## 2. 本地调试启动 / 构建 Windows 安装包
- 本地启动调试：`powershell -ExecutionPolicy Bypass -File .\start-desktop-local.ps1`
- 构建 Windows 安装包：在 Windows x64 环境下运行 `desktop\windows\Build-Installer.ps1`。
