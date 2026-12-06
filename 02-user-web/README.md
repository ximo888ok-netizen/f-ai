# 02-user-web（独立用户 Web 静态前端）

纯静态资源，仅包含用户工作台（不含 `merchant.html` / `platform.html` 及管理后台脚本），可直接上传至任意 Nginx / CDN / 静态托管服务器。

## 1. 配置接口地址
编辑 `studio/studio-config.js`：
```js
globalThis.__FAI_CONFIG__ = {
  apiBaseUrl: 'https://user-api.example.com',
  adminApiBaseUrl: 'https://admin-api.example.com',
  authMode: 'bearer', // 前后端分离域名时使用 bearer
};
```
同域部署保留默认空 URL。容器已启用反代，在启动时传入两个 API 的上游地址即可。HTTP 本机联调用 bearer，HTTPS 默认使用 cookie。

## 2. 部署
- **直接部署**：把 index.html、native-glass-design.css 和 studio 放在站点根目录。将 nginx.conf 模板中的 USER_API_UPSTREAM、ADMIN_API_UPSTREAM 占位符（含美元符号和花括号）替换为上游 URL，FAI_HTTPS_ONLY_PROXY 占位符替换为 0，再用 nginx -t 验证并加载站点配置。
- **Docker 独立启动**：`docker build -t fai-user-web . && docker run -d -p 80:80 -e USER_API_UPSTREAM=https://user-api.example.com -e ADMIN_API_UPSTREAM=https://admin-api.example.com fai-user-web`
