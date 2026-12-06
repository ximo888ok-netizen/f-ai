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
- **同机分服**：从仓库根目录启动 Compose。设置 `FAI_WORKBENCH_ORIGIN` 指向用户工作台来源，地址不要带结尾斜杠。
- **Nginx 静态部署**：将 nginx.conf 模板中的 USER_API_UPSTREAM、ADMIN_API_UPSTREAM 占位符（含美元符号和花括号）替换为上游 URL，FAI_HTTPS_ONLY_PROXY 占位符替换为 0，FAI_WORKBENCH_ORIGIN 占位符替换为用户站点来源，再用 nginx -t 验证并加载。默认端口为 8080，入口为 /merchant 与 /platform。
- **Docker 独立启动**：`docker build -t fai-admin-web . && docker run -d -p 8080:8080 -e USER_API_UPSTREAM=https://user-api.example.com -e ADMIN_API_UPSTREAM=https://admin-api.example.com -e FAI_WORKBENCH_ORIGIN=https://app.example.com fai-admin-web`
