# 03-user-api（独立用户业务后端）

仅挂载用户工作台、AI 客服、AI 运营与店铺管理接口（`FAI_SERVICE_ROLE=user-api`），物理屏蔽 `/v1/platform/*`、`/v1/merchant/*`、`/v1/admin/*` 与后台认证入口。

## 1. 配置环境变量
```bash
cp .env.example .env
# 填写 DATABASE_URL、WEB_ORIGINS（允许的前端域名，逗号分隔）、FAI_SECRET_KEY
```

## 2. 启动
- **Node 直接运行**：`npm ci --omit=dev && sh ./start.sh`
- **Docker 独立运行**：`docker build -t fai-user-api . && docker run -d --env-file .env -p 8081:8081 fai-user-api`
