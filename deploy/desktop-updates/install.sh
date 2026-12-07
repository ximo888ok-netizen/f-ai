#!/bin/sh
set -eu
[ "$(id -u)" = 0 ] || { echo "Run as root." >&2; exit 1; }
umask 077
here=$(CDPATH= cd -- "$(dirname -- "$0")" && pwd)
install -d -m 0755 /usr/local/lib/fai-desktop-updates /usr/local/sbin /var/lib/fai-desktop-updates /var/lib/fai-desktop-updates/public
install -d -m 0700 /etc/fai-desktop-updates /var/lib/fai-desktop-updates/inbox /var/lib/fai-desktop-updates/staging
touch /var/lib/fai-desktop-updates/publish.lock
chmod 0600 /var/lib/fai-desktop-updates/publish.lock
install -m 0755 "$here/publish.py" /usr/local/lib/fai-desktop-updates/publish.py
install -m 0644 "$here/github_release.py" /usr/local/lib/fai-desktop-updates/github_release.py
if [ ! -e /etc/fai-desktop-updates/github.json ]; then
  install -m 0600 "$here/github.json" /etc/fai-desktop-updates/github.json
fi
ln -sfn /usr/local/lib/fai-desktop-updates/publish.py /usr/local/sbin/fai-desktop-release
for unit in fai-desktop-inbox.service fai-desktop-inbox.path fai-desktop-inbox.timer fai-desktop-github.service fai-desktop-github.timer; do
  install -m 0644 "$here/$unit" "/etc/systemd/system/$unit"
done
systemctl daemon-reload
systemctl enable --now fai-desktop-inbox.path fai-desktop-inbox.timer
echo "Installed. Enable fai-desktop-github.timer after configuring the pinned repository."
