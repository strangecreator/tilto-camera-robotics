# Deploy the relay

Use a dedicated Ubuntu 24.04 host with systemd, a public IPv4 address and SSH access.
A two-core VPS with 2 GB of RAM is a reasonable starting point for a single camera and operator.
The server forwards encoded packets. At 3 Mbps video plus 64 kbps audio, one viewer uses approximately
`(3.064 × 3600) / 8 / 1000 = 1.38 GB` per hour in each direction before transport overhead.
Measure packet loss and delay on the intended networks before increasing the meeting limits.

| Port | Purpose |
| --- | --- |
| TCP 80 | ACME HTTP challenge and HTTPS redirect |
| TCP 443 | Site, meeting API, WebSocket control and signed releases |
| UDP 50000 | WebRTC media |
| TCP 50000 | WebRTC ICE-TCP fallback |
| TCP 8080 on loopback | Private HTTP service behind nginx |

Allow the public ports at the provider and host firewalls. Keep SSH available for administration.
Networks limited to HTTP proxies may require an additional TURN relay.

## First release

Use Bash and Go 1.26 or newer. From the repository root, build a release for Linux x86-64.
For an ARM64 server set `TILTO_ARCH=arm64` first. Set `REMOTE` to the SSH host alias or login.

```sh
bash deploy/release.sh
scp dist/tilto-linux.tar.gz "$REMOTE:tilto-linux.tar.gz"
ssh "$REMOTE"
```

On the server set `IP` to the public IPv4 address. For a registered hostname, point the DNS A record to that address
and set `HOST` to the name. For an IP deployment leave `HOST` empty.
Review the [Let's Encrypt subscriber agreement](https://letsencrypt.org/repository/) before accepting it.
The installer uses an isolated Certbot environment. The IP and DNS name have separate nginx sites and certificates
called `tilto` and `tilto-name` respectively. Installing the name leaves the IP site running for existing clients.
Run these commands in the directory containing the uploaded archive.

```sh
set -eu
: "${IP:?Set IP to your public IPv4 address}"
work=$(mktemp -d)
tar -xzf tilto-linux.tar.gz -C "$work"
sudo env TILTO_HOST="${HOST:-$IP}" TILTO_AGREE_TOS=yes bash "$work/https.sh"
sudo env TILTO_PUBLIC_IP="$IP" bash "$work/install.sh"
curl -fsS "https://${HOST:-$IP}/healthz"
sudo systemctl is-active nginx tilto "tilto-acme${HOST:+-name}.timer"
```

The relay service runs under a dynamic user. Its first installation generates a random meeting creator key
in `/etc/tilto/relay.env`, readable by root. Use a private terminal to retrieve the value of `TILTO_CREATOR_KEY`.
On a camera phone, enter it under **Server access key** on `/meetings/`.
A private setup QR may encode `https://<host>/meetings/#create=<key>`. Generate it locally and protect it like the key.
The phone clears the fragment after filling the field. The meeting code and arm board code use separate per-meeting credentials.
Keep the creator key out of chat, Git, screenshots, meeting invitations and public downloads.

For a new installation, check that an anonymous meeting creation request returns HTTP 401.

```sh
curl -sS -o /dev/null -w '%{http_code}\n' -X POST "https://${HOST:-$IP}/meetings/v1" -d '{}'
sudo systemctl list-timers 'tilto-acme*.timer'
sudo /opt/tilto-certbot/bin/certbot renew --cert-name "tilto${HOST:+-name}" --dry-run
```

The timer checks twice daily and reloads nginx after certificate renewal. Keep TCP 80 available.
Monitor the certificate expiry and `journalctl -u 'tilto-acme*.service'`. The IP certificate uses a short lifetime.

## Updates and recovery

For a relay upgrade, schedule a quiet period. Restarting the process ends all active meetings.
Build and upload a new archive, extract it into a fresh directory, and run `sudo bash "$work/install.sh"` there.
The installer preserves the environment and update feed. It switches `/opt/tilto/current` to the new release and checks local readiness.
If readiness fails, it restores the previous link when available. Inspect `journalctl -u tilto.service` and review any service configuration changes.
To manually roll back, point `/opt/tilto/current` to the selected prior release in `/opt/tilto/releases/` and restart `tilto.service`.

To migrate from an IP to a domain, set the DNS A record and repeat just the HTTPS step with the new `HOST`.
Verify both addresses with `/healthz` and both update feeds. Generate a new private setup link for the phone.
Keep `TILTO_PUBLIC_IP` set to the numeric media server address. The two sites proxy to the same relay without redirecting HTTPS.

Build both apps with `TILTO_MEETING_SERVER="https://$HOST"`. For Receiver also set `TILTO_PREVIOUS_MEETING_SERVER="https://$IP"`
while supporting upgrades from the previous address. This allows older phone pages to keep issuing codes for the same relay.
Board connects to the server supplied by the phone. Either address delivers the same signed updates.

To rotate the creator key, replace the value in `/etc/tilto/relay.env` with a fresh random secret and restart `tilto.service`.
Other relay options are documented in the [server guide](../server/README.md).
The default install allows four rooms and four viewers per room. Measure sustained throughput before relying on that capacity.

Place signed receiver releases in `/opt/tilto/updates/`, archive first and manifest last. The [desktop guide](../desktop/README.md)
describes the signing process. The private signing key stays on the release workstation. The app verifies the feed using its bundled public key.

## Desktop downloads

The home page links to `/downloads/`. Receiver and Board have independent version histories in
`site/downloads/releases.json`. Give each release its own directory containing its installers and `SHA256SUMS`.

| App | Directory | Add releases with Node.js 24 from the repository root |
|---|---|---|
| Tilto Receiver | `$OUTPUTS/Tilto-<version>/` | `node scripts/downloads.mjs "$OUTPUTS" receiver` |
| Tilto Board | `$OUTPUTS/Tilto-Board-<version>/` | `node scripts/downloads.mjs "$OUTPUTS" board` |

Each command preserves both apps’ history. Give app changes a new version.
Run `node --test tests/downloads.test.mjs` to check the catalog generator.

Board installers come only from standalone release directories. The generator skips private originals in
`$OUTPUTS/Tilto-<version>/Board/`. Board 0.1.8 uses the second packaging revision for all five installers,
such as `Tilto-Board-0.1.8-r2-Setup.exe`. The app version stays 0.1.8. Store only one packaging revision in each directory.
Use standard filenames such as `Tilto-Board-0.1.9-Setup.exe` for new releases.

To rebuild both histories from scratch, run `node scripts/downloads.mjs "$OUTPUTS"` with the full release archive.
Receiver 0.1.1 and 0.1.9 through 0.1.13 shipped through the in-app updater. For a full rebuild, keep these versioned ASAR files in
`desktop/update-feed/` or restore them from `/updates/`. The generator verifies each file against the published digest.

The catalog generator checks the bytes against the checksum files. Upload the listed installers into a private
staging directory on the VPS. Preserve their exact filenames under `receiver/` and `board/` and verify their hashes on the server.
Install them under `/opt/tilto/downloads/` before publishing the new catalog. Use owner `root`, group `tilto-downloads`,
mode 0750 for the directories and 0640 for files. Stage new files before renaming them into place to keep partial downloads offline.
Keep this directory separate from the public site, shared assets and updater feed. Use `TILTO_DOWNLOADS` in the service
environment to change its location.

Receiver and Board packages are public and support resumable downloads. The server access key protects meeting creation.
The relay checks the current catalog on every download. Replace `releases.json` atomically to publish or retire installers.
Keep retired packages outside the download directories.
Verify that anonymous GET and HEAD requests work for both products and that anonymous meeting creation returns HTTP 401.

## Diagnostic archive

Installation starts the hourly `tilto-archive.timer` and runs it once to preserve existing service logs.
See [meeting diagnostics](../docs/diagnostics.md) for retention, local exports and the timeline command.
