# Tilto desktop receiver

The desktop app receives a live camera and audio stream from the relay. The renderer stabilizes the picture locally.
An operator invite can also connect to the arm gateway. A meeting link can connect directly, without configuring a default address.

## Run locally

Install Node.js 24 and npm. Run these commands from `desktop/` with the adjacent `shared/` directory available.

```sh
npm ci
npm test
npm run smoke
npm start
```

The first launch downloads Electron. The smoke test opens three short-lived windows with an isolated profile, a temporary
update key and a loopback server. It checks update cancellation, verification, installation and the first two launches.
It uses only local resources and leaves the arm idle. On Linux, use a graphical session that supports sandboxed Chromium.
For a local call, start the [relay](../server/README.md), open its phone page and paste the invitation into Tilto.
For hardware-free control tests, use the [simulated gateway](../controller/README.md).

For an end-to-end check, install Go 1.26 or later and Google Chrome, then run these commands from `desktop/`.

```sh
npm ci --prefix ../controller
npm run smoke:relay
```

The test starts a temporary local relay and a simulated gateway. Chrome sends synthetic video and audio.
Tilto verifies that video frames and audio samples arrive, enables simulated torque, moves the virtual arm, stops and leaves.
Set `TILTO_TEST_BINARY` to an extracted Tilto executable to test a specific build in an isolated profile.

The desktop process loads local assets from `tilto://app/receiver/` and `tilto://app/shared/`.
Camera capture belongs to the transmitter. The receiver runs in an isolated renderer with Node.js access disabled.
Only signed update checks and user-approved installation cross the preload bridge.
Use a trusted HTTPS relay or an HTTP loopback address for development.

## Build the app

Run the appropriate command on each target platform. Outputs appear in `dist/`.

| Platform | Command | Package |
| --- | --- | --- |
| macOS, Apple silicon | `npm run package -- --mac zip --arm64` | ZIP containing Tilto.app |
| macOS, Intel | `npm run package -- --mac zip --x64` | ZIP containing Tilto.app |
| Windows x64 | `npm run package -- --win nsis --x64` | Per-user installer |
| Linux x64 | `npm run package -- --linux AppImage --x64` | AppImage |

The [desktop workflow](../.github/workflows/receiver.yml) builds on matching operating systems. Run **Desktop receiver**
from GitHub Actions, create a `desktop-v*` tag, or open a pull request that changes the desktop or shared code.
The workflow saves build artifacts for download and leaves deployment to the release owner.

To make portable copies, use `--win zip --x64` or `--linux tar.gz --x64` instead of the corresponding installer target.
Extract the entire archive and start `Tilto.exe` or `./tilto-receiver`. Keep the executable and bundled resources together.
For macOS, extract the app and copy it to Applications.

Builds use an ad hoc macOS signature and an unsigned Windows executable for internal testing.
For public deployment, configure Developer ID signing, hardened runtime and notarization on macOS, and Authenticode signing on Windows.
Use protected release jobs for those identities. The update signing key below is independent of operating system signatures.

## Brand assets

The website and the receiver use the same [TILTO artwork](../shared/brand/).
The horizontal and square vectors use the Lagoon geometry with the interface palette.
Both the hexagon and the CAMERA ROBOTICS line use the mint accent `#99EFD5`.
The arm uses `#0D1918` and the wordmark uses `#F0F5EF`. The light variant in the repository header uses a darker subtitle.
The Crystal artwork appears only while the camera is idle, with a green tint applied in CSS.

After changing the square vector or the [macOS tile](build/icon.svg), run `node tools/build-icons.mjs` from `desktop/`
with librsvg’s `rsvg-convert` on the path. Commit the generated PNGs alongside the vectors.
Signed updates refresh the interface. Rebuild the platform packages to replace an installed launcher icon.

## Set up the publisher

Each desktop package includes a public Ed25519 verification key in `shell/publisher.pub`.
The repository contains only the public half of the pilot key. For a new publisher, generate keys **before** distributing installers.

```sh
# Point TILTO_SIGNING_KEY at a new private file outside the repository and web root.
npm run keygen -- "$TILTO_SIGNING_KEY"
```

This creates the private key and replaces the local public key. Back up the private key in a secret store.
Commit the public key and rebuild all installers. Existing installs only trust the key they shipped with.
A key change requires distributing a fresh installer.

## Publish an update

1. Set a higher `major.minor.patch` version with `npm version patch --no-git-tag-version` and review both npm metadata files.
2. Run `npm test`. With `TILTO_SIGNING_KEY` pointing to the matching private key, run `npm run release`.
3. In `update-feed/`, copy the versioned ASAR file to the server's `TILTO_UPDATES` directory first.
   Check its size and checksum, then atomically replace `latest.json`. Keep older versioned files available for users with pending offers.
4. Save the relay address in **Settings → Meeting server**. The default feed is `/updates/` on that server.
   To publish updates separately, enter the full HTTPS directory under **Update directory**. A pasted invitation never selects a feed.
5. On a receiver running the previous build, check for updates. Confirm that **Update** appears. Cancel once and verify the app keeps running.
   End the call, choose **Update**, then **Install and restart**. Verify the new version under Settings after relaunch.

Checking only fetches `latest.json`. It validates the release identifier, runtime, version, byte count and SHA-256 digest
against a signed manifest. After approval, the shell downloads the matching receiver archive, verifies its bytes and stages the update.
On launch, it checks the signature and archive again, then marks the update active when the receiver finishes loading.
A failed launch before that point falls back to the last active or bundled version on the following start.

The update covers **all receiver and shared web assets**, including stabilization, controls and meeting logic.
The native launcher, its trust key and the Electron runtime ship in platform installers.
For a change requiring a new installer, increment `RUNTIME` in `shell/updates.cjs` and publish matching native packages.
Older shells will then report that an installer is required.
