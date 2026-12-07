# Windows 桌面更新发布

服务器使用 Python 3.8+、OpenSSL、systemd 和本机支持原子重命名的文件系统。服务器签名私钥和已安装 Windows 客户端内置的 RSA 公钥必须配对。安装程序超过 1 GiB 或小于 1 MiB 时客户端和发布器都会拒绝。

## 安装与首次发布

从受信任的仓库检出目录执行。官网原有下载目录及它的父目录须由 root 持有，组和其他用户仅有读、执行权限。安装脚本可重复执行，保留已有密钥和 GitHub 配置。

```sh
sudo sh deploy/desktop-updates/install.sh
sudo install -o root -g root -m 0600 /root/trusted/release.pem /etc/fai-desktop-updates/release.pem
```

已有相符私钥时跳过第二行。请为密钥留存独立安全备份。将通过验收的安装包及其可信构建记录放在 root 私有目录。准备 `release.json`，内容为 `{"version":"0.3.7","sha256":"构建产物的64位小写SHA256"}`，用构建产物的实际摘要替换示例文字。收件顺序为先放 EXE，最后提交清单。下列命令假设两个文件均在 `/root/trusted`。

```sh
sudo sh -eu -c '
  cd /var/lib/fai-desktop-updates/inbox
  exec 9>../publish.lock
  flock -x 9
  test ! -e release.json
  install -m 0600 /root/trusted/F-AI-Studio-Setup-x64.exe payload.next
  mv -T payload.next F-AI-Studio-Setup-x64.exe
  install -m 0600 /root/trusted/release.json release.next
  mv -T release.next release.json
'
sudo /usr/local/sbin/fai-desktop-release inbox
sudo cat /var/lib/fai-desktop-updates/public/latest.json
```

`fai-desktop-inbox.path` 监听提交的清单；配套定时器在开机及失败后重试。手动执行与自动监听共用文件锁，已处理的收件清单会移除。摘要或版本异常时旧下载继续可用，待办清单留下供检查。修正时先取得同一把锁。日志用 `journalctl -u fai-desktop-inbox.service` 查看。

## 官网 HTTP 路径

在已有官网 server 中加入以下 location，运行 `nginx -t` 后 reload。公网仅需提供下列两个更新地址。官网原来的 `/downloads/F-AI-Studio-Setup-x64.exe` 与同名 `.exe.sha256` 继续使用原有路由；这两个文件应允许跟随由 root 创建的链接并及时读到新目标。

```nginx
location = /desktop-updates/latest.json {
    alias /var/lib/fai-desktop-updates/public/latest.json;
    default_type application/json;
    open_file_cache off;
    add_header Cache-Control "no-store" always;
}
location ~ "^/desktop-updates/((?:0|[1-9][0-9]{0,3})\.(?:0|[1-9][0-9]{0,3})\.(?:0|[1-9][0-9]{0,3}))/F-AI-Studio-Setup-x64\.exe$" {
    alias /var/lib/fai-desktop-updates/public/$1/F-AI-Studio-Setup-x64.exe;
    default_type application/octet-stream;
    add_header Cache-Control "public, max-age=31536000, immutable";
}
location /desktop-updates/ { return 404; }
```

发布器将已校验的完整版本写到 `public/<version>/`，其中含安装包、校验文件和四字段签名清单。旧下载名和 `public/latest.json` 共同跟随原子切换的 `public/current`。初次切换前，既有官网文件会复制到只读基线并保持原字节；签名输入只来自受限收件箱和已固定的 GitHub 仓库。失败可能留下准备好的不可变版本，重新提交相同版本、相同字节即可完成切换。已发布版本只能复用同一摘要，降级和原版本替包都会被拒绝。保留旧安装包，让正在进行的下载可以完成。

## 接入现有 GitHub 发布工作流

默认配置固定仓库 `ximo888ok-netizen/f-ai`。现有 `.github/workflows/desktop-release.yml` 的成功发布生成 `vX.Y.Z测试` 标签、已发布的 prerelease、安装包和 `.exe.sha256`。另外支持 `vX.Y.Z` 的正式 stable Release。轮询所有分页，选语义版本最高者；同版本优先 stable。草稿、单独 Git 标签、分支推送、自定义预览标签不会触发客户端更新。

```sh
sudo systemctl start fai-desktop-github.service
sudo systemctl enable --now fai-desktop-github.timer
sudo systemctl list-timers fai-desktop-github.timer
```

私有仓库可编辑 root 专用的 `/etc/fai-desktop-updates/github.json`，增加可选的 `token` 字段并保持 0600。使用仅授权该仓库 Contents 只读的令牌。仅读 stable 可将 `channels` 改为 `["stable"]`。GitHub 拉取每约十分钟运行一次，下载使用 API 返回的确切资产 ID，校验公布长度、随包 SHA256 及 GitHub 提供的 digest，校验成功后走同一发布器。GitHub 不可达或未上传完毕时，原版本继续提供下载，下轮重新检查。日志用 `journalctl -u fai-desktop-github.service` 查看。

每个新版本先升级 `01-desktop-client/backend/package.json` 和锁文件的包版本，完成现有 Windows 验收，再让仓库工作流创建对应 Release。要修正已发布的安装包，请升一个新版本号。

签名原文为 ASCII `FAI-Desktop-Update/1\n{version}\n{bytes}\n{sha256}\n`，换行是单个 LF，算法为 RSA PKCS#1 v1.5 / SHA-256。运行 `cd deploy/desktop-updates && python3 -m unittest -v test_publish` 可使用临时密钥与临时目录离线验证发布器。
