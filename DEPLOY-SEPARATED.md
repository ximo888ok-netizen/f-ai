# 五端完全独立分发与分服部署目录说明

每个子目录均**零跨目录依赖**，可直接整目录压缩分发或分别上传到各自独立的服务器：

1. `01-desktop-client/` — 用户桌面端分发目录（含 Windows 客户端源码、本地运行后端、纯用户前端、`desktop-config.example.json`、`README.md`）。
2. `02-user-web/` — 用户 Web 纯静态前端（含 `index.html`、`studio/studio-config.js`、`nginx.conf`、`Dockerfile`、`README.md`）。
3. `03-user-api/` — 用户业务后端（含 `src/server-user.js`、`.env.example`、`Dockerfile`、`start.sh`、`README.md`）。
4. `04-admin-web/` — 后台纯静态前端（含 `merchant.html`、`platform.html`、`studio/studio-config.js`、`nginx.conf`、`Dockerfile`、`README.md`）。
5. `05-admin-api/` — 后台用户总后端（含 `src/server-admin.js`、`.env.example`、`Dockerfile`、`start.sh`、`README.md`）。

单机联调使用 Docker Compose 2.24 或更新版本，在当前根目录执行：
```bash
docker compose -f docker-compose.separated.yml up -d --build --wait
curl -fsS http://localhost/ready
curl -fsS http://localhost:8080/ready
```

PostgreSQL 就绪后，migrate 容器执行全部迁移并退出。两个 API 就绪后，Nginx 开放用户工作台（http://localhost/）及管理界面（http://localhost:8080/merchant、http://localhost:8080/platform）。两个网站的 `/ready` 分别检查用户 API 和后台 API。单机端口默认绑定回环地址，分别用 `FAI_USER_WEB_PORT` 与 `FAI_ADMIN_WEB_PORT` 调整。更新版本时重新执行同一条 up 命令，已应用的迁移会跳过。

独立部署时，先准备共享 PostgreSQL，再按 05-admin-api/README.md 执行迁移，最后启动两个 API 和两个 Web。独立 Docker Web 容器通过 USER_API_UPSTREAM、ADMIN_API_UPSTREAM 连接服务器内网中可达的上游地址。静态托管也可在 studio/studio-config.js 填写两个 API 的 HTTPS 地址并使用 bearer。

运维环境变量可参考 `deploy/separated/deployment.env.example`。设置 `FAI_WORKBENCH_ORIGIN` 为用户站点的实际来源，地址不要带结尾斜杠。`WEB_ORIGINS` 填两个网站的完整来源。

长期部署在首次启动前设置 POSTGRES_PASSWORD（建议使用随机十六进制字符串）、FAI_MODEL_SECRET_KEY（openssl rand -hex 32）和 FAI_MERCHANT_MODEL_KEY（openssl rand -base64 32），保持密钥稳定。

公网使用 HTTPS。如果 TLS 在额外的入口代理终止，让它保留原始 Host（含端口），只将经过 HTTPS 的请求转发给两个 Web 容器，并限制内层监听端口只接受该入口。在 Compose 根 .env 设置 FAI_HTTPS_ONLY_PROXY=1。这样内层 Nginx 总是发送固定的 HTTPS 协议并覆盖客户端提供的转发头。在两个 API 的专用环境文件设置 TRUSTED_PROXY_CIDRS，只填写直连内层 Nginx 的受信地址或专用子网。默认值 0 使用内层实际协议，适用于本机 HTTP 联调和直接终止 TLS 的 Nginx。

用户 API 镜像包含 FFmpeg、ffprobe、libx264 及中文字幕字体。两个 API 使用相同的服务端模型目录，使用户端能选模型、管理端能看到已占用的别名。可在 Compose 根 .env 设置 MODEL_PROVIDERS_JSON。需要自定义 keyEnv 时，把该名称对应的密钥写入共享的 separated-models.env，或设置 FAI_MODELS_ENV_FILE 指向运维密钥目录中的环境文件。共享文件也可同时设置 MODEL_PROVIDERS_JSON 和它引用的密钥。采用 MODEL_PROVIDERS_FILE 时，将同一配置只读挂载到两个 API 的同一路径，并在共享环境文件设置该路径，省略 MODEL_PROVIDERS_JSON。格式示例见 03-user-api/model-providers.example.json。两个 API 配置相同的 FAI_MERCHANT_MODEL_KEY 后，商家也可新增工作区模型。

注册验证按 05-admin-api/AUTH.md 设置 AUTH_SMS_* 和 AUTH_EMAIL_*。在 Compose 根 .env 或启动 compose 的 shell 中设置后，Compose 会传给管理 API。也可把它们写入 admin-api.env（FAI_ADMIN_ENV_FILE 可指向外部文件）。仅用户 API 需要的额外变量可写入 user-api.env（FAI_USER_ENV_FILE 可指定路径）。迁移命令和两个 API 共用的变量（如独立数据库路由配置）可写入 separated-runtime.env，或通过 FAI_DEPLOY_ENV_FILE 指向外部文件。这些可选文件每行一个 NAME=value，后读取的专用文件覆盖共享文件；请将含凭证文件保存在仓库和分发包之外，并在重新执行 up 后生效。
