"""Connect the existing portal download panel and legacy desktop shell to the update feed."""
import os
import re
import shutil
import tempfile
from pathlib import Path

HOME = Path('/var/www/fai-studio/index.html')
STUDIO = Path('/opt/fai-backend/前端设计审查/live.js')
BACKUPS = Path('/var/backups/fai-desktop-updates/portal-before')
HERE = Path(__file__).resolve().parent
MARKER = '/* fai-desktop-legacy-update-link */'

def replace(path, content):
    original = path.read_bytes()
    if content == original:
        return
    backup = BACKUPS / path.name
    if not backup.exists():
        backup.write_bytes(original)
        backup.chmod(0o600)
    attrs = path.stat()
    handle, temp = tempfile.mkstemp(dir=path.parent,prefix='.fai-publish-')
    try:
        with os.fdopen(handle,'wb') as f:
            f.write(content)
            f.flush()
            os.fsync(f.fileno())
        os.chmod(temp,attrs.st_mode & 0o777)
        os.chown(temp,attrs.st_uid,attrs.st_gid)
        os.replace(temp,path)
    finally:
        Path(temp).unlink(missing_ok=True)

def main():
    BACKUPS.mkdir(parents=True,exist_ok=True,mode=0o700)
    legacy = STUDIO.read_text(encoding='utf8')
    if MARKER not in legacy:
        replace(STUDIO,(legacy+'\n'+MARKER+'\n'+(HERE/'legacy-upgrade.js').read_text(encoding='utf8')).encode())
    home = HOME.read_text(encoding='utf8')
    if 'id="fai-desktop-release-panel"' not in home:
        if not ('id="shaShort"' in home and 'id="copySha"' in home and home.count('</body>') == 1):
            raise ValueError('Unrecognized portal download panel')
        home,count=re.subn(r'(<code id="shaShort">)[^<]*(</code>)',r'\g<1>读取中…\2',home,count=1)
        assert count==1
        home,count=re.subn(r'(<button[^>]*id="copySha"[^>]*data-sha=")[0-9a-fA-F]{64}"',r'\1" disabled',home,count=1)
        assert count==1
        home=re.sub(r'\d+(?:\.\d+)? MB 云端直连', '<span data-desktop-size></span>云端直连',home)
        home=re.sub(r'安装包仅 \d+(?:\.\d+)? MB，','安装包<span data-desktop-size></span>，',home)
        panel=(HERE/'release-panel.js').read_text(encoding='utf8')
        home=home.replace('</body>','<script id="fai-desktop-release-panel">\n'+panel+'\n</script>\n</body>')
        replace(HOME,home.encode())
    feed=HOME.parent/'desktop-updates'
    target=Path('/var/lib/fai-desktop-updates/public')
    if not feed.is_symlink() and not feed.exists():
        feed.symlink_to(target,target_is_directory=True)
    if not feed.is_symlink() or feed.resolve()!=target:
        raise ValueError('Public update path already points to another location')

if __name__=='__main__':
    main()
