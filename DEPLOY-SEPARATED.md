# 五端完全独立分发与分服部署目录说明

每个子目录均**零跨目录依赖**，可直接整目录压缩分发或分别上传到各自独立的服务器：

1. `01-desktop-client/` — 用户桌面端分发目录（含 Windows 客户端源码、本地运行后端、纯用户前端、`desktop-config.example.json`、`README.md`）。
2. `02-user-web/` — 用户 Web 纯静态前端（含 `index.html`、`studio/studio-config.js`、`nginx.conf`、`Dockerfile`、`README.md`）。
3. `03-user-api/` — 用户业务后端（含 `src/server-user.js`、`.env.example`、`Dockerfile`、`start.sh`、`README.md`）。
4. `04-admin-web/` — 后台纯静态前端（含 `merchant.html`、`platform.html`、`studio/studio-config.js`、`nginx.conf`、`Dockerfile`、`README.md`）。
5. `05-admin-api/` — 后台用户总后端（含 `src/server-admin.js`、`.env.example`、`Dockerfile`、`start.sh`、`README.md`）。

如需单机一键联调演示，可在当前根目录执行：
```bash
docker compose -f docker-compose.separated.yml up -d --build --wait
curl -fsS http://localhost/ready
curl -fsS http://localhost:8080/ready
```

PostgreSQL 就绪后，migrate 容器执行全部迁移并退出。两个 API 就绪后，Nginx 开放用户工作台（http://localhost/）及管理界面（http://localhost:8080/merchant、http://localhost:8080/platform）。单机端口默认绑定回环地址。更新版本时重新执行同一条 up 命令，已应用的迁移会跳过。

独立部署时，先准备共享 PostgreSQL，再按 05-admin-api/README.md 执行迁移，最后启动两个 API 和两个 Web。独立 Docker Web 容器通过 USER_API_UPSTREAM、ADMIN_API_UPSTREAM 连接服务器内网中可达的上游地址。静态托管也可在 studio/studio-config.js 填写两个 API 的 HTTPS 地址并使用 bearer。

长期部署在首次启动前设置 POSTGRES_PASSWORD（建议使用随机十六进制字符串）、FAI_MODEL_SECRET_KEY（openssl rand -hex 32）和 FAI_MERCHANT_MODEL_KEY（openssl rand -base64 32），保持密钥稳定。公网 Web 与 API 使用 HTTPS。同域 cookie 方式要求 API 看到真实 HTTPS 协议和包含端口的原始 Host，需在受信反代设置转发头，并在 API 配置 TRUSTED_PROXY_CIDRS 为该反代的地址。

用户 API 镜像包含 FFmpeg、ffprobe、libx264 及中文字幕字体。服务端模型列表来自 MODEL_PROVIDERS_JSON，或在用户 API 中挂载只读配置并设置 MODEL_PROVIDERS_FILE。两者选择其一，配置示例见 03-user-api/model-providers.example.json。远端模型通过 keyEnv 引用传给用户 API 容器的密钥变量。用户登录后可在 /v1/models 查看当前工作区可用的模型。在两个 API 同时配置 FAI_MERCHANT_MODEL_KEY 后，也可在商家管理端添加工作区模型。注册需要在管理 API 配置短信和邮件投递，详见 05-admin-api/AUTH.md。
