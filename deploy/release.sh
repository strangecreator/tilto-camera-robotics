#!/usr/bin/env bash
# Build outside the VPS so the small host only runs the relay and HTTPS proxy.
set -euo pipefail

cd "$(dirname "$0")/.."
dest=${1:-dist/tilto-linux.tar.gz}
mkdir -p "$(dirname "$dest")"
stage=$(mktemp -d)
trap 'rm -rf "$stage"' EXIT

(cd server && CGO_ENABLED=0 GOOS=linux GOARCH="${TILTO_ARCH:-amd64}" go build -trimpath -ldflags="-s -w" -o "$stage/tilto-relay" .)
cp deploy/{install.sh,https.sh,archive-logs.sh,tilto.service,tilto-archive.service,tilto-archive.timer} "$stage/"
cp -r site shared "$stage/"
tar_flags=()
if [[ "$(uname -s)" == Darwin ]]; then
    tar_flags=(--no-xattrs --no-mac-metadata)
fi

COPYFILE_DISABLE=1 tar ${tar_flags[@]+"${tar_flags[@]}"} -C "$stage" --exclude=.DS_Store -czf "$dest" .
echo "Relay release saved to $dest"
