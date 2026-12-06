import { adminApiPattern } from '../../前端设计审查/studio-api-routes.js';

const publicScheme = `map "\${FAI_HTTPS_ONLY_PROXY}" $fai_public_scheme {
  default $scheme;
  "1" https;
}
`;

function apiProxy(healthUpstream) {
  return `  client_max_body_size 15m;
  proxy_set_header Host $http_host;
  proxy_set_header X-Forwarded-Host $http_host;
  proxy_set_header X-Forwarded-Proto $fai_public_scheme;
  proxy_set_header X-Forwarded-For $remote_addr;
  proxy_ssl_server_name on;
  proxy_http_version 1.1;
  proxy_set_header Connection "";
  proxy_read_timeout 300s;
  proxy_buffering off;
  location ~ ${adminApiPattern} {
    proxy_pass \${ADMIN_API_UPSTREAM};
  }
  location /v1/ { proxy_pass \${USER_API_UPSTREAM}; }
  location ~ ^/(health|ready|version)$ { proxy_pass \${${healthUpstream}}; }`;
}

export function userWebNginxConf() {
  return publicScheme + `server {
  listen 80;
  server_name _;
  root /usr/share/nginx/html;
  index index.html;
  location = /index.html { add_header Cache-Control "no-store"; }
  location = /studio/studio-config.js { add_header Cache-Control "no-store"; try_files $uri =404; }
  location /studio/ { try_files $uri =404; }
  location = /native-glass-design.css { try_files $uri =404; }
${apiProxy('USER_API_UPSTREAM')}
  location / { try_files $uri /index.html; }
}
`;
}

export function adminWebNginxConf() {
  return publicScheme + `server {
  listen 8080;
  server_name _;
  root /usr/share/nginx/html;
  index merchant.html;
  location = /studio/studio-config.js { add_header Cache-Control "no-store"; try_files $uri =404; }
  location = /merchant { try_files /merchant.html =404; }
  location = /platform { try_files /platform.html =404; }
  location /studio/ { try_files $uri =404; }
${apiProxy('ADMIN_API_UPSTREAM')}
}
`;
}

export function userWebDockerfile() {
  return `FROM nginx:alpine
ENV USER_API_UPSTREAM=http://user-api:8081 ADMIN_API_UPSTREAM=http://admin-api:8082 FAI_HTTPS_ONLY_PROXY=0
COPY nginx.conf /etc/nginx/templates/default.conf.template
COPY index.html /usr/share/nginx/html/index.html
COPY native-glass-design.css /usr/share/nginx/html/native-glass-design.css
COPY studio /usr/share/nginx/html/studio
EXPOSE 80
`;
}

export function adminWebDockerfile() {
  return `FROM nginx:alpine
ENV USER_API_UPSTREAM=http://user-api:8081 ADMIN_API_UPSTREAM=http://admin-api:8082 FAI_HTTPS_ONLY_PROXY=0
COPY nginx.conf /etc/nginx/templates/default.conf.template
COPY index.html /usr/share/nginx/html/index.html
COPY merchant.html /usr/share/nginx/html/merchant.html
COPY platform.html /usr/share/nginx/html/platform.html
COPY studio /usr/share/nginx/html/studio
EXPOSE 8080
`;
}

export function userApiDockerfile() {
  return `FROM node:24-slim
RUN apt-get update && apt-get install -y --no-install-recommends ffmpeg fonts-noto-cjk && rm -rf /var/lib/apt/lists/*
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci --omit=dev --no-audit --no-fund
COPY src ./src
COPY sdk ./sdk
COPY migrations ./migrations
COPY integrations ./integrations
COPY media-runtime ./media-runtime
ENV HOST=0.0.0.0 PORT=8081 FAI_SERVICE_ROLE=user-api FAI_SERVE_STUDIO=none
ENV VIDEO_FFMPEG_PATH=/usr/bin/ffmpeg VIDEO_FFPROBE_PATH=/usr/bin/ffprobe VIDEO_EXPORT_ENCODER=libx264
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
# 设置一次并持久保存，用于店铺凭证加密。可用 openssl rand -hex 32 生成。
FAI_MODEL_SECRET_KEY=
FAI_MERCHANT_MODEL_KEY=
# 服务端模型也可通过 MODEL_PROVIDERS_FILE 指向只读配置文件。
# MODEL_PROVIDERS_JSON=[]
VIDEO_FFMPEG_PATH=/usr/bin/ffmpeg
VIDEO_FFPROBE_PATH=/usr/bin/ffprobe
VIDEO_EXPORT_ENCODER=libx264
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
FAI_MERCHANT_MODEL_KEY=
`;
}

export function composeModelDefaults() {
  return 'MODEL_PROVIDERS_JSON=${MODEL_PROVIDERS_JSON:-}\n';
}

export function composeAuthDefaults() {
  const keys = ['AUTH_SMS_SECRET_ID', 'AUTH_SMS_SECRET_KEY', 'AUTH_SMS_APP_ID', 'AUTH_SMS_SIGN_NAME',
    'AUTH_SMS_TEMPLATE_ID', 'AUTH_SMS_REGION', 'AUTH_EMAIL_RESEND_API_KEY', 'AUTH_EMAIL_FROM'];
  return keys.map(key => key + '=${' + key + ':-}').join('\n') + '\n';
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
  $config = Get-Content -LiteralPath $ConfigPath -Raw -Encoding UTF8 | ConvertFrom-Json
  if ($config.mode -eq 'remote') { throw 'Remote mode uses the WebView2 client. Use mode=local with this script.' }
  if ($config.apiBaseUrl) { $env:FAI_USER_API_URL = $config.apiBaseUrl }
  if ($config.adminApiBaseUrl) { $env:FAI_ADMIN_API_URL = $config.adminApiBaseUrl }
  if ($config.authMode) { $env:FAI_AUTH_MODE = $config.authMode }
}
if (!$env:FAI_DESKTOP_STATE_DIR) {
  $env:FAI_DESKTOP_STATE_DIR = Join-Path ([Environment]::GetFolderPath('LocalApplicationData')) 'F-AI Studio/source-data'
}
if (!$env:FAI_LOCAL_STUDIO_PORT) { $env:FAI_LOCAL_STUDIO_PORT = '18261' }
if (!$env:FAI_DESKTOP_TRIAL) { $env:FAI_DESKTOP_TRIAL = '1' }
$env:FAI_SERVE_STUDIO = 'user'
if (!$env:VIDEO_FFMPEG_PATH -and !$env:VIDEO_FFPROBE_PATH) {
  $ffmpeg = Get-Command ffmpeg -CommandType Application -ErrorAction SilentlyContinue | Select-Object -First 1
  $ffprobe = Get-Command ffprobe -CommandType Application -ErrorAction SilentlyContinue | Select-Object -First 1
  if ($ffmpeg -and $ffprobe) {
    $env:VIDEO_FFMPEG_PATH = $ffmpeg.Source
    $env:VIDEO_FFPROBE_PATH = $ffprobe.Source
  }
}
Push-Location (Join-Path $PSScriptRoot 'backend')
try {
  if (!(Test-Path -LiteralPath 'node_modules/@electric-sql/pglite/package.json')) {
    npm.cmd ci --include=dev --no-audit --no-fund
    if ($LASTEXITCODE) { throw 'Desktop dependency installation failed' }
  }
  node src/local-studio.js
  if ($LASTEXITCODE) { throw 'Local studio exited with an error' }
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
- 独立目录首次启动需要 Windows x64、Node.js 24 和 npm。在本目录运行 \`powershell -ExecutionPolicy Bypass -File .\\start-desktop-local.ps1\`，打开终端 \`Studio desktop ready at ...\` 打印的完整地址。默认本机体验入口为 \`http://127.0.0.1:18261/?desktopTrial=1\`，使用预填的“本机测试账号”和密码 1。连接远端 API 后，终端会打印普通登录地址，请使用远端账号。
- 默认配置把本地体验数据保存在 \`%LOCALAPPDATA%/F-AI Studio/source-data\`。如需分镜视频导出，将 FFmpeg、ffprobe 加入 PATH。默认使用 libx264；使用支持 libopenh264 的构建时设置 \`VIDEO_EXPORT_ENCODER=libopenh264\`。
- 构建原生安装包需要可验证来源的 Git 检出。请保留仓库的 \`.git\`，从该检出运行 \`01-desktop-client/desktop/windows/Build-Installer.ps1\`，构建参数见 \`desktop/windows/README.md\`。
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
同域部署保留默认空 URL。容器已启用反代，在启动时传入两个 API 的上游地址即可。HTTP 本机联调用 bearer，HTTPS 默认使用 cookie。

## 2. 部署
- **直接部署**：把 index.html、native-glass-design.css 和 studio 放在站点根目录。将 nginx.conf 模板中的 USER_API_UPSTREAM、ADMIN_API_UPSTREAM 占位符（含美元符号和花括号）替换为上游 URL，FAI_HTTPS_ONLY_PROXY 占位符替换为 0，再用 nginx -t 验证并加载站点配置。
- **Docker 独立启动**：\`docker build -t fai-user-web . && docker run -d -p 80:80 -e USER_API_UPSTREAM=https://user-api.example.com -e ADMIN_API_UPSTREAM=https://admin-api.example.com fai-user-web\`
`;
}

export function userApiReadme() {
  return `# 03-user-api（独立用户业务后端）

承载用户工作台、素材、商品分镜与视频导出等业务接口（\`FAI_SERVICE_ROLE=user-api\`）。

## 1. 配置环境变量
\`\`\`bash
cp .env.example .env
# 填写 DATABASE_URL、WEB_ORIGINS、FAI_MODEL_SECRET_KEY 和 FAI_MERCHANT_MODEL_KEY
\`\`\`

## 2. 启动
- 先在管理后端对共享 PostgreSQL 执行迁移。两个 API 的 FAI_MERCHANT_MODEL_KEY 须一致，使用 openssl rand -base64 32 生成并持久保存。
- **Node 直接运行**：安装 Node.js 24、FFmpeg（含 ffprobe、libx264）和中文字体，在 .env 中填写相应的绝对路径，再执行 \`npm ci --omit=dev && sh ./start.sh\`。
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
- **Nginx 静态部署**：将 nginx.conf 模板中的 USER_API_UPSTREAM、ADMIN_API_UPSTREAM 占位符（含美元符号和花括号）替换为上游 URL，FAI_HTTPS_ONLY_PROXY 占位符替换为 0，再用 nginx -t 验证并加载。默认端口为 8080，入口为 /merchant 与 /platform。
- **Docker 独立启动**：\`docker build -t fai-admin-web . && docker run -d -p 8080:8080 -e USER_API_UPSTREAM=https://user-api.example.com -e ADMIN_API_UPSTREAM=https://admin-api.example.com fai-admin-web\`
`;
}

export function adminApiReadme() {
  return `# 05-admin-api（独立后台用户总后端）

承载用户认证会话（\`/v1/auth/*\`）、工作区与成员（\`/v1/workspaces\`）、积分计费、商家治理（\`/v1/merchant/*\`、\`/v1/admin/*\`）与平台总控（\`/v1/platform/*\`）。

## 1. 配置与初始化数据库
\`\`\`bash
cp .env.example .env
# 填写 DATABASE_URL、WEB_ORIGINS、FAI_PLATFORM_OPERATOR_IDS 和 FAI_MERCHANT_MODEL_KEY
npm ci --omit=dev
node src/admin.js migrate
\`\`\`

## 2. 启动
- **Node 直接运行**：\`sh ./start.sh\`
- **Docker 独立运行**：构建后先运行一次迁移，再启动两个 API。
\`\`\`bash
docker build -t fai-admin-api .
docker run --rm --env-file .env fai-admin-api node src/admin.js migrate
docker run -d --env-file .env -p 8082:8082 fai-admin-api
\`\`\`
`;
}

export function separatedComposeYaml() {
  return `x-api-environment: &api-environment
  DATABASE_URL: postgres://fai:\${POSTGRES_PASSWORD:-change-me-in-prod}@postgres:5432/fai
  WEB_ORIGINS: \${WEB_ORIGINS:-http://localhost,http://localhost:8080,http://127.0.0.1,http://127.0.0.1:8080}
  FAI_MERCHANT_MODEL_KEY: \${FAI_MERCHANT_MODEL_KEY:-}

services:
  postgres:
    image: postgres:16-alpine
    environment:
      POSTGRES_DB: fai
      POSTGRES_USER: fai
      POSTGRES_PASSWORD: \${POSTGRES_PASSWORD:-change-me-in-prod}
    volumes:
      - pgdata:/var/lib/postgresql/data
    healthcheck:
      test: ["CMD-SHELL", "pg_isready -U fai"]
      interval: 5s
      retries: 10

  migrate:
    build: ./05-admin-api
    command: ["node", "src/admin.js", "migrate"]
    environment: *api-environment
    depends_on:
      postgres:
        condition: service_healthy

  admin-api:
    build: ./05-admin-api
    env_file:
      - ./03-user-api/compose-model.env
      - ./05-admin-api/compose-auth.env
      - path: \${FAI_MODELS_ENV_FILE:-./separated-models.env}
        required: false
      - path: \${FAI_ADMIN_ENV_FILE:-./admin-api.env}
        required: false
    environment:
      <<: *api-environment
      FAI_PLATFORM_OPERATOR_IDS: \${FAI_PLATFORM_OPERATOR_IDS:-}
    depends_on:
      migrate:
        condition: service_completed_successfully
    healthcheck:
      test: ["CMD", "node", "-e", "fetch('http://127.0.0.1:8082/ready').then(r=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))"]
      interval: 3s
      retries: 25
    ports: ["127.0.0.1:8082:8082"]

  user-api:
    build: ./03-user-api
    env_file:
      - ./03-user-api/compose-model.env
      - path: \${FAI_MODELS_ENV_FILE:-./separated-models.env}
        required: false
      - path: \${FAI_USER_ENV_FILE:-./user-api.env}
        required: false
    environment:
      <<: *api-environment
      FAI_MODEL_SECRET_KEY: \${FAI_MODEL_SECRET_KEY:-}
    depends_on:
      migrate:
        condition: service_completed_successfully
    healthcheck:
      test: ["CMD", "node", "-e", "fetch('http://127.0.0.1:8081/ready').then(r=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))"]
      interval: 3s
      retries: 25
    ports: ["127.0.0.1:8081:8081"]

  web-user:
    build: ./02-user-web
    environment:
      FAI_HTTPS_ONLY_PROXY: \${FAI_HTTPS_ONLY_PROXY:-0}
    depends_on: &apis-ready
      user-api: {condition: service_healthy}
      admin-api: {condition: service_healthy}
    healthcheck:
      test: ["CMD", "wget", "-q", "-O", "/dev/null", "http://127.0.0.1/ready"]
      interval: 3s
      retries: 10
    ports: ["127.0.0.1:80:80"]

  web-admin:
    build: ./04-admin-web
    environment:
      FAI_HTTPS_ONLY_PROXY: \${FAI_HTTPS_ONLY_PROXY:-0}
    depends_on: *apis-ready
    healthcheck:
      test: ["CMD", "wget", "-q", "-O", "/dev/null", "http://127.0.0.1:8080/ready"]
      interval: 3s
      retries: 10
    ports: ["127.0.0.1:8080:8080"]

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

单机联调使用 Docker Compose 2.24 或更新版本，在当前根目录执行：
\`\`\`bash
docker compose -f docker-compose.separated.yml up -d --build --wait
curl -fsS http://localhost/ready
curl -fsS http://localhost:8080/ready
\`\`\`

PostgreSQL 就绪后，migrate 容器执行全部迁移并退出。两个 API 就绪后，Nginx 开放用户工作台（http://localhost/）及管理界面（http://localhost:8080/merchant、http://localhost:8080/platform）。单机端口默认绑定回环地址。更新版本时重新执行同一条 up 命令，已应用的迁移会跳过。

独立部署时，先准备共享 PostgreSQL，再按 05-admin-api/README.md 执行迁移，最后启动两个 API 和两个 Web。独立 Docker Web 容器通过 USER_API_UPSTREAM、ADMIN_API_UPSTREAM 连接服务器内网中可达的上游地址。静态托管也可在 studio/studio-config.js 填写两个 API 的 HTTPS 地址并使用 bearer。

长期部署在首次启动前设置 POSTGRES_PASSWORD（建议使用随机十六进制字符串）、FAI_MODEL_SECRET_KEY（openssl rand -hex 32）和 FAI_MERCHANT_MODEL_KEY（openssl rand -base64 32），保持密钥稳定。

公网使用 HTTPS。如果 TLS 在额外的入口代理终止，让它保留原始 Host（含端口），只将经过 HTTPS 的请求转发给两个 Web 容器，并限制内层监听端口只接受该入口。在 Compose 根 .env 设置 FAI_HTTPS_ONLY_PROXY=1。这样内层 Nginx 总是发送固定的 HTTPS 协议并覆盖客户端提供的转发头。在两个 API 的专用环境文件设置 TRUSTED_PROXY_CIDRS，只填写直连内层 Nginx 的受信地址或专用子网。默认值 0 使用内层实际协议，适用于本机 HTTP 联调和直接终止 TLS 的 Nginx。

用户 API 镜像包含 FFmpeg、ffprobe、libx264 及中文字幕字体。两个 API 使用相同的服务端模型目录，使用户端能选模型、管理端能看到已占用的别名。可在 Compose 根 .env 设置 MODEL_PROVIDERS_JSON。需要自定义 keyEnv 时，把该名称对应的密钥写入共享的 separated-models.env，或设置 FAI_MODELS_ENV_FILE 指向运维密钥目录中的环境文件。共享文件也可同时设置 MODEL_PROVIDERS_JSON 和它引用的密钥。采用 MODEL_PROVIDERS_FILE 时，将同一配置只读挂载到两个 API 的同一路径，并在共享环境文件设置该路径，省略 MODEL_PROVIDERS_JSON。格式示例见 03-user-api/model-providers.example.json。两个 API 配置相同的 FAI_MERCHANT_MODEL_KEY 后，商家也可新增工作区模型。

注册验证按 05-admin-api/AUTH.md 设置 AUTH_SMS_* 和 AUTH_EMAIL_*。在 Compose 根 .env 或启动 compose 的 shell 中设置后，Compose 会传给管理 API。也可把它们写入 admin-api.env（FAI_ADMIN_ENV_FILE 可指向外部文件）。仅用户 API 需要的额外变量可写入 user-api.env（FAI_USER_ENV_FILE 可指定路径）。这些可选文件每行一个 NAME=value，后读取的专用文件覆盖共享文件；请将含凭证文件保存在仓库和分发包之外，并在重新执行 up 后生效。
`;
}
