# 五端完全独立分发与分服部署目录说明

每个子目录均**零跨目录依赖**，可直接整目录压缩分发或分别上传到各自独立的服务器：

1. `01-desktop-client/` — 用户桌面端分发目录（含 Windows 客户端源码、本地运行后端、纯用户前端、`desktop-config.example.json`、`README.md`）。
2. `02-user-web/` — 用户 Web 纯静态前端（含 `index.html`、`studio/studio-config.js`、`nginx.conf`、`Dockerfile`、`README.md`）。
3. `03-user-api/` — 用户业务后端（含 `src/server-user.js`、`.env.example`、`Dockerfile`、`start.sh`、`README.md`）。
4. `04-admin-web/` — 后台纯静态前端（含 `merchant.html`、`platform.html`、`studio/studio-config.js`、`nginx.conf`、`Dockerfile`、`README.md`）。
5. `05-admin-api/` — 后台用户总后端（含 `src/server-admin.js`、`.env.example`、`Dockerfile`、`start.sh`、`README.md`）。

如需单机一键联调演示，可在当前根目录执行：
```bash
docker compose -f docker-compose.separated.yml up -d --build
docker compose -f docker-compose.separated.yml exec admin-api node src/admin.js migrate
```
