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

## 移动设备连接

桌面与用户网页须连接同一套用户和身份 API。在工作台「设置 → 设备连接」开启远程连接后，在手机浏览器打开用户网站的 `/studio/mobile-companion.html`，使用相同账号、密码和图形验证码登录。远程部署使用 HTTPS。手机可切换已授权的工作区，查看任务、分组、已同步会话及生成产物。关闭开关会撤销这个账号的全部移动会话，重新开启后须再次登录。纯本机部署会在设置中显示其访问范围。
