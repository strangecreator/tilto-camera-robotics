#!/usr/bin/env bash
# Save only this service's journal. Advance the cursor after the archive is committed.
set -euo pipefail
umask 077
cd "${LOGS_DIRECTORY:?systemd log directory missing}"
work=$(mktemp -d .pending-XXXXXXXX)
trap 'rm -rf "$work"' EXIT
if [[ -f cursor ]]; then cp cursor "$work/cursor"; fi

journalctl --unit=tilto.service --no-pager -o cat --cursor-file="$work/cursor" | gzip -3 >"$work/events.gz"
gzip -t "$work/events.gz"
if [[ $(stat -c %s "$work/events.gz") -gt 20 ]]; then
    mv "$work/events.gz" "tilto-$(date -u +%Y%m%dT%H%M%S%NZ).log.gz"
fi
if [[ -s "$work/cursor" ]]; then mv "$work/cursor" cursor; fi

# Keep the newest archives within the disk budget, independent of system journal rotation.
total=0
while read -r name size; do
    total=$((total + size))
    if ((total > ${TILTO_ARCHIVE_BYTES:-2147483648})); then rm -- "$name"; fi
done < <(find . -maxdepth 1 -type f -name 'tilto-*.log.gz' -printf '%f %s\n' | LC_ALL=C sort -r)
