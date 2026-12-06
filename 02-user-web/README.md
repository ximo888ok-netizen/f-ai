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
（若采用同域 Nginx 反代，可留空两个 URL 并启用 `nginx.conf` 中的 `/v1/` 代理段落。）

## 2. 部署
- **直接上传到 Nginx**：将本目录内容放到站点根目录，配置参考同目录 `nginx.conf`。
- **Docker 独立启动**：`docker build -t fai-user-web . && docker run -d -p 80:80 fai-user-web`
