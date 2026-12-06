# 03-user-api（独立用户业务后端）

承载用户工作台、素材、商品分镜与视频导出等业务接口（`FAI_SERVICE_ROLE=user-api`）。

## 1. 配置环境变量
```bash
cp .env.example .env
# 填写 DATABASE_URL、WEB_ORIGINS、FAI_MODEL_SECRET_KEY 和 FAI_MERCHANT_MODEL_KEY
```

## 2. 启动
- 先在管理后端对共享 PostgreSQL 执行迁移。两个 API 的 FAI_MERCHANT_MODEL_KEY 须一致，使用 openssl rand -base64 32 生成并持久保存。
- **Node 直接运行**：安装 Node.js 24、FFmpeg（含 ffprobe、libx264）和中文字体，在 .env 中填写相应的绝对路径，再执行 `npm ci --omit=dev && sh ./start.sh`。
- **Docker 独立运行**：`docker build -t fai-user-api . && docker run -d --env-file .env -p 8081:8081 fai-user-api`
