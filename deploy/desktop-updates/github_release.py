"""Pull the desktop CI's published test releases and/or stable releases."""
import json
from pathlib import Path
import re
import tempfile
import urllib.parse
import urllib.request

REPOSITORY = "ximo888ok-netizen/f-ai"
CHANNELS = {"tested-prerelease", "stable"}


def select_release(page_at, channels, version_tuple):
    newest = None
    rank = None
    page = 1
    while True:
        releases = page_at(page)
        if not isinstance(releases, list):
            raise ValueError("invalid GitHub release list")
        for release in releases:
            if release.get("draft") is not False or not release.get("published_at"):
                continue
            tag = release.get("tag_name", "")
            if release.get("prerelease") is True and tag.endswith("测试") and "tested-prerelease" in channels:
                label, stable = tag[1:-2], False
            elif release.get("prerelease") is False and "stable" in channels:
                label, stable = tag[1:], True
            else:
                continue
            if not tag.startswith("v"):
                continue
            try:
                number = version_tuple(label)
            except ValueError:
                continue
            priority = (number, stable)
            if rank is None or priority > rank:
                newest, rank = (label, release), priority
        if len(releases) < 100:
            return newest
        page += 1


class GitHubRedirect(urllib.request.HTTPRedirectHandler):
    def redirect_request(self, req, fp, code, msg, headers, newurl):
        target = urllib.parse.urlsplit(newurl)
        if target.scheme != "https" or target.username or target.password or target.port not in (None, 443):
            raise ValueError("refusing unsafe GitHub asset redirect")
        if target.hostname != "api.github.com" and not (target.hostname or "").endswith(".githubusercontent.com"):
            raise ValueError("unrecognized GitHub asset host")
        result = super().redirect_request(req, fp, code, msg, headers, newurl)
        if result and target.hostname != "api.github.com":
            result.remove_header("Authorization")
        return result


def pull(root, exe, sidecar, current, version_tuple, expected_sum, publish, read_json):
    config = read_json(Path("/etc/fai-desktop-updates/github.json"))
    repo = config.get("repository", REPOSITORY)
    if repo != REPOSITORY:
        raise ValueError("unexpected GitHub repository for this desktop channel")
    channels = config.get("channels", ["tested-prerelease","stable"])
    if not isinstance(channels, list) or not channels or not all(isinstance(c, str) and c in CHANNELS for c in channels):
        raise ValueError("configure tested-prerelease and/or stable")
    token = config.get("token", "")
    if token and (Path("/etc/fai-desktop-updates/github.json").stat().st_mode & 0o077 or not re.fullmatch(r"[A-Za-z0-9_]+", token)):
        raise ValueError("use a root-only GitHub configuration and a read-only token")
    opener = urllib.request.build_opener(urllib.request.ProxyHandler({}), GitHubRedirect())
    def request(path, binary=False):
        headers = {"User-Agent":"fai-desktop-updates/1", "Accept":"application/octet-stream" if binary else "application/vnd.github+json",
                   "X-GitHub-Api-Version":"2022-11-28"}
        req = urllib.request.Request(f"https://api.github.com/repos/{repo}{path}", headers=headers)
        if token:
            req.add_unredirected_header("Authorization", "Bearer " + token)
        return opener.open(req, timeout=90)
    def small(path, binary=False, limit=65536):
        with request(path, binary) as response:
            raw = response.read(limit + 1)
        if len(raw) > limit:
            raise ValueError("GitHub metadata exceeds expected size")
        return raw
    def page_at(page):
        return json.loads(small(f"/releases?per_page=100&page={page}", limit=32*1024*1024))
    selected = select_release(page_at, channels, version_tuple)
    if selected is None:
        print("No published GitHub release in the configured desktop channels")
        return
    version, release = selected
    order = version_tuple(version)
    if current and order < version_tuple(current["version"]):
        print("GitHub release is older than the current update")
        return
    def asset(name):
        matches = [a for a in release["assets"] if a["name"] == name and a["state"] == "uploaded"]
        if len(matches) != 1 or type(matches[0]["id"]) is not int:
            raise ValueError("missing or ambiguous GitHub asset: " + name)
        return matches[0]
    exe_asset, sum_asset = asset(exe), asset(sidecar)
    size = exe_asset["size"]
    if type(size) is not int or not 1048576 <= size <= 1073741824 or not 1 <= sum_asset["size"] <= 512:
        raise ValueError("unexpected GitHub asset sizes")
    def path(a):
        return "/releases/assets/" + str(a["id"])
    checksum = expected_sum(small(path(sum_asset), True, 512).decode("ascii"))
    if exe_asset.get("digest") and exe_asset["digest"] != "sha256:" + checksum:
        raise ValueError("GitHub digest and checksum asset disagree")
    if current and order == version_tuple(current["version"]):
        if current["sha256"] != checksum or current["bytes"] != size:
            raise ValueError("already-published version has conflicting GitHub assets")
        print("Already current:", version)
        return
    with tempfile.TemporaryDirectory(dir=root / "staging") as tmp:
        package = Path(tmp) / exe
        written = 0
        with request(path(exe_asset), True) as response, package.open("xb") as out:
            while True:
                chunk = response.read(1024 * 1024)
                if not chunk:
                    break
                written += len(chunk)
                if written > size:
                    raise ValueError("GitHub download exceeded declared size")
                out.write(chunk)
        if written != size:
            raise ValueError("incomplete GitHub download")
        publish(package, version, checksum)
        print("Published GitHub release", version, size, checksum)
