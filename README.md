<picture>
  <source media="(prefers-color-scheme: dark)" srcset="shared/brand/tilto-horizontal.svg">
  <img src="docs/brand/tilto-light.svg" alt="TILTO Camera Robotics" width="270" height="90">
</picture>

Tilto sends the picture and microphone from a phone mounted on a camera arm to a desktop operator.
A Linux relay forwards encoded WebRTC media. The receiver stabilizes each decoded frame locally.
A separate connection carries commands to the arm and returns measured joint positions.

```text
Phone browser ──── WebRTC ────► Linux relay ──── WebRTC ──► Tilto desktop
Arm gateway ◄────── WSS ─────► Linux relay ◄────── WSS ──► Tilto desktop
```

One phone publishes per meeting. The meeting code gives the operator the picture, audio and access to a paired arm.
Video and audio flow from the phone to the viewers. There is no return audio, recording or Zoom account dependency.
The current USB gateway runs alongside the calibrated Mac station. The device protocol is ready for a Wi-Fi controller implementation.

## Start a meeting

1. Open `/meetings/` on the phone in a browser with camera access. For a private relay, enter the **Server access key**
   from your administrator. Choose a camera, resolution and microphone setting. Select **Start meeting** and allow capture.
   Keep the page in the foreground.
2. Select **Copy code** beside **Meeting code**. Send this code privately to the operator.
3. In Tilto on macOS, Windows or Linux, paste the code and select **Join**. The **Meeting server** in Settings
   must match the phone website. Older invitations with the server address still work.
4. To add control, use **Copy code** beside **Arm board code**. Paste it into the
   [device gateway](controller/README.md) prompt. This code includes the relay address. The camera works independently of pairing.
5. On the receiver, toggle **Stabilization** to compare the original and stabilized video. The defaults are 90% strength, 180 ms smoothing and
   7% crop on each edge. A larger crop gives the filter more room to move. A smaller crop keeps more of the picture.
6. Stop movement before leaving. **Leave** disconnects one viewer. **End meeting** on the phone ends the session for everyone.

The filter estimates horizontal and vertical displacement from local image patches and suppresses short movements.
It follows sustained pans and returns toward center on low-detail frames. It does not correct rotational shake, motion blur or rolling shutter.
To compare settings on the actual device, frame a textured stationary background and compare short movements with each setting.
For a first camera test the phone alone is enough. Perform motion checks with a simulator before supervised hardware operation.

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
The [diagnostic guide](docs/diagnostics.md) explains how to compare the phone, relay and receiver timelines.

### Operator controls

| Input | Effect |
| --- | --- |
| W / S, A / D | Move forward or backward and slide left or right |
| Shift + W / S | Raise or lower the camera |
| Drag on the picture | Aim the camera |
| Look | Capture the pointer for continuous mouse aiming. Esc releases it and stops motion |
| Left / right arrow | Roll |
| Wheel or zoom buttons | Change the local view |
| Return to start / R | Move to the calibrated meeting pose using the nearest equivalent J6 angle |
| Joint travel | Expand the six joint readouts and controls |
| Stop | Halt movement while preserving the hold |
| Torque | Request holding torque or release it when enabled by the local gateway |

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

Open [the transmitter](http://127.0.0.1:8080/meetings/) on the same computer. Paste the arm board code into the simulator terminal.
In the desktop app, set **Meeting server** to `http://127.0.0.1:8080` and join with the meeting code. The simulator uses no USB connection.
For a separate phone, use a [public HTTPS deployment](deploy/README.md).

## Repository map

| Location | Responsibility |
| --- | --- |
| [site](site/) | Landing page at `/` and phone camera at `/meetings/` |
| [shared](shared/) | Invitation parsing and WebRTC negotiation |
| [server](server/README.md) | `/meetings/v1` for sessions, `/stream/v1` for media negotiation, `/control/v1` for commands and telemetry |
| [desktop](desktop/README.md) | Receiver, stabilization, platform packages and signed `/updates/` feed |
| [controller](controller/README.md) | Six-joint planner, simulator, device protocol and USB station adapter |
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
The [desktop guide](desktop/README.md) covers installers, build signing and the update feed.
