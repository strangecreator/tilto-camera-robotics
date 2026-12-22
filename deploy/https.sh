#!/usr/bin/env bash
# Run as root on a dedicated Ubuntu host after accepting the Let's Encrypt subscriber agreement.
set -euo pipefail

: "${TILTO_HOST:?Set TILTO_HOST to the public IPv4 address or DNS name}"
: "${TILTO_AGREE_TOS:?Set TILTO_AGREE_TOS=yes after accepting the subscriber agreement}"
[[ "$TILTO_AGREE_TOS" == yes ]]
[[ "$TILTO_HOST" =~ ^[a-zA-Z0-9][a-zA-Z0-9.-]*$ ]]
[[ $EUID -eq 0 ]]

export DEBIAN_FRONTEND=noninteractive
if [[ ! -x /opt/tilto-certbot/bin/certbot ]] || ! command -v nginx >/dev/null; then
    apt-get update
    apt-get install -y --no-install-recommends nginx python3-venv openssl
    python3 -m venv /opt/tilto-certbot
    /opt/tilto-certbot/bin/pip install 'certbot>=5.4,<7'
fi

# Keep the original IP certificate and no-SNI virtual host first when adding a DNS name.
cert=tilto
timer=tilto-acme
identity=(--ip-address "$TILTO_HOST" --preferred-profile shortlived)
if [[ ! "$TILTO_HOST" =~ ^[0-9.]+$ ]]; then
    cert=tilto-name
    timer=tilto-acme-name
    identity=(--domain "$TILTO_HOST")
fi

install -d /var/www/tilto-acme
cat >"/etc/nginx/conf.d/$cert-http.conf" <<EOF
server {
    listen 80;
    server_name $TILTO_HOST;

    location ^~ /.well-known/acme-challenge/ { root /var/www/tilto-acme; }
    location / { return 308 https://$TILTO_HOST\$request_uri; }
}
EOF
nginx -t
systemctl enable --now nginx
systemctl reload nginx

/opt/tilto-certbot/bin/certbot certonly --non-interactive --agree-tos --register-unsafely-without-email \
    --webroot -w /var/www/tilto-acme --cert-name "$cert" --keep-until-expiring "${identity[@]}"

cat >"/etc/nginx/conf.d/$cert-https.conf" <<EOF
server {
    listen 443 ssl;
    server_name $TILTO_HOST;
    ssl_certificate /etc/letsencrypt/live/$cert/fullchain.pem;
    ssl_certificate_key /etc/letsencrypt/live/$cert/privkey.pem;
    ssl_protocols TLSv1.2 TLSv1.3;
    server_tokens off;
    client_max_body_size 128k;
    access_log off;
    if (\$host != $TILTO_HOST) { return 421; }

    add_header Strict-Transport-Security "max-age=86400" always;
    add_header Permissions-Policy "camera=(self), microphone=(self), geolocation=()" always;
    add_header Content-Security-Policy "default-src 'self'; media-src 'self' blob:; frame-ancestors 'none'; base-uri 'none'; object-src 'none'" always;
    location / {
        proxy_pass http://127.0.0.1:8080;
        proxy_http_version 1.1;
        proxy_set_header Host \$http_host;
        proxy_set_header Upgrade \$http_upgrade;
        proxy_set_header Connection "upgrade";
        proxy_read_timeout 75s;
        proxy_buffering off;
    }
}
EOF

nginx -t
systemctl reload nginx

install -d /etc/letsencrypt/renewal-hooks/deploy
printf '%s\n' '#!/bin/sh' 'nginx -t && systemctl reload nginx' > /etc/letsencrypt/renewal-hooks/deploy/tilto-nginx
chmod 755 /etc/letsencrypt/renewal-hooks/deploy/tilto-nginx
cat >"/etc/systemd/system/$timer.service" <<EOF
[Unit]
Description=Renew Tilto HTTPS certificate for $TILTO_HOST
After=network-online.target nginx.service

[Service]
Type=oneshot
ExecStart=/opt/tilto-certbot/bin/certbot renew --cert-name $cert --quiet
EOF

cat >"/etc/systemd/system/$timer.timer" <<EOF
[Unit]
Description=Check Tilto certificate for $TILTO_HOST twice daily

[Timer]
OnCalendar=*-*-* 00,12:00:00
RandomizedDelaySec=1h
Persistent=true

[Install]
WantedBy=timers.target
EOF
systemctl daemon-reload
systemctl enable --now "$timer.timer"
