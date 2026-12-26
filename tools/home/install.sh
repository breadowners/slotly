#!/usr/bin/env bash
# Run once on a home server that already runs Slotly as slotly.service:   sudo bash tools/home/install.sh
# Adds slotly-sync: a push updates this server at once (tools/home/after-push.sh). It also looks for a missed version at
# start-up and every night. tools/home/sync.sh does the work as you, not as root.
# Root is only used to restart slotly.service after an update. To stop it:   sudo systemctl disable --now slotly-sync.path slotly-sync.timer
set -euo pipefail
[ "$(id -u)" = 0 ] && [ -n "${SUDO_USER:-}" ] || { echo "Run it with sudo from your own login."; exit 1; }
systemctl cat slotly.service >/dev/null
home=$(getent passwd "$SUDO_USER" | cut -d: -f6) repo=$(cd "$(dirname "$0")/../.." && pwd)
sync="/usr/bin/bash $repo/tools/home/sync.sh" restart="+/bin/sh -c 'if [ -e $home/.slotly-sync/restart ]; then systemctl restart slotly.service; fi'"
cat >/etc/systemd/system/slotly-sync.service <<UNIT
[Unit]
Description=Update Slotly to the newest tested version
Wants=network-online.target
After=network-online.target slotly.service

[Service]
Type=oneshot
User=$SUDO_USER
Environment=SLOTLY_REPO=$repo
ExecStart=$sync
ExecStartPost=$restart
ExecStartPost=$sync check
ExecStartPost=$restart
ExecStartPost=$sync check
Nice=10
TimeoutStartSec=3h
UNIT
cat >/etc/systemd/system/slotly-sync.path <<UNIT
[Unit]
Description=Update Slotly when a push asks for it

[Path]
PathExists=$home/.slotly-sync/now

[Install]
WantedBy=multi-user.target
UNIT
cat >/etc/systemd/system/slotly-sync.timer <<'UNIT'
[Unit]
Description=Look for a missed Slotly version at start-up and at night

[Timer]
OnBootSec=2min
OnCalendar=*-*-* 04:30

[Install]
WantedBy=timers.target
UNIT
systemctl daemon-reload
systemctl enable --quiet slotly-sync.path slotly-sync.timer
systemctl restart slotly-sync.path slotly-sync.timer
echo "Looking for a new version now (up to a few minutes)…"
if systemctl start slotly-sync.service; then journalctl -u slotly-sync.service -n 8 --no-pager -o cat | grep -v -i systemd || true; echo "Ready: a push now updates Slotly at once. Service: $(systemctl is-active slotly.service)"
else journalctl -u slotly-sync.service -n 25 --no-pager -o cat; exit 1; fi
