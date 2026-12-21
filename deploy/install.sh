#!/usr/bin/env bash
# Install an extracted release as root. The environment and update feed survive upgrades.
set -euo pipefail

[[ $EUID -eq 0 ]]
cd "$(dirname "$0")"
[[ -x tilto-relay && -f site/index.html && -f shared/meeting.js ]]

base=/opt/tilto
install -d -m 755 "$base" "$base/releases" "$base/updates"
getent group tilto-downloads >/dev/null || groupadd --system tilto-downloads
install -d -m 750 -g tilto-downloads "$base/downloads" "$base/downloads/receiver" "$base/downloads/board"
install -d -m 700 /etc/tilto
if [[ ! -f /etc/tilto/relay.env ]]; then
    : "${TILTO_PUBLIC_IP:?Specify the routable IPv4 address}"
    [[ "$TILTO_PUBLIC_IP" =~ ^[0-9.]+$ ]]
    key=$(openssl rand -hex 18)
    install -m 600 /dev/null /etc/tilto/relay.env
    cat >/etc/tilto/relay.env <<EOF
TILTO_HTTP=127.0.0.1:8080
TILTO_ROOT=$base/current
TILTO_UPDATES=$base/updates
TILTO_PUBLIC_IP=$TILTO_PUBLIC_IP
TILTO_UDP_PORT=50000
TILTO_TCP_PORT=50000
TILTO_MAX_ROOMS=4
TILTO_MAX_VIEWS=4
TILTO_CREATOR_KEY=$key
EOF
fi

release=$(mktemp -d "$base/releases/build-XXXXXXXX")
chmod 755 "$release"
install -m 755 tilto-relay archive-logs.sh "$release/"
cp -r site shared "$release/"
chmod -R u=rwX,go=rX "$release/site" "$release/shared"
install -m 644 tilto.service tilto-archive.service tilto-archive.timer /etc/systemd/system/
ln -sfn "$release" "$base/next"
old=$(readlink "$base/current" || true)
mv -Tf "$base/next" "$base/current"

systemctl daemon-reload
systemctl enable tilto.service
systemctl restart tilto.service
for i in {1..15}; do
    if curl -fsS --max-time 2 http://127.0.0.1:8080/healthz 2>/dev/null && systemctl is-active --quiet tilto; then
        systemctl enable --now tilto-archive.timer
        systemctl start tilto-archive.service
        echo "Active release $release"
        exit 0
    fi
    sleep 1
done

journalctl -u tilto -n 12 --no-pager
if [[ -n "$old" ]]; then
    ln -sfn "$old" "$base/current"
    systemctl restart tilto
fi
exit 1
