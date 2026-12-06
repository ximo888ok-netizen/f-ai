# 05-admin-api（独立后台用户总后端）

承载用户认证会话（`/v1/auth/*`）、工作区与成员（`/v1/workspaces`）、积分计费、商家治理（`/v1/merchant/*`、`/v1/admin/*`）与平台总控（`/v1/platform/*`）。

## 1. 配置与初始化数据库
```bash
cp .env.example .env
# 填写 DATABASE_URL、WEB_ORIGINS、FAI_PLATFORM_OPERATOR_IDS 和 FAI_MERCHANT_MODEL_KEY
npm ci --omit=dev
node src/admin.js migrate
```

## 2. 启动
- **Node 直接运行**：`sh ./start.sh`
- **Docker 独立运行**：构建后先运行一次迁移，再启动两个 API。
```bash
docker build -t fai-admin-api .
docker run --rm --env-file .env fai-admin-api node src/admin.js migrate
docker run -d --env-file .env -p 8082:8082 fai-admin-api
```
