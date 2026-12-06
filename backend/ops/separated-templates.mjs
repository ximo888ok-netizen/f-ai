export function userWebNginxConf() {
  return `server {
  listen 80;
  server_name _;
  root /usr/share/nginx/html;
  index index.html;
  location = /index.html { add_header Cache-Control "no-store"; }
  location = /studio/studio-config.js { add_header Cache-Control "no-store"; try_files $uri =404; }
  location /studio/ { try_files $uri =404; }
  location = /native-glass-design.css { try_files $uri =404; }
  # 同域反代示例（studio/studio-config.js 留空 URL 时启用）：
  # location ~ ^/v1/(auth|platform|merchant|admin|workspaces|invitations|workspace/database) { proxy_pass http://ADMIN_API_HOST:8082; proxy_set_header Host $host; }
  # location /v1/ { proxy_pass http://USER_API_HOST:8081; proxy_set_header Host $host; }
  location / { try_files $uri /index.html; }
}
`;
}

export function adminWebNginxConf() {
  return `server {
  listen 8080;
  server_name _;
  root /usr/share/nginx/html;
  index merchant.html;
  location = /studio/studio-config.js { add_header Cache-Control "no-store"; try_files $uri =404; }
  location = /merchant { try_files /merchant.html =404; }
  location = /platform { try_files /platform.html =404; }
  location /studio/ { try_files $uri =404; }
  # 同域反代示例（studio/studio-config.js 留空 URL 时启用）：
  # location ~ ^/v1/(auth|platform|merchant|admin|workspaces|invitations|workspace/database) { proxy_pass http://ADMIN_API_HOST:8082; proxy_set_header Host $host; }
  # location /v1/ { proxy_pass http://USER_API_HOST:8081; proxy_set_header Host $host; }
}
`;
}

export function userWebDockerfile() {
  return `FROM nginx:alpine
COPY nginx.conf /etc/nginx/conf.d/default.conf
COPY index.html /usr/share/nginx/html/index.html
COPY native-glass-design.css /usr/share/nginx/html/native-glass-design.css
COPY studio /usr/share/nginx/html/studio
EXPOSE 80
`;
}

export function adminWebDockerfile() {
  return `FROM nginx:alpine
COPY nginx.conf /etc/nginx/conf.d/default.conf
COPY index.html /usr/share/nginx/html/index.html
COPY merchant.html /usr/share/nginx/html/merchant.html
COPY platform.html /usr/share/nginx/html/platform.html
COPY studio /usr/share/nginx/html/studio
EXPOSE 8080
`;
}

export function userApiDockerfile() {
  return `FROM node:24-slim
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci --omit=dev --no-audit --no-fund
COPY src ./src
COPY sdk ./sdk
COPY migrations ./migrations
COPY integrations ./integrations
COPY media-runtime ./media-runtime
ENV HOST=0.0.0.0 PORT=8081 FAI_SERVICE_ROLE=user-api FAI_SERVE_STUDIO=none
EXPOSE 8081
CMD ["node", "src/server-user.js"]
`;
}

export function adminApiDockerfile() {
  return `FROM node:24-slim
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci --omit=dev --no-audit --no-fund
COPY src ./src
COPY sdk ./sdk
COPY migrations ./migrations
ENV HOST=0.0.0.0 PORT=8082 FAI_SERVICE_ROLE=admin-api FAI_SERVE_STUDIO=none
EXPOSE 8082
CMD ["node", "src/server-admin.js"]
`;
}

export function userApiEnvExample() {
  return `HOST=0.0.0.0
PORT=8081
DATABASE_URL=postgres://fai:password@127.0.0.1:5432/fai
FAI_SERVICE_ROLE=user-api
FAI_SERVE_STUDIO=none
WEB_ORIGINS=https://app.example.com,https://admin.example.com
WORKER_CONCURRENCY=2
FAI_SECRET_KEY=replace-with-64-hex-chars
`;
}

export function adminApiEnvExample() {
  return `HOST=0.0.0.0
PORT=8082
DATABASE_URL=postgres://fai:password@127.0.0.1:5432/fai
FAI_SERVICE_ROLE=admin-api
FAI_SERVE_STUDIO=none
WEB_ORIGINS=https://app.example.com,https://admin.example.com
FAI_PLATFORM_OPERATOR_IDS=
WORKER_CONCURRENCY=1
FAI_SECRET_KEY=replace-with-64-hex-chars
`;
}

export function apiStartScript(role) {
  const entry = role === 'admin-api' ? 'src/server-admin.js' : 'src/server-user.js';
  return `#!/usr/bin/env sh
set -eu
if [ -f .env ]; then
  set -a
  . ./.env
  set +a
fi
if [ ! -d node_modules ]; then
  echo "node_modules missing, run: npm ci --omit=dev" >&2
  exit 1
fi
exec node ${entry}
`;
}

export function desktopStartPs1() {
  return `param([string]$ConfigPath = (Join-Path $PSScriptRoot 'desktop-config.json'))
$ErrorActionPreference = 'Stop'
if (Test-Path -LiteralPath $ConfigPath) {
  $env:FAI_DESKTOP_CONFIG = (Resolve-Path -LiteralPath $ConfigPath).Path
}
Push-Location (Join-Path $PSScriptRoot 'backend')
try {
  if (!(Test-Path -LiteralPath 'node_modules')) { npm ci --omit=dev --no-audit --no-fund }
  node src/local-studio.js
} finally { Pop-Location }
`;
}

export function desktopReadme() {
  return `# 01-desktop-client（独立用户桌面端分发包）

本目录完全自包含桌面端所需前端（仅用户工作台，无任何管理后台页面）、本地采集后端及 Windows WebView2 客户端源码，可直接打包分发。

## 1. 连接远端服务器配置
复制 \`desktop-config.example.json\` 为 \`desktop-config.json\`：
- **mode = "local"**（推荐，保留桌面本地浏览器店铺采集与自动化）：填写 \`apiBaseUrl\`（用户后端地址）和 \`adminApiBaseUrl\`（后台总后端地址），保持 \`authMode: "bearer"\`。
- **mode = "remote"**（纯桌面套壳）：填写 \`webUrl\` 直接加载远端用户 Web 前端域名。

## 2. 本地调试启动 / 构建 Windows 安装包
- 本地启动调试：\`powershell -ExecutionPolicy Bypass -File .\\start-desktop-local.ps1\`
- 构建 Windows 安装包：在 Windows x64 环境下运行 \`desktop\\windows\\Build-Installer.ps1\`。
`;
}

export function userWebReadme() {
  return `# 02-user-web（独立用户 Web 静态前端）

纯静态资源，仅包含用户工作台（不含 \`merchant.html\` / \`platform.html\` 及管理后台脚本），可直接上传至任意 Nginx / CDN / 静态托管服务器。

## 1. 配置接口地址
编辑 \`studio/studio-config.js\`：
\`\`\`js
globalThis.__FAI_CONFIG__ = {
  apiBaseUrl: 'https://user-api.example.com',
  adminApiBaseUrl: 'https://admin-api.example.com',
  authMode: 'bearer', // 前后端分离域名时使用 bearer
};
\`\`\`
（若采用同域 Nginx 反代，可留空两个 URL 并启用 \`nginx.conf\` 中的 \`/v1/\` 代理段落。）

## 2. 部署
- **直接上传到 Nginx**：将本目录内容放到站点根目录，配置参考同目录 \`nginx.conf\`。
- **Docker 独立启动**：\`docker build -t fai-user-web . && docker run -d -p 80:80 fai-user-web\`
`;
}

export function userApiReadme() {
  return `# 03-user-api（独立用户业务后端）

仅挂载用户工作台、AI 客服、AI 运营与店铺管理接口（\`FAI_SERVICE_ROLE=user-api\`），物理屏蔽 \`/v1/platform/*\`、\`/v1/merchant/*\`、\`/v1/admin/*\` 与后台认证入口。

## 1. 配置环境变量
\`\`\`bash
cp .env.example .env
# 填写 DATABASE_URL、WEB_ORIGINS（允许的前端域名，逗号分隔）、FAI_SECRET_KEY
\`\`\`

## 2. 启动
- **Node 直接运行**：\`npm ci --omit=dev && sh ./start.sh\`
- **Docker 独立运行**：\`docker build -t fai-user-api . && docker run -d --env-file .env -p 8081:8081 fai-user-api\`
`;
}

export function adminWebReadme() {
  return `# 04-admin-web（独立后台静态前端：商家后台 + 平台总控）

仅包含商家后台（\`/merchant\`）与平台服务商总后台（\`/platform\`），不包含用户工作台 \`ai.html\`，可独立上传至内网/后台静态服务器。

## 1. 配置接口地址
编辑 \`studio/studio-config.js\`：
\`\`\`js
globalThis.__FAI_CONFIG__ = {
  apiBaseUrl: 'https://user-api.example.com',
  adminApiBaseUrl: 'https://admin-api.example.com',
  workbenchUrl: 'https://app.example.com/',
  authMode: 'bearer',
};
\`\`\`

## 2. 部署
- **Nginx 静态部署**：站点配置参考 \`nginx.conf\`（默认端口 \`8080\`，访问 \`/merchant\` 与 \`/platform\`）。
- **Docker 独立启动**：\`docker build -t fai-admin-web . && docker run -d -p 8080:8080 fai-admin-web\`
`;
}

export function adminApiReadme() {
  return `# 05-admin-api（独立后台用户总后端）

承载用户认证会话（\`/v1/auth/*\`）、工作区与成员（\`/v1/workspaces\`）、积分计费、商家治理（\`/v1/merchant/*\`、\`/v1/admin/*\`）与平台总控（\`/v1/platform/*\`）。

## 1. 配置与初始化数据库
\`\`\`bash
cp .env.example .env
# 填写 DATABASE_URL、WEB_ORIGINS、FAI_PLATFORM_OPERATOR_IDS、FAI_SECRET_KEY
npm ci --omit=dev
node src/admin.js migrate
\`\`\`

## 2. 启动
- **Node 直接运行**：\`sh ./start.sh\`
- **Docker 独立运行**：\`docker build -t fai-admin-api . && docker run -d --env-file .env -p 8082:8082 fai-admin-api\`
`;
}

export function separatedComposeYaml() {
  return `services:
  postgres:
    image: postgres:16-alpine
    environment:
      POSTGRES_DB: fai
      POSTGRES_USER: fai
      POSTGRES_PASSWORD: change-me-in-prod
    volumes:
      - pgdata:/var/lib/postgresql/data
    healthcheck:
      test: ["CMD-SHELL", "pg_isready -U fai"]
      interval: 5s
      retries: 10

  admin-api:
    build: ./05-admin-api
    environment:
      DATABASE_URL: postgres://fai:change-me-in-prod@postgres:5432/fai
      WEB_ORIGINS: http://localhost,http://localhost:8080
      FAI_PLATFORM_OPERATOR_IDS: ""
    depends_on:
      postgres:
        condition: service_healthy
    ports: ["8082:8082"]

  user-api:
    build: ./03-user-api
    environment:
      DATABASE_URL: postgres://fai:change-me-in-prod@postgres:5432/fai
      WEB_ORIGINS: http://localhost,http://localhost:8080
    depends_on:
      postgres:
        condition: service_healthy
    ports: ["8081:8081"]

  web-user:
    build: ./02-user-web
    depends_on: [user-api, admin-api]
    ports: ["80:80"]

  web-admin:
    build: ./04-admin-web
    depends_on: [admin-api, user-api]
    ports: ["8080:8080"]

volumes:
  pgdata:
`;
}

export function rootDeployGuide() {
  return `# 五端完全独立分发与分服部署目录说明

每个子目录均**零跨目录依赖**，可直接整目录压缩分发或分别上传到各自独立的服务器：

1. \`01-desktop-client/\` — 用户桌面端分发目录（含 Windows 客户端源码、本地运行后端、纯用户前端、\`desktop-config.example.json\`、\`README.md\`）。
2. \`02-user-web/\` — 用户 Web 纯静态前端（含 \`index.html\`、\`studio/studio-config.js\`、\`nginx.conf\`、\`Dockerfile\`、\`README.md\`）。
3. \`03-user-api/\` — 用户业务后端（含 \`src/server-user.js\`、\`.env.example\`、\`Dockerfile\`、\`start.sh\`、\`README.md\`）。
4. \`04-admin-web/\` — 后台纯静态前端（含 \`merchant.html\`、\`platform.html\`、\`studio/studio-config.js\`、\`nginx.conf\`、\`Dockerfile\`、\`README.md\`）。
5. \`05-admin-api/\` — 后台用户总后端（含 \`src/server-admin.js\`、\`.env.example\`、\`Dockerfile\`、\`start.sh\`、\`README.md\`）。

如需单机一键联调演示，可在当前根目录执行：
\`\`\`bash
docker compose -f docker-compose.separated.yml up -d --build
docker compose -f docker-compose.separated.yml exec admin-api node src/admin.js migrate
\`\`\`
`;
}
