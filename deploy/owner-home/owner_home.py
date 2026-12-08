"""Private Windows launcher for the owner's ordinary cloud and portal sign-in."""

import argparse
import asyncio
import contextlib
import ctypes
import hashlib
import http.client
import json
import os
import secrets
import sys
import threading
import time
import xml.etree.ElementTree as ET
from ctypes import wintypes
from email.utils import parsedate_to_datetime
from http.cookies import SimpleCookie
from pathlib import Path
from urllib.parse import urlsplit

import psutil
from playwright.async_api import Error as BrowserError, async_playwright


ORIGIN = "http://127.0.0.1:19881"
ALIAS = "10086"
CLOUD_LOGIN = "/v1/auth/login"
PORTAL_LOGIN = "/api/admin/login"
OVERVIEW = "/api/admin/overview"
FORM_HEADER = "x-owner-home-submit"
PIN_SHA256 = "94c0cff4008fc88fe9eab87d714baadd03258b98d7dd4c9b206224c8916c34c8"


def verify_ssh_peer(sock):
    """Inspect the accepted half of this very connection, before sending HTTP."""
    state = Path(os.environ["LOCALAPPDATA"]) / "F-AI Studio"
    pin = state / "internal-ssh-known-hosts"
    expected_exe = Path(os.environ["SystemRoot"]) / "System32/OpenSSH/ssh.exe"
    expected_remote = ("127.0.0.1", 19881)
    if sock.getpeername() != expected_remote or sock.getsockname()[0] != "127.0.0.1":
        raise RuntimeError("内测连接地址与固定地址不匹配。")
    if hashlib.sha256(pin.read_bytes()).hexdigest() != PIN_SHA256:
        raise RuntimeError("SSH 服务器指纹文件未通过校验。")
    sockets = psutil.net_connections(kind="tcp")
    listeners = [s for s in sockets if s.status == "LISTEN" and s.laddr.port == 19881]
    peers = [s for s in sockets if s.status == "ESTABLISHED"
             and s.laddr == expected_remote and s.raddr == sock.getsockname()]
    if (len(listeners) != 1 or listeners[0].laddr != expected_remote or len(peers) != 1
            or not peers[0].pid or listeners[0].pid != peers[0].pid):
        raise RuntimeError("内测端口或这条连接未由同一 SSH 进程独占。")
    proc = psutil.Process(peers[0].pid)
    if (Path(proc.exe()) != expected_exe or proc.username() != psutil.Process().username()
            or Path(proc.cwd()) != state):
        raise RuntimeError("SSH 程序、Windows 用户或指纹文件目录不匹配。")
    if not any(s.pid == proc.pid and s.status == "ESTABLISHED"
               and s.raddr == ("8.163.120.167", 22) for s in sockets):
        raise RuntimeError("SSH 连接的远端主机或端口不匹配。")
    args = proc.cmdline()[1:]
    required = {"ExitOnForwardFailure": "yes", "StrictHostKeyChecking": "yes",
                "UserKnownHostsFile": pin.name}
    allowed_timers = {"ConnectTimeout", "ServerAliveInterval", "ServerAliveCountMax"}
    if (args[:3] != ["-N", "-L", "127.0.0.1:19881:127.0.0.1:19881"]
            or args[-1:] != ["root@8.163.120.167"]):
        raise RuntimeError("SSH 转发目标与固定目标不匹配。")
    options = args[3:-1]
    seen = {}
    for i in range(0, len(options), 2):
        if i + 1 >= len(options) or options[i] != "-o":
            raise RuntimeError("SSH 命令行含有未识别的参数。")
        key, _, value = options[i + 1].partition("=")
        if key in seen or (key not in required and
                           (key not in allowed_timers or not value.isdecimal())):
            raise RuntimeError("SSH 命令行含有未识别的选项。")
        seen[key] = value
    if any(seen.get(key) != value for key, value in required.items()):
        raise RuntimeError("SSH 身份校验参数与固定配置不匹配。")
    # These are the stock Windows OpenSSH global trust sources. The existing
    # forward uses the stock config plus an explicitly pinned user host file.
    global_dir = Path(os.environ["ProgramData"]) / "ssh"
    if any((global_dir / n).exists() for n in ("ssh_known_hosts", "ssh_known_hosts2")):
        raise RuntimeError("SSH 全局主机指纹库已变更。")
    safe = {"host", "hostname", "port", "user", "identityfile", "preferredauthentications",
            "serveraliveinterval", "stricthostkeychecking"}
    for config in (Path.home() / ".ssh/config", global_dir / "ssh_config"):
        if config.is_file():
            lines = config.read_text(encoding="utf-8-sig").splitlines()
            keys = [line.strip().split()[0].split("=")[0].lower() for line in lines
                    if line.strip() and not line.lstrip().startswith("#")]
            if not set(keys) <= safe or config.stat().st_mtime > proc.create_time() + 1:
                raise RuntimeError("SSH 配置的信任来源无法核实。")
    if pin.stat().st_mtime > proc.create_time() + 1:
        raise RuntimeError("SSH 指纹文件在隧道连接后已被修改。")


def read_owner_credential(path):
    """Decrypt a Windows PowerShell PSCredential in this user's DPAPI context."""
    obj = ET.parse(path).getroot().find("{*}Obj")
    if obj is None or obj.findtext("{*}TN/{*}T") != "System.Management.Automation.PSCredential":
        raise ValueError("凭据文件格式不匹配。")
    name = obj.findtext("{*}Props/{*}S[@N='UserName']")
    encoded = obj.findtext("{*}Props/{*}SS[@N='Password']")
    if name != ALIAS or not encoded:
        raise ValueError("未找到本机所有者的加密凭据。")

    class Blob(ctypes.Structure):
        _fields_ = [("cbData", wintypes.DWORD), ("pbData", ctypes.c_void_p)]

    data = bytes.fromhex(encoded)
    wrapped = ctypes.create_string_buffer(data)
    encrypted = Blob(len(data), ctypes.addressof(wrapped))
    plain = Blob()
    unprotect = ctypes.windll.crypt32.CryptUnprotectData
    unprotect.argtypes = [ctypes.POINTER(Blob), ctypes.c_void_p, ctypes.c_void_p,
                          ctypes.c_void_p, ctypes.c_void_p, wintypes.DWORD, ctypes.POINTER(Blob)]
    unprotect.restype = wintypes.BOOL
    if not unprotect(ctypes.byref(encrypted), None, None, None, None, 1, ctypes.byref(plain)):
        raise ValueError("当前 Windows 用户无法解密凭据。")
    try:
        password = ctypes.wstring_at(plain.pbData, plain.cbData // 2)
        if len(password) < 40:
            raise ValueError("本地私有口令不符合已保存凭据格式。")
        return name, password
    finally:
        ctypes.memset(plain.pbData, 0, plain.cbData)
        ctypes.windll.kernel32.LocalFree(ctypes.c_void_p(plain.pbData))


class Transport:
    """One newly verified SSH socket per HTTP request, with no redirect or replay."""

    def __init__(self, verify_peer=verify_ssh_peer, diagnostic=None):
        self.verify_peer = verify_peer
        self.diagnostic = diagnostic
        self.closed = False
        self.lock = threading.Lock()

    def report_failure(self, stage, exc):
        kind = type(exc).__name__
        if self.diagnostic is None:
            print(f"owner-home stage={stage} error={kind}", file=sys.stderr, flush=True)
        else:
            self.diagnostic(stage, kind)

    def _request(self, method, target, headers, body, make_body):
        with self.lock:
            if self.closed:
                raise RuntimeError("内测连接已关闭。")
            origin = urlsplit(ORIGIN)
            conn = http.client.HTTPConnection(origin.hostname, origin.port, timeout=30)
            conn.auto_open = False
            operation = {CLOUD_LOGIN: "cloud-sign-in", PORTAL_LOGIN: "portal-sign-in",
                         "/v1/auth/me": "account-check", "/ready": "readiness",
                         "/v1/auth/logout": "cloud-sign-out", "/api/admin/logout": "portal-sign-out"
                         }.get(target, "site-request")
            stage = "connect"
            try:
                conn.connect()
                stage = "verify-peer"
                self.verify_peer(conn.sock)
                outgoing = dict(headers)
                for key in ("host", "connection", "transfer-encoding", "content-length",
                            "proxy-connection", "accept-encoding", FORM_HEADER):
                    outgoing.pop(key, None)
                outgoing["accept-encoding"] = "identity"
                outgoing["connection"] = "close"
                if make_body is not None:
                    stage = "open-credential"
                    body = make_body()
                stage = "send"
                conn.request(method, target, body=body, headers=outgoing)
                stage = "receive-headers"
                response = conn.getresponse()
                stage = "receive-body"
                return response.status, response.getheaders(), response.read()
            except Exception as exc:
                self.report_failure(operation + "." + stage, exc)
                raise
            finally:
                conn.close()

    async def request(self, method, target, headers, body=None, *, make_body=None):
        return await asyncio.to_thread(self._request, method, target, headers, body, make_body)

    def close(self):
        with self.lock:
            self.closed = True


# Only the real form's synchronous cloud-login fetch receives the local intent
# header. The saved username/password are never exposed to document JavaScript.
FORM_SCRIPT = r"""([origin, mark]) => {
  if (self !== top || ![origin + '/', origin + '/admin'].includes(location.href)) return;
  const admin = location.pathname === '/admin';
  const fields = admin
    ? ['adminLoginForm','adminUser','adminPwd','adminCaptcha']
    : ['loginForm','loginAccount','loginPassword','loginCaptcha'];
  const form = () => document.getElementById(fields[0]);
  let action = -Infinity, pending = null, portalUntil = -Infinity;
  for (const eventName of ['click','keydown']) {
    window.addEventListener(eventName, e => {
      const el = e.target instanceof Element ? e.target : null;
      const button = el?.closest('button,input[type="submit"]');
      if (e.isTrusted && el?.closest('form') === form() && form() &&
          (eventName === 'click' ? button?.type === 'submit' : e.key === 'Enter'))
        action = performance.now();
    }, true);
  }
  window.addEventListener('submit', e => {
    pending = null;
    if (!e.isTrusted || e.target !== form() || performance.now() - action > 1500) return;
    action = -Infinity;
    const inputs = fields.slice(1).map(id => document.getElementById(id));
    if (inputs.some(el => !el || el.form !== form())) return;
    const [name, pwd, challenge] = inputs.map(el => el.value);
    if (name === '10086' && pwd === '10086' && challenge.trim())
      pending = {answer: challenge.trim(), until: performance.now()+1500};
  }, true);
  const nativeFetch = window.fetch.bind(window);
  window.fetch = (url, opts) => {
    if (typeof url === 'string' && opts?.method === 'POST') {
      let data;
      try { data = JSON.parse(opts.body); } catch {}
      const now = performance.now();
      let kind = '';
      if (url === '/v1/auth/login' && pending && now < pending.until &&
          data?.identifier === '10086' && data?.password === '10086' &&
          data?.captchaId && data?.captchaAnswer === pending.answer) {
        kind = 'cloud';
        pending = null;
        if (admin) portalUntil = now + 90000;
      } else if (admin && url === '/api/admin/login' && now < portalUntil &&
                 data?.username === '10086' && data?.password === '10086') {
        kind = 'portal';
        portalUntil = -Infinity;
      }
      if (kind) {
        const headers = new Headers(opts.headers);
        headers.set('x-owner-home-submit', mark + ':' + kind);
        opts = {...opts, headers};
      }
    }
    return nativeFetch(url, opts);
  };
}"""


def json_object(raw):
    try:
        parsed = json.loads(raw)
        return parsed if isinstance(parsed, dict) else {}
    except (ValueError, UnicodeError):
        return {}


CLOUD_COOKIE = "fai_studio_session"
PORTAL_COOKIE = "fai_admin_session"
COOKIE_PATH = {CLOUD_COOKIE: "/v1", PORTAL_COOKIE: "/"}
LOGOUT = {CLOUD_COOKIE: "/v1/auth/logout", PORTAL_COOKIE: "/api/admin/logout"}


def response_cookies(headers, target):
    """Parse each Set-Cookie independently, retaining its scope and flags."""
    host = urlsplit(ORIGIN).hostname
    records = []
    for key, value in headers:
        if key.lower() != "set-cookie":
            continue
        jar = SimpleCookie()
        jar.load(value)
        for name, item in jar.items():
            if item["domain"] and item["domain"].lstrip(".").lower() != host:
                continue
            path = item["path"] or target.split("?", 1)[0].rsplit("/", 1)[0] or "/"
            record = dict(name=name, value=item.value, path=path, domain=host,
                          httpOnly=bool(item["httponly"]), secure=bool(item["secure"]))
            same_site = item["samesite"].capitalize()
            if same_site in ("Strict", "Lax", "None"):
                record["sameSite"] = same_site
            if item["max-age"]:
                record["expires"] = max(1, time.time() + int(item["max-age"]))
            elif item["expires"]:
                record["expires"] = max(1, parsedate_to_datetime(item["expires"]).timestamp())
            records.append(record)
    return records


class SignInError(Exception):
    def __init__(self, message, status=403):
        super().__init__(message)
        self.status = status


async def install_owner_home(context, page, transport, credential):
    mark = secrets.token_urlsafe(32)
    managed = {}
    unconfirmed = {}
    receipt = None
    lock = asyncio.Lock()
    tasks = set()
    await context.add_init_script("(" + FORM_SCRIPT + ")(" + json.dumps([ORIGIN, mark]) + ")")

    def auth_headers(source, cookie=None):
        headers = {"origin": ORIGIN, "referer": source, "sec-fetch-site": "same-origin",
                   "content-type": "application/json"}
        if cookie:
            headers["cookie"] = cookie["name"] + "=" + cookie["value"]
        return headers

    def auth_body(data, key):
        def encode():
            username, password = credential()
            return json.dumps({**data, key: username, "password": password}).encode()
        return encode

    async def revoke(tokens):
        failed = {}
        for name in (PORTAL_COOKIE, CLOUD_COOKIE):
            cookie = tokens.get(name)
            if not cookie:
                continue
            headers = auth_headers(ORIGIN + "/admin", cookie)
            if name == CLOUD_COOKIE:
                headers["x-fai-studio-session"] = "cookie"
            try:
                status, _, _ = await transport.request("POST", LOGOUT[name], headers, b"{}")
                if status not in (200, 204, 401):
                    failed[name] = cookie
            except Exception:
                failed[name] = cookie
        return failed

    async def clear_session():
        nonlocal receipt
        receipt = None
        unconfirmed.update(managed)
        managed.clear()
        try:
            failed = await revoke(unconfirmed)
            unconfirmed.clear()
            unconfirmed.update(failed)
        finally:
            for name in COOKIE_PATH:
                if not page.is_closed():
                    with contextlib.suppress(BrowserError):
                        await context.clear_cookies(name=name)
        return not unconfirmed

    async def finish():
        async with lock:
            if not await clear_session():
                print("本机登录状态已清除，服务器暂未确认撤销会话。", file=sys.stderr)

    async def open_admin():
        try:
            link = page.locator("#accAdminLink[href='/admin']")
            await link.wait_for(state="visible", timeout=20000)
            if managed and page.url == ORIGIN + "/":
                await link.click(timeout=5000)
        except BrowserError:
            pass

    async def apply_cookies(records):
        expired = [c for c in records if 0 < c.get("expires", -1) <= time.time()]
        for c in expired:
            await context.clear_cookies(name=c["name"], domain=c["domain"], path=c["path"])
        current = [c for c in records if c not in expired]
        if current:
            await context.add_cookies(current)

    async def deliver(route, result, *, cookies=True):
        status, headers, body = result
        if 300 <= status < 400 and status != 304:
            return await route.abort("blockedbyclient")
        outgoing = {}
        for key, value in headers:
            key = key.lower()
            if key in {"connection", "keep-alive", "transfer-encoding", "content-length", "set-cookie",
                       "trailer", "upgrade", "alt-svc", "refresh"}:
                continue
            outgoing[key] = outgoing[key] + ", " + value if key in outgoing else value
        if "text/html" in outgoing.get("content-type", "").lower():
            policy = ("connect-src 'self'; form-action 'self'; frame-src 'none'; "
                      "worker-src 'none'; object-src 'none'; base-uri 'self'")
            old = outgoing.get("content-security-policy")
            outgoing["content-security-policy"] = old + ", " + policy if old else policy
        if cookies:
            await apply_cookies(response_cookies(headers, urlsplit(route.request.url).path))
        await route.fulfill(status=status, headers=outgoing, body=body)

    def capture(result, cookie_name, staged, target):
        records = response_cookies(result[1], target)
        found = [c for c in records if c["name"] == cookie_name and c["value"]]
        if len(found) == 1:
            staged[cookie_name] = found[0]
        return records, found

    def validate(records, found, cookie_name):
        if (len(found) != 1 or not found[0]["httpOnly"] or found[0]["path"] != COOKIE_PATH[cookie_name]
                or found[0].get("sameSite") not in ("Lax", "Strict")
                or any(c["name"] in COOKIE_PATH and c["name"] != cookie_name for c in records)
                or (found[0].get("expires", -1) != -1 and found[0]["expires"] <= time.time())):
            raise SignInError("登录服务返回的会话范围与官网配置不匹配。")

    async def sign_in(route, data, headers, source):
        nonlocal receipt
        staged = {}
        failure = "本机无法确认管理员登录。请检查 SSH 隧道后重试。"
        status = 502
        stage = "prepare"
        try:
            if (managed or unconfirmed) and not await clear_session():
                raise SignInError("服务器暂未确认前次会话退出，请稍后再登录。", 503)
            stage = "cloud-sign-in"
            cloud = await transport.request("POST", CLOUD_LOGIN, headers, make_body=auth_body(data, "identifier"))
            stage = "validate-cloud-session"
            records, found = capture(cloud, CLOUD_COOKIE, staged, CLOUD_LOGIN)
            if 400 <= cloud[0] < 500 and not staged:
                return await deliver(route, cloud, cookies=False)
            if cloud[0] != 200:
                raise SignInError("云端登录服务未确认登录，请重新填写验证码。", 502)
            validate(records, found, CLOUD_COOKIE)
            payload = json_object(cloud[2])
            account_id = (payload.get("account") or {}).get("id")
            if (payload.get("isSuperAdmin") is not True or payload.get("token") is not None
                    or not isinstance(account_id, str) or not account_id):
                raise SignInError("云端已验证账号，但该账号没有超级管理员权限。")
            check = auth_headers(source, staged[CLOUD_COOKIE])
            check["x-fai-studio-session"] = "cookie"
            stage = "verify-account"
            status_me, _, body_me = await transport.request("GET", "/v1/auth/me", check)
            me = json_object(body_me)
            if (status_me != 200 or me.get("isSuperAdmin") is not True
                    or (me.get("account") or {}).get("id") != account_id):
                raise SignInError("官网未确认同一账号的超级管理员权限，请重新登录。")

            # The cloud cookie is scoped to /v1. The portal verifies the original
            # owner credential itself and issues a separate scoped cookie.
            stage = "portal-sign-in"
            portal = await transport.request("POST", PORTAL_LOGIN, auth_headers(source),
                                             make_body=auth_body({}, "username"))
            stage = "validate-portal-session"
            extra, found = capture(portal, PORTAL_COOKIE, staged, PORTAL_LOGIN)
            if portal[0] != 200 or json_object(portal[2]).get("ok") is not True:
                status = portal[0] if 400 <= portal[0] <= 599 else 502
                raise SignInError("总控台暂未接受登录，请稍后重新填写验证码。", status)
            validate(extra, found, PORTAL_COOKIE)
            records.extend(extra)
            # Chrome receives both server-issued sessions in a single operation.
            stage = "commit-browser-session"
            await apply_cookies(records)
            managed.update(staged)
            if source == ORIGIN + "/admin":
                receipt = (time.monotonic() + 90, portal)
            await deliver(route, cloud, cookies=False)
            if source == ORIGIN + "/":
                task = asyncio.create_task(open_admin())
                tasks.add(task)
                task.add_done_callback(tasks.discard)
            return
        except SignInError as exc:
            transport.report_failure(stage, exc)
            failure, status = str(exc), exc.status
        except Exception as exc:
            transport.report_failure(stage, exc)
        managed.update(staged)
        if not await clear_session():
            failure += " 本机已清除登录状态，服务器暂未确认撤销会话。"
        await route.fulfill(status=status, content_type="application/json",
                            body=json.dumps({"error": {"message": failure}}, ensure_ascii=False))

    async def handle(route):
        nonlocal receipt
        req = route.request
        try:
            url = urlsplit(req.url)
            target = url.path + ("?" + url.query if url.query else "")
            if (f"{url.scheme}://{url.netloc}" != ORIGIN or req.frame != page.main_frame
                    or req.redirected_from or not url.path.startswith("/") or url.path.startswith("//")):
                return await route.abort("blockedbyclient")
            headers = await req.all_headers()
            source = req.frame.url
            initiator = urlsplit(source)
            if (f"{initiator.scheme}://{initiator.netloc}" != ORIGIN
                    and not (req.is_navigation_request() and source == "about:blank")):
                return await route.abort("blockedbyclient")
            tagged = headers.pop(FORM_HEADER, "")
            data = json_object(req.post_data_buffer or b"") if target in (CLOUD_LOGIN, PORTAL_LOGIN) else {}
            key = "identifier" if target == CLOUD_LOGIN else "username"
            pair = data.get(key) == ALIAS and data.get("password") == ALIAS
            if pair:
                if not (req.method == "POST" and headers.get("origin") == ORIGIN
                        and headers.get("sec-fetch-site", "same-origin") == "same-origin" and headers.get("referer") == source
                        and headers.get("content-type", "").split(";")[0].strip() == "application/json"):
                    return await route.abort("blockedbyclient")
                if target == CLOUD_LOGIN:
                    required = {"identifier", "password", "captchaId", "captchaAnswer"}
                    keys_ok = set(data) == required or (source == ORIGIN + "/" and set(data) == required | {"remember"}
                                                        and isinstance(data["remember"], bool))
                    if not (source in (ORIGIN + "/", ORIGIN + "/admin") and tagged == mark + ":cloud" and keys_ok
                            and headers.get("x-fai-studio-session") == "cookie"
                            and all(isinstance(data[k], str) and data[k].strip() for k in ("captchaId", "captchaAnswer"))):
                        return await route.abort("blockedbyclient")
                    async with lock:
                        return await sign_in(route, data, headers, source)
                async with lock:
                    saved, receipt = receipt, None
                    if (source == ORIGIN + "/admin" and tagged == mark + ":portal"
                            and set(data) == {"username", "password"} and saved and time.monotonic() < saved[0]):
                        return await deliver(route, saved[1], cookies=False)
                    return await route.abort("blockedbyclient")
            if req.method == "POST" and target in LOGOUT.values() and managed:
                async with lock:
                    ok = await clear_session()
                    if not ok:
                        print("本机已退出，服务器暂未确认撤销所有会话。", file=sys.stderr)
                    return await route.fulfill(status=200 if ok else 503, content_type="application/json",
                                               body=json.dumps({"ok": ok}))
            return await deliver(route, await transport.request(req.method, target, headers, req.post_data_buffer))
        except Exception:
            with contextlib.suppress(BrowserError):
                await route.abort("failed")

    async def close_popup(new_page):
        if new_page != page:
            await new_page.close()

    await context.route("**/*", handle)
    await context.route_web_socket("**/*", lambda ws: ws.close())
    context.on("page", close_popup)
    return finish


@contextlib.asynccontextmanager
async def open_owner_home(credential_path, diagnostic=None):
    transport = Transport(diagnostic=diagnostic)
    try:
        status, _, body = await transport.request("GET", "/ready", {})
        if status != 200 or json_object(body).get("status") != "ready":
            raise RuntimeError("内测网站尚未就绪。")
        async with async_playwright() as pw:
            browser = await pw.chromium.launch(channel="chrome", headless=False, args=[
                "--no-proxy-server", "--disable-quic", "--disable-background-networking",
                "--disable-sync", "--disable-extensions", "--disable-breakpad",
                "--force-webrtc-ip-handling-policy=disable_non_proxied_udp",
            ])
            try:
                context = await browser.new_context(service_workers="block", accept_downloads=False,
                                                    no_viewport=True)
                page = await context.new_page()
                finish = await install_owner_home(context, page, transport,
                                                  lambda: read_owner_credential(credential_path))
                try:
                    await context.set_offline(True)
                    await page.goto(ORIGIN + "/", wait_until="domcontentloaded")
                    yield page
                finally:
                    await finish()
            finally:
                await browser.close()
    finally:
        transport.close()


async def main(credential_path):
    async with open_owner_home(credential_path) as page:
        print("请在本机官网输入账号和密码 10086，然后填写网页显示的验证码。")
        await page.wait_for_event("close", timeout=0)


if __name__ == "__main__":
    parser = argparse.ArgumentParser()
    parser.add_argument("--credential-file", required=True, type=Path)
    args = parser.parse_args()
    try:
        asyncio.run(main(args.credential_file))
    except KeyboardInterrupt:
        pass
    except Exception:
        print("本机登录窗口未能完成启动或已断开。请检查 SSH 隧道、Chrome 与 Windows 凭据。", file=sys.stderr)
        sys.exit(1)
