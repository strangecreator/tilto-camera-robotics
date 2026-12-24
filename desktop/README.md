# Tilto desktop receiver

The desktop app receives a live camera and audio stream from the relay. The renderer stabilizes the picture locally.

Open **Settings → Language** for English or Russian. Choose **Save** to keep the language on this computer.
**Cancel** restores the previous language. The meeting and control codes stay in place.

## Join and pair

1. Check that **Settings → Meeting server** matches the phone website. Older meeting links supply their own server address.
2. Enter the phone’s **Meeting code** for video and audio. For arm control, also enter the **Control code** from
   [Tilto Board](../controller/README.md) on the USB computer. The phone’s **Arm board code** belongs in Tilto Board.
3. Select **Join**. To add control during a call, paste the **Control code** and choose **Pair arm**.
   Tilto checks the server and meeting ID before sending either credential to the control endpoint.
4. Check for live video and current arm readings. **Simulated** indicates a test session.
   With the person beside the arm ready, turn **Torque** on or select **Acquire** if the motors are already holding.
5. Choose **Stop** to halt and hold. **Unpair** gives up the operator slot while keeping the picture.
   **Leave** closes the call. A second operator can pair once the slot is free.

With Receiver 0.1.19 and Board 0.1.12, an active operator keeps control through delays under 1,500 ms.
After 500 ms the arm holds its position and clears the current movement. When control data resumes,
press the key again or start a new gesture. At 1,500 ms the Board requires **Acquire** again.

A video interruption still pauses motion. Select **Acquire** again after the live image and telemetry return.
If Tilto Board disconnects, ask for its new **Control code** and choose **Pair arm** in the current call.
The meeting code remains valid until the meeting ends. For connection issues see [meeting diagnostics](../docs/diagnostics.md).

Use the panel icon beside **Settings** for a larger picture. Click the icon in the upper right to bring back the controls.
Changing the layout holds the arm. You can steer again with the keyboard or mouse and use **Stop** over the video.

## Flipped phone

Turn on **Motion → Flipped phone** when the lens faces the opposite way in the clamp with the phone still upright.
With **Mouse** active, moving the mouse up aims the lens up, just like pressing **Tilt ↑**. Dragging moves the picture instead.
Tilto adjusts A/D, W/S, roll and vertical mouse and button commands for the mount.
The Tilt and Roll instruments follow the lens. Pan stays relative to the starting heading.
Shift+W/S still lifts and lowers the phone. Horizontal aiming keeps its direction because pan turns around the room’s vertical axis.

The switch starts off. The Receiver remembers it between sessions. Changing it during control sends Hold and clears held inputs.
Press a key or start a fresh drag to move again. The 3D phone and its camera cone turn together.
With Receiver 0.1.20 and Board 0.1.13, the planner uses the lens position on the selected side of the clamp.
During a pan or tilt it tries to keep that lens in place. Joint readings, direct joint controls, position
readouts and Return to start keep their physical reference.

## Auto roll correction

**Motion → Auto roll correction** starts on. As you steer, the Board tries to keep the picture upright and allows some
roll when the arm needs it to keep moving. This mode disables the Roll buttons and the **←** and **→** keys.
Turn it off to bank the camera manually and keep that angle as you move.

The Receiver saves this choice. Changing it during control sends Hold and clears held inputs. Press a key or drag
again to move. If the switch says **Update Board**, update Tilto Board on the computer connected to the arm.

## 3D view

The white model starts between **Arm** and **Motion**. The arrow beside **3D view** moves it to a separate left panel and back.
The eye button hides the view, releases its graphics resources and returns the space to the meeting.
The app remembers visibility and side across launches. A hidden view skips 3D asset loading at startup.

Drag the model to orbit. Scroll or pinch over a joint to zoom there, or use **−** and **+** for centered zoom from 0.5× to 5×.
Double-click to reset the model angle and zoom. These gestures affect only the model.

**Preview** shows the starting pose. **Live** follows the six joint angles measured by the Board.
**Simulated** identifies the software gateway. **Last pose** marks the last reading during a telemetry gap.

The gold scale shows camera height. ΔX, ΔY and ΔZ show displacement from the start in millimetres.
GAP estimates the smallest clearance above the table using the calibrated moving parts and phone dimensions.
The mint cone shows camera direction. The XYZ indicator follows your view. The grid lies on the tabletop with lines every 50 mm
and heavier lines every 200 mm. It thins out near edge-on views. The red X axis follows the mounting edge 58 mm behind the base axis.
The grid origin sits on that edge. The 32 mm tabletop thickness is a visual reference. The Board still measures height from the top surface.

The WebGL 2 renderer uses the full 103-part Variant E model from the movement demo.
It draws the arm and phone on demand. A software view draws simpler shapes from the same joint data when WebGL 2 is unavailable.
The model is stored locally with its [source notices](renderer/model/NOTICE.txt).

## Run locally

Install Node.js 24 and npm. Run these commands from `desktop/` with the adjacent `shared/` and `controller/` directories available.

```sh
npm ci
npm test
npm run smoke
npm start
```

The first launch downloads Electron. The smoke test opens three short-lived windows with an isolated profile, a temporary
update key and a loopback server. It checks update cancellation, verification, installation and the first two launches.
It uses only local resources and leaves the arm idle. On Linux, use a graphical session that supports sandboxed Chromium.
The install step copies Three.js and its license into the local renderer for offline use.
After a Board geometry change, run `node tools/arm-geometry.mjs` to refresh the joint axes and bounds.
To regenerate the meshes, run `node tools/arm-mesh.mjs <movement-html>` with a standalone movement demo containing the matching
Variant E parts. The extractor checks each part against the Board geometry. Run `npm test` to verify both assets.

For a local call, start the [relay](../server/README.md), open its phone page and paste the invitation into Tilto.
For hardware-free control tests, use the [simulated gateway](../controller/README.md).

For an end-to-end check, install Go 1.26 or later and Google Chrome, then run these commands from `desktop/`.

```sh
npm ci --prefix ../controller
npm run smoke:relay
```

The test starts a temporary local relay and a simulated gateway. Chrome sends synthetic video and audio.
Tilto checks the media stream and separate control-code flow, enables simulated torque, moves the virtual arm, stops and leaves.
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
The [Crystal emblem](build/crystal.png) has a transparent background. The build applies the green tint once,
so the browser, waiting screen and native icons use the same colors. The [wordmark](build/wordmark.svg)
uses Plus Jakarta Sans at weight 640 for TILTO and Geist at 550 for CAMERA ROBOTICS. Both lines are outlined
so the lettering stays consistent offline.

After editing the artwork or the [macOS tile](build/icon.svg), run `node tools/build-icons.mjs` from `desktop/`
with librsvg’s `rsvg-convert` on the path. Commit the generated headers, app icons and favicons together.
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

## Meeting server defaults

Set `TILTO_MEETING_SERVER` in the build environment to prefill the editable HTTPS origin.
The update directory follows that origin under `/updates/`. Set `TILTO_UPDATE_DIRECTORY` for a separate update host or path.
When moving the same relay to a new name, set `TILTO_PREVIOUS_MEETING_SERVER` to its former HTTPS origin in the signed release.
This migrates the former default once. Users can change it back. Custom servers and update directories stay as configured.
While the previous origin is included, the new default accepts control codes from either address for the same meeting.
The Receiver connects to the address of the joined meeting.
The same variables work in the desktop GitHub Actions workflow as repository variables.
The packaging step writes the validated addresses into `receiver/deployment.json` inside the signed archive.
Saved user settings override the defaults. Clearing the update directory restores the automatic path.
A portable build without these variables starts with blank addresses. The user can set them in Settings.

## Update Receiver

Leave the meeting, open **Settings** and choose **Check for updates**. When **Update** appears at the top of the panel,
select it and confirm **Install and restart**. Verify the version under **Software updates** after relaunch.

Receiver retries a timed-out check once using the same update directory. If the check keeps failing,
download the Receiver package for your system and processor from your server’s Downloads page. Quit Receiver
before replacing the app. A signed in-app update uses the same approval step on all three platforms.

## Publish an update

The receiver reads `/updates/latest.json` by default. Tilto Board uses a [separate feed](../controller/README.md#updates)
at `/updates/board/latest.json`. Keep the two manifests and archives in their respective directories.

1. Set a higher `major.minor.patch` version with `npm version patch --no-git-tag-version` and review both npm metadata files.
2. Run `npm test`. With `TILTO_SIGNING_KEY` pointing to the matching private key, run `npm run release`.
3. In `update-feed/`, copy the versioned ASAR file to the server's `TILTO_UPDATES` directory first.
   Check its size and checksum, then atomically replace `latest.json`. Keep older versioned files available for users with pending offers.
4. Check the relay address in **Settings → Meeting server**. The default feed is `/updates/` on that server.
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
