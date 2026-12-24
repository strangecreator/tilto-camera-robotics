<picture>
  <source media="(prefers-color-scheme: dark)" srcset="shared/brand/tilto-horizontal.svg">
  <img src="docs/brand/tilto-light.svg" alt="TILTO Camera Robotics" width="270" height="90">
</picture>

Tilto sends the picture and microphone from a phone mounted on a camera arm to a desktop operator.
A Linux relay forwards encoded WebRTC media. The receiver stabilizes each decoded frame locally.
A separate connection carries commands to the arm and returns measured joint positions.

```text
Phone browser ────── WebRTC ───► Linux relay ──── WebRTC ──► Tilto receiver
USB arm ◄─► Tilto Board ◄─ WSS ─► Linux relay ◄──── WSS ────► Tilto receiver
```

One phone streams video and audio to the viewers. One operator at a time can control the arm.
**Tilto Board** runs on the computer connected to the arm by USB. **Tilto Receiver** runs on the remote operator’s computer.
Receiver and Board update independently. A camera-only meeting needs just the phone and Receiver.

## Language

In Receiver and Board, open **Settings → Language** and choose **English** or **Русский**.
The interface changes immediately. **Save** keeps the selection for that app, and **Cancel** restores the previous language.

Use the globe in the header to switch between English and Russian.
On the first visit, the site uses the first supported language in the browser preferences, then falls back to English.
Your choice applies to the home page, meetings, downloads and the browser demo. Switching languages keeps the current meeting and its codes.
Copy the page address to share it in [English](https://tiltocamerarobotics.com/?lang=en) or [Russian](https://tiltocamerarobotics.com/?lang=ru).
The link sets the language for the visit. The globe saves your preference.

## Downloads

Use [Downloads](site/downloads/index.html) at `/downloads/` for the latest desktop packages and earlier releases.
Choose the operating system and processor for each computer. Both apps download directly. A private relay requires a key to start a meeting.
See [publishing downloads](deploy/README.md#desktop-downloads) for the installer store and release catalog.

## Start a meeting

| Code | Copy from | Paste into |
| --- | --- | --- |
| Meeting code | Phone | Tilto on the remote computer |
| Arm board code | Phone | Tilto Board on the USB computer |
| Control code | Tilto Board after connection | Tilto on the remote computer |

1. On the phone, open `/meetings/` in a browser with camera access. For a private relay, enter the **Server access key**
   from your administrator. Choose a camera, resolution and microphone setting. Select **Start meeting** and allow capture.
   Keep the page in the foreground.
2. Select **Copy code** beside **Meeting code** and send it privately to the remote operator.
3. At the arm, follow the [USB setup](controller/README.md#supervised-usb-operation) or choose **Arm simulator** in Tilto Board.
   Paste the phone’s **Arm board code**, check the displayed server and select **Connect**. Keep this code local.
4. In Tilto Board, select **Copy code** beside **Control code** and send it privately to the same operator.
   Keep Tilto Board open throughout the session.
5. On the remote computer, check that **Settings → Meeting server** matches the phone website. Paste the **Meeting code**
   and **Control code** in Tilto and select **Join**. To watch first, join with just the meeting code.
   Add the control code later with **Pair arm**.
6. Verify live video and six joint readings. Once the local operator is ready, turn **Torque** on or select **Acquire**
   if the motors already hold. Pairing alone leaves motion inactive.
7. Select **Stop** before leaving. **Unpair** keeps the video open. **Leave** disconnects one viewer.
   **Stop and disconnect** in Tilto Board revokes the control code. **End meeting** on the phone closes the session for everyone.

When Tilto Board reconnects, send the new control code. The receiver can use **Pair arm** in the existing meeting.
Try movement in **Arm simulator** before supervised hardware operation.

### Stabilization

Toggle **Stabilization** to compare the original and stabilized video. The defaults are 90% strength, 180 ms smoothing and
7% crop on each edge. A larger crop gives the filter more room to move. A smaller crop keeps more of the picture.
The filter estimates horizontal and vertical displacement from local image patches and suppresses short movements.
It follows sustained pans and returns toward center on low-detail frames. It does not correct rotational shake, motion blur or rolling shutter.
To compare settings on the actual device, frame a textured stationary background and compare short movements with each setting.

### Phone controls

The browser requests camera and microphone access separately. If the microphone fails, video continues.
Tap the microphone icon to mute, unmute or retry after changing permissions.
Starting with **Microphone** unchecked defers the first audio request until you tap that icon.

The middle camera button stops capture and keeps the meeting and microphone connected.
Tap it again to resume with the same lens. The right button switches between the front and rear cameras.
While the camera is off, the receiver covers the picture and pauses motion. Select **Acquire** once video is live again.

The phone requests a screen wake lock during capture and releases it when the meeting ends.
After the page returns to the foreground, it checks preview, capture and encoding for 2.5 seconds.
If every available rate is at most 2 fps, it reopens the same camera once. Tap the preview if the phone asks you to retry.

### Interrupted video

A 650 ms gap pauses motion. Sparse frames remain visible under one steady notice.
Three consecutive frames with gaps under 350 ms restore **Live**. If control was active, select **Acquire** to resume.
The [diagnostic guide](docs/diagnostics.md) explains how to compare the phone, relay, receiver, Board and USB station timelines.

### Operator controls

| Input | Effect |
| --- | --- |
| W / S, A / D | Move forward or backward and slide left or right |
| Shift + W / S | Raise or lower the camera |
| Drag on the picture | Aim the camera |
| Mouse | Capture the pointer for continuous mouse aiming. Esc releases it and stops motion |
| Left / right arrow | Roll |
| Wheel or zoom buttons | Change the local view |
| Return to start / R | Move to the calibrated meeting pose using the nearest equivalent J6 angle. The Board checks alternate routes when the direct path is blocked. |
| Joint travel | Expand the six joint readouts and controls |
| Stop | Halt movement while preserving the hold |
| Torque | Request holding torque or confirm release after someone supports the arm and phone |

Tilto Board starts with **Allow remote torque release** checked. The local operator can clear it before connecting.
If release is locked, expand **Remote torque release is locked** in Receiver for pairing instructions.

Set **Flipped phone** to match the active lens. At the start pose, leave it off for a camera facing away from the base
or turn it on for a camera facing the base. The green cone in **3D view** shows the expected direction.

The receiver uses smooth, best-effort movement at 0.1× to 1.0× speed. Drag or use a movement key to interrupt a return.
Use **Stop** or **Esc** to halt and hold.

Control starts inactive. The operator needs a live image and current telemetry. A lost connection requires explicit reacquisition.
The receiver retries a lost picture for up to 75 seconds. The phone can restore its stream in the same meeting
for up to a minute while the page remains open with camera access. Choose **Acquire** when the picture and arm readings are live again.
The arm gateway validates commands and stops on stale input. See the [hardware setup and local cutoff procedure](controller/README.md#supervised-usb-operation).

## Run a local demo

Use Go 1.26 or newer and Node.js 24 with npm. From the repository root, install the two client dependencies.

```sh
npm ci --prefix desktop
npm ci --prefix controller
```

Run each command in its own terminal from the root.

```sh
(cd server && TILTO_DEV=1 go run .)
npm start --prefix desktop
node controller/gateway.mjs --simulate
```

Open [the transmitter](http://127.0.0.1:8080/meetings/) on the same computer. Start a meeting and paste the arm board code
into the simulator’s hidden prompt. Copy the control code printed in the interactive terminal.
In the receiver, set **Meeting server** to `http://127.0.0.1:8080` and join with the phone’s meeting code and the simulator’s control code.
Check for **Simulated** before testing motion. The simulator runs entirely in memory.
For a separate phone, use a [public HTTPS deployment](deploy/README.md).

## Repository map

| Location | Responsibility |
| --- | --- |
| [site](site/) | Landing page at `/` and phone camera at `/meetings/` |
| [shared](shared/) | Invitation parsing and WebRTC negotiation |
| [server](server/README.md) | `/meetings/v1` for sessions, `/stream/v1` for media negotiation, `/control/v1` for commands and telemetry |
| [desktop](desktop/README.md) | Receiver, stabilization, platform packages and signed `/updates/` feed |
| [controller](controller/README.md) | Tilto Board, USB runtime, six-joint planner, simulator and signed `/updates/board/` feed |
| [deploy](deploy/README.md) | Linux release, systemd service, nginx and certificate renewal |

## Verify a build

```sh
node --test tests/*.test.mjs
(cd server && go vet ./... && go test -race ./...)
npm test --prefix controller
npm test --prefix desktop
npm run smoke --prefix desktop
npm run smoke:relay --prefix desktop
```

The last two commands require a graphical desktop. The relay test uses Chrome's generated camera and microphone.
The root tests measure known two-axis jitter on synthetic frames. Assess actual motion on the target phone and network separately.
See the [receiver guide](desktop/README.md) and [Tilto Board guide](controller/README.md) for private builds and their separate update feeds.
