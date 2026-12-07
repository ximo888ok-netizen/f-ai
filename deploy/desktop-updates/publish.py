#!/usr/bin/env python3
"""Publish an operator-approved Windows installer. Linux, Python 3.8+, OpenSSL."""
import argparse
import base64
import hashlib
import json
import os
from pathlib import Path
import re
import shutil
import stat
import subprocess
import tempfile
import uuid

ROOT = Path("/var/lib/fai-desktop-updates")
KEY = Path("/etc/fai-desktop-updates/release.pem")
DOWNLOADS = Path("/var/www/fai-studio/downloads")
EXE = "F-AI-Studio-Setup-x64.exe"
SUM = EXE + ".sha256"
MIN_SIZE, MAX_SIZE = 1048576, 1073741824
VERSION = re.compile(r"(?:0|[1-9][0-9]{0,3})(?:\.(?:0|[1-9][0-9]{0,3})){2}")
HEX = re.compile(r"[0-9a-f]{64}")


def require(ok, reason):
    if not ok:
        raise ValueError(reason)


def checked_directory(path, private=False):
    for parent in [*reversed(path.parents), path]:
        s = parent.lstat()
        require(stat.S_ISDIR(s.st_mode) and s.st_uid == 0 and not s.st_mode & 0o022,
                f"directory must be root-owned and protected from writes: {parent}")
    if private:
        require(not path.stat().st_mode & 0o077, f"private directory must be mode 0700: {path}")


def open_regular(path, private=False):
    fd = os.open(path, os.O_RDONLY | os.O_NOFOLLOW | os.O_NONBLOCK)
    f = os.fdopen(fd, "rb")
    s = os.fstat(fd)
    if not stat.S_ISREG(s.st_mode) or s.st_uid != 0 or s.st_mode & (0o077 if private else 0o022):
        f.close()
        raise ValueError(f"expected a protected root-owned regular file: {path}")
    return f


def read_json(path):
    with open_regular(path) as f:
        data = f.read(8193)
    require(len(data) <= 8192, "JSON file too large")
    return json.loads(data)


def version_tuple(value):
    require(isinstance(value, str) and VERSION.fullmatch(value), "invalid canonical version")
    return tuple(map(int, value.split(".")))


def sync_dir(path):
    fd = os.open(path, os.O_RDONLY | os.O_DIRECTORY)
    try:
        os.fsync(fd)
    finally:
        os.close(fd)


def sync_file(path, data):
    with path.open("xb") as f:
        f.write(data)
        path.chmod(0o644)
        f.flush()
        os.fsync(f.fileno())


def copy_hash(source, output=None):
    h = hashlib.sha256()
    count = 0
    while True:
        chunk = source.read(1024 * 1024)
        if not chunk:
            break
        count += len(chunk)
        require(count <= MAX_SIZE, "installer exceeds client size limit")
        h.update(chunk)
        if output:
            output.write(chunk)
    return count, h.hexdigest()


def expected_sum(text):
    match = re.fullmatch(r"([a-fA-F0-9]{64})(?:[ \t]+\*?" + re.escape(EXE) + r")?", text.strip())
    require(match, "invalid SHA256 sidecar")
    return match[1].lower()


def signed_bytes(v, n, h):
    return f"FAI-Desktop-Update/1\n{v}\n{n}\n{h}\n".encode("ascii")


def signature(v, n, h):
    with open_regular(KEY, private=True):
        pass
    result = subprocess.run(["openssl", "dgst", "-sha256", "-sign", str(KEY),
                             "-sigopt", "rsa_padding_mode:pkcs1"], input=signed_bytes(v, n, h),
                            stdout=subprocess.PIPE, check=True)
    return base64.b64encode(result.stdout).decode("ascii")


def point(link, target):
    target = str(target)
    if link.is_symlink() and os.readlink(link) == target:
        return
    temp = link.parent / (".fai-link-" + uuid.uuid4().hex)
    try:
        temp.symlink_to(target)
        os.replace(temp, link)
        sync_dir(link.parent)
    finally:
        temp.unlink(missing_ok=True)


def current_version(public):
    link = public / "current"
    if not link.is_symlink():
        require(not link.exists(), "current exists and is not the release symlink")
        require(not (public / "latest.json").exists(), "existing feed needs a planned import")
        return None
    target = os.readlink(link)
    if target == "../legacy-bootstrap":
        return None
    version_tuple(target)
    release = public / target
    checked_directory(release)
    meta = read_json(release / "latest.json")
    require(meta["version"] == target, "current directory and manifest version differ")
    return meta


def bootstrap_website(public, downloads):
    """Make legacy names follow the pointer while they still serve their old bytes."""
    current = public / "current"
    alias = public / "latest.json"
    require(not alias.exists() or (alias.is_symlink() and os.readlink(alias) == "current/latest.json"),
            "existing non-managed latest.json needs a planned import")
    if not current.is_symlink():
        legacy = ROOT / "legacy-bootstrap"
        if not legacy.exists():
            with tempfile.TemporaryDirectory(dir=ROOT / "staging") as tmp:
                baseline = Path(tmp) / "baseline"
                baseline.mkdir(mode=0o755)
                for name in (EXE, SUM):
                    old = downloads / name
                    if old.exists() or old.is_symlink():
                        with open_regular(old) as source, (baseline / name).open("xb") as out:
                            shutil.copyfileobj(source, out, 1024 * 1024)
                            (baseline / name).chmod(0o644)
                            out.flush()
                            os.fsync(out.fileno())
                baseline.chmod(0o755)
                sync_dir(baseline)
                os.rename(baseline, legacy)
                sync_dir(ROOT)
        point(current, "../legacy-bootstrap")
    for name in (EXE, SUM):
        point(downloads / name, current / name)
    point(alias, "current/latest.json")


def publish(source_path, version, expected, downloads=DOWNLOADS):
    order = version_tuple(version)
    require(isinstance(expected, str) and HEX.fullmatch(expected), "expected lowercase SHA256")
    public = ROOT / "public"
    old = current_version(public)
    if old:
        require(order >= version_tuple(old["version"]), "version downgrade refused")
        require(order != version_tuple(old["version"]) or expected == old["sha256"], "same version has different bytes")
    with tempfile.TemporaryDirectory(dir=ROOT / "staging") as tmp:
        stage = Path(tmp) / "release"
        stage.mkdir()
        with open_regular(source_path) as src, (stage / EXE).open("xb") as dest:
            length = os.fstat(src.fileno()).st_size
            require(MIN_SIZE <= length <= MAX_SIZE, "installer outside client size limits")
            header = src.read(64)
            require(len(header) == 64 and header[:2] == b"MZ", "expected a Windows executable")
            pe = int.from_bytes(header[60:64], "little")
            require(64 <= pe <= length - 24, "invalid PE header offset")
            src.seek(pe)
            require(src.read(4) == b"PE\0\0", "invalid PE signature")
            src.seek(0)
            n, h = copy_hash(src, dest)
            require(n == length and h == expected, "installer size or SHA256 mismatch")
            (stage / EXE).chmod(0o644)
            dest.flush()
            os.fsync(dest.fileno())
        meta = {"version":version, "bytes":n, "sha256":h, "signature":signature(version, n, h)}
        checksum = f"{h}  {EXE}\n".encode("ascii")
        sync_file(stage / "latest.json", (json.dumps(meta, separators=(",", ":")) + "\n").encode("ascii"))
        sync_file(stage / SUM, checksum)
        stage.chmod(0o755)
        sync_dir(stage)
        final = public / version
        if final.exists():
            checked_directory(final)
            require(read_json(final / "latest.json") == meta, "immutable release manifest conflict")
            with open_regular(final / EXE) as original, open_regular(final / SUM) as sidecar:
                require(copy_hash(original) == (n, h) and sidecar.read(256) == checksum, "immutable release content conflict")
        else:
            os.rename(stage, final)
            sync_dir(public)
        bootstrap_website(public, downloads)
        point(public / "current", version)
    return meta


def inbox():
    box = ROOT / "inbox"
    marker = box / "release.json"
    if not marker.exists():
        return
    meta = read_json(marker)
    require(isinstance(meta, dict) and set(meta) == {"version","sha256"}, "release.json requires version and sha256")
    result = publish(box / EXE, meta["version"], meta["sha256"])
    marker.unlink()
    sync_dir(box)
    print("Published", result["version"], result["bytes"], result["sha256"])


def main():
    from fcntl import flock, LOCK_EX
    parser = argparse.ArgumentParser()
    parser.add_argument("command", choices=["inbox","github"])
    args = parser.parse_args()
    require(os.geteuid() == 0, "must be run by root")
    os.umask(0o077)
    for path in (ROOT / "public", DOWNLOADS, KEY.parent):
        checked_directory(path)
    for path in (ROOT / "staging", ROOT / "inbox"):
        checked_directory(path, private=True)
    with (ROOT / "publish.lock").open("a") as lock:
        flock(lock, LOCK_EX)
        if args.command == "inbox":
            inbox()
        else:
            from github_release import pull
            pull(ROOT, EXE, SUM, current_version(ROOT / "public"), version_tuple, expected_sum, publish, read_json)


if __name__ == "__main__":
    main()
