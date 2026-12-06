# 04-admin-web（独立后台静态前端：商家后台 + 平台总控）

仅包含商家后台（`/merchant`）与平台服务商总后台（`/platform`），不包含用户工作台 `ai.html`，可独立上传至内网/后台静态服务器。

## 1. 配置接口地址
编辑 `studio/studio-config.js`：
```js
globalThis.__FAI_CONFIG__ = {
  apiBaseUrl: 'https://user-api.example.com',
  adminApiBaseUrl: 'https://admin-api.example.com',
  workbenchUrl: 'https://app.example.com/',
  authMode: 'bearer',
};
```

## 2. 部署
- **Nginx 静态部署**：站点配置参考 `nginx.conf`（默认端口 `8080`，访问 `/merchant` 与 `/platform`）。
- **Docker 独立启动**：`docker build -t fai-admin-web . && docker run -d -p 8080:8080 fai-admin-web`
