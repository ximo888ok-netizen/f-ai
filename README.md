# F/AI Studio

## 12 月 7 日桌面联测版

| 入口 | 用途 |
| --- | --- |
| [主分支 `main`](https://github.com/ximo888ok-netizen/f-ai/tree/main) | 团队合并前后端代码的入口。 |
| [测试分支 `test/v0.3.5-20261207`](https://github.com/ximo888ok-netizen/f-ai/tree/test/v0.3.5-20261207) | 12 月 7 日打包的桌面版本，应用内版本号为 0.3.5，构建对应提交 [`09463f8`](https://github.com/ximo888ok-netizen/f-ai/commit/09463f871e8a076fba8b2f4115881197a2a843df)。 |

这次整合了商品视频工作台，修复了商家邀请与返回用户工作台的链接、客服统计以及 Windows 构建使用的 FFmpeg 下载来源。前后端通过了两种数据库的全量回归和全新环境分服部署验收。[全量回归](https://github.com/ximo888ok-netizen/f-ai/actions/runs/47679017466) · [分服部署](https://github.com/ximo888ok-netizen/f-ai/actions/runs/47679017520)

**下载与复测**

1. 登录 GitHub 后[下载 Windows x64 安装包](https://github.com/ximo888ok-netizen/f-ai/actions/runs/47822476353/artifacts/16059309869)。解压 `windows-installer`，里面有安装程序和配套的 SHA-256 校验文件。[云端安装、启动、重新打开与卸载记录](https://github.com/ximo888ok-netizen/f-ai/actions/runs/47822476353)
2. 打开 F-AI Studio，登录测试工作区，进入「工作台 → 视频生成 → 商品视频工作台」。点「载入示例」，生成分镜、改一条字幕，再保存并重新打开。确认合成后下载一份 MP4，核对时长和字幕。[完整复测步骤](docs/2026-12-06-整合版联调说明.md)
3. 获取本次源码，在现有仓库执行以下命令。后续需要单独重建桌面测试包时，在 Actions 里选择 **Windows desktop installer**，手动选择测试分支，保留默认的内部构建选项。

```shell
git fetch origin --prune
git switch test/v0.3.5-20261207
git pull --ff-only origin test/v0.3.5-20261207
```

**旧分支归档**　已合并的前端、后端和联调提交可从 `main` 的历史查看。11 月 30 日两条独立发布线的原始提交仍可从 [v0.3.6 测试标签](https://github.com/ximo888ok-netizen/f-ai/tree/v0.3.6测试) 和 [v0.3.7 归档标签](https://github.com/ximo888ok-netizen/f-ai/tree/archive/2026-12-07/desktop-v0.3.7) 取回。

## 开发入口

- 用户桌面端、用户网页、用户 API、管理网页和管理 API 分别由 `01-desktop-client/` 至 `05-admin-api/` 维护。分服发布从这些目录打包 Git 跟踪的文件，部署见 [分服部署说明](DEPLOY-SEPARATED.md)。

- [服务端](backend/README.md)包含本地启动、数据库迁移和 API 说明。
- [正式前端](前端设计审查/)包含工作台与商家后台的页面、脚本和运行素材，由服务端提供。
- [图片生成](前端设计审查/image-generation/)包含快速模式、高级模式和 Agent 生图的共享代码。
- [Windows 桌面端](desktop/windows/README.md)包含 WebView2 应用与安装包构建说明。

## 版本更新

- [2026-12-06 前后端整合测试版 · 首次部署、模型选择与视频导出复测](docs/2026-12-06-整合版联调说明.md)
- [2026-12-04 商品视频工作台 · 五步分镜制作与交付](docs/2026-12-04-商品视频工作台.md)
- [v0.3.5测试 更新说明](docs/v0.3.5测试-更新说明.md)
- [v0.3.4测试 更新说明](docs/v0.3.4测试-更新说明.md)
- [v0.3.3测试 更新说明](docs/v0.3.3测试-更新说明.md)
- [v0.3.2测试 更新说明](docs/v0.3.2测试-更新说明.md)

- [v0.3.1测试 更新说明](docs/v0.3.1测试-更新说明.md)

- [v0.3.0 更新说明](docs/2026-11-29-v0.3.0-更新说明.md)

## 项目计划

- [2026-12-01 工作台前端优化交接](docs/2026-12-01-工作台前端优化交接.md)包含升级路径、浏览器复验和视觉截图。
- [2026-11-25 工作台联调交接](docs/2026-11-25-工作台联调交接.md)包含已验收版本、复验入口及剩余工作。
- [V1 开发计划](docs/企业AI生态平台V1开发计划.docx)
