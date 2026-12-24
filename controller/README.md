# Tilto Board

Tilto Board runs on the computer connected to the camera arm by USB-C. It checks the board and six motors,
connects to the [relay](../server/README.md) and gives the local operator a control code to share.
The phone streams video and audio independently. The [Tilto receiver](../desktop/README.md) runs on the remote computer.

Open **Settings → Language** for English or Russian. Choose **Save** to keep the language on this computer.
You can change it while connected. The operator keeps the same control code.

## Set up the USB computer

Use the package for your operating system and processor, x64 or arm64.
The package includes the USB service, Python runtime and calibration for the original **SO-101 Variant E 1.6-E** arm.
Keep these files together. For a different arm, prepare its own adapter identity, encoder references, travel envelope and clearance model.

| Platform | Install | Check before connecting |
| --- | --- | --- |
| Windows | Run `Tilto-Board-<version>-Setup.exe`. Supports x64 and arm64. | The adapter should appear as a COM port with a serial number. Install its driver if needed. |
| macOS | Extract the matching Intel or Apple silicon archive and copy `Tilto Board.app` to Applications. | Close other apps using the USB serial port. |
| Linux | Extract the matching `.tar.gz` and launch `./tilto-board` inside the extracted folder. | Use a glibc system with read and write access to the board’s `ttyACM` or `ttyUSB` device. |

## Arm simulator

1. On the phone, open `/meetings/`, select **Start meeting** and keep the page in the foreground.
2. Open Tilto Board and choose **Arm simulator** under **USB board**. This mode runs the station with simulated motors.
3. On the phone, select **Copy code** beside **Arm board code**. Paste it into Tilto Board, check the displayed server
   and select **Connect**. The app should show **Simulator connected**.
4. Send the **Meeting code** from the phone and **Control code** from Tilto Board privately to the remote operator.
   Keep the phone’s **Arm board code** on the USB computer.
5. On the receiver, check **Settings → Meeting server** against the phone website. Paste the two codes and choose **Join**.
   If already watching, paste the control code and choose **Pair arm**.
6. Verify **Simulated** and a live picture. Turn **Torque** on or select **Acquire** if already holding.
   Try A, D, W and the mouse. The instrument scales and joint readouts follow the planner while the physical arm stays still.
7. Select **Stop** on the receiver, then **Stop and disconnect** in Tilto Board.

### Auto roll correction

Receiver 0.1.16 and Board 0.1.11 add **Motion → Auto roll correction**. The planner uses the camera frame at
Reset as its level reference. It spends available joint travel on roll correction during steering. At the edge
of reach it can accept a small bank to continue moving. It checks each new path against joint speed, travel
and clearance limits. The correction fades when the lens points nearly straight up or down.

Run `node tools/horizon-check.mjs` from this directory to compare both modes offline. The test drives the
simulated Board through camera-relative movement, sustained pans, reversals, combined controls and target positions.
The position test allows 10 mm of lens error and reports separately which targets need a brief tilt to change the framing.

To build the standalone simulator from the original SO101 export, run
`node tools/movement.mjs original.html updated.html`. Use a new destination file. The tool verifies the original
export and copies the roll correction function from the Board solver.

## Supervised USB operation

Keep a local operator beside the arm with a physical power cutoff, a clear work area and support for the links and phone.
Network Stop depends on communication and station power.

1. Close other apps using the USB board. Connect the matched arm to the computer with a USB data cable and check motor power.
   Open Tilto Board and select the board under **USB board**. Use **Refresh USB ports** if you connected it after opening the app.
   A missing, different or ambiguous adapter serial number leaves that port disabled.
2. Paste the **Arm board code** from the live phone meeting. Check the displayed server and confirm who will operate the arm.
   **Allow remote torque release** starts checked when Tilto Board opens. Clear it to keep release local. The choice stays
   in effect across reconnects until you change it or quit the app. To change it, disconnect and pair again.
   The operator must confirm that someone is supporting the arm and phone before releasing torque.
3. Select **Connect**. The local station checks the adapter and six motors before the relay issues the **Control code**.
   Use **Copy code** and share it with the operator along with the phone’s **Meeting code**. Leave Tilto Board open.
4. The operator joins with both codes, verifies the live image and six joint readings, then turns **Torque** on
   or selects **Acquire** if the joints already hold. The station must confirm all six holds before motion.
   Tilto Board shows the operator status and **Motors holding** count.
5. Select **Stop** on the receiver before leaving. The local operator can choose **Stop and disconnect** at any time.
   The servos can continue holding. Support the arm before releasing torque.

**Unpair** on the receiver leaves the meeting open and frees the operator slot. Anyone with both codes can
rejoin while the board stays connected. Disconnecting Tilto Board revokes that code and closes the remote control connection.
To resume, reconnect using the phone’s **Arm board code** and send the new **Control code**.
**End meeting** on the phone closes all connections.

Starting with Board 0.1.9, **Connect** sends command timing, validated control input and motor feedback
to the meeting server. **Open logs** shows the originals on the USB computer. The [diagnostic guide](../docs/diagnostics.md#tilto-board)
covers USB checks, pairing events, commands and sensor readings.

## Updates

Tilto Board checks for updates on launch and every six hours. Choose **Check for updates** for an immediate check.
The default feed is `/updates/board/` on the server configured for the current release.
Installing a signed update picks up its new default automatically. A custom directory saved in **Settings → Update directory**
takes precedence across releases. Each meeting uses the server in its own arm board code.
Installation requires an idle board. After **Stop and disconnect**, choose **Update**, review the offered version
and confirm **Update and restart**.

The signed board ASAR contains the interface and gateway. The USB runtime, arm calibration, native launcher and trust key
stay in the platform package. To change those components, distribute a fresh matched package.

For a release, set `TILTO_MEETING_SERVER`. An explicit HTTPS directory in `TILTO_BOARD_UPDATE_DIRECTORY` overrides the derived feed.
Set `TILTO_SIGNING_KEY` to the private key matching [the bundled public key](../desktop/shell/publisher.pub).
From `controller/`, bump the version and run `npm run release`. Copy the versioned ASAR from `.private/feed/`
to the board update directory first, then replace `latest.json` atomically. Keep the receiver feed separate.

## Development

The command-line simulator runs on Windows, Linux and macOS with Node.js 22.12 or newer.
From `controller/`, run the following in an interactive terminal.

```sh
npm ci
npm test
node gateway.mjs --simulate
```

Start a meeting and paste its **Arm board code** at the hidden prompt. The CLI prints the private **Control code**
only to an interactive terminal. A parent Node process with an IPC channel receives the grant through IPC instead.
For unattended tests, supply the board code through `TILTO_BOARD_CODE` in the process environment.
Legacy device links work through `TILTO_DEVICE_URL` or the prompt. Press Ctrl+C to stop the gateway.

Each CLI launch selects exactly one mode. `STATION` is the HTTP loopback origin with explicit port from an existing
local 1.6-E station. The packaged app starts its own service.

| Command | Device |
| --- | --- |
| `node gateway.mjs --simulate` | In-memory planner and simulated motors |
| `node gateway.mjs --preview "$STATION"` | Local station in test mode with a mock bus |
| `node gateway.mjs --station "$STATION" --allow-motion` | Local USB station with explicit motion permission |

Add `--allow-release` to the USB command to delegate torque release for that session.
The gateway reads the six reference offsets from the local movement page and uses the station’s current command envelope.
The station retains its encoder configuration, thermal and communication checks, ownership and per-write travel checks.
The gateway and receiver exchange angles in degrees and distances in millimetres. Board diagnostics also send raw encoder counts to the meeting server.

To run Tilto Board from source, install the adjacent receiver dependencies with `npm ci --prefix ../desktop`.
Prepare the [private runtime](runtime/README.md) for your platform, then run `npm start` from `controller/`.
The standalone CLI simulator above works without the station archive.

With the matching private runtime available, run `npm run bundle` and `npm run smoke` from `controller/`.
The test uses the real Board window, a temporary profile, an isolated publisher key, loopback servers and the simulated bus.
It exercises pairing, credential exclusion from logs, update cancellation, refusal to install while connected,
approved installation and startup of the signed test release. For a production package, use `npm run release` before packaging.

### Platform packages

The packaging script runs on macOS and checks the signed Board archive against the release manifest.
Prepare the private runtimes for all selected targets, configure the [release variables](#updates), then run these
commands from `controller/` for the Windows installer.

```sh
python3 -B runtime/prepare.py "$STATION_ARCHIVE" --target win32-x64 --target win32-arm64
npm run release
npm run package -- win
```

Other packaging targets are `mac-x64`, `mac-arm64`, `linux-x64` and `linux-arm64`. With every runtime prepared,
run `npm run package` to produce all five packages and `SHA256SUMS` under `dist/Tilto-Board-<version>/`.
The Windows installer is unsigned and the macOS packages use ad hoc signing. The signed update archive has
its own verification key. Each package checks the connected adapter against the fingerprint in its hardware profile.
The current profile supports the calibrated arm only. Publish the release from its own [Board directory](../deploy/README.md#desktop-downloads).

Board 0.1.13 corrects the J5 direction in both conversions from the bundled 1.6 station. The calibrated upright reference
is 2,044 counts. Model roll is `(counts - 2044) × 360 / 4096` degrees. This correction leaves the motor registers, J6
reference and travel limits unchanged. **Flipped phone** changes the active lens direction independently of J5.

## Device protocol, version 1

The phone generates `tilto1.<origin>.<id>.<deviceToken>`. The origin is a canonical HTTPS origin including any custom port,
encoded as unpadded base64url. HTTP loopback works for local tests. The meeting ID is 12 characters and each token is 43 characters.

1. Connect the board to `wss://<server>/control/v1/<id>/device` and send `{"type":"auth","token":"<deviceToken>"}`.
2. The relay sends `{"type":"paired","token":"<operatorToken>"}` privately to the board before its first presence message.
   The board app constructs `tilto-control1.<origin>.<id>.<operatorToken>` for the remote operator.
3. The receiver obtains `<id>.<viewToken>` from the phone. It checks the control code’s origin and meeting ID,
   connects to the matching `/operator` endpoint and sends `{"type":"auth","token":"<operatorToken>","viewToken":"<viewToken>"}`.
4. The relay sends `{"type":"presence","online":true}` when both peers are present and the camera sends video.
   Offline presence stops movement and invalidates queued commands. See the [relay protocol](../server/README.md#control)
   for the reconnect and revocation rules.

Send a state about every 50 ms while the operator is present. The following values illustrate the wire format.

```json
{
  "type": "state", "tick": 152, "simulated": true, "online": true, "active": true,
  "torque": true, "engaged": 6, "canRelease": true, "moving": false, "marked": false,
  "status": "In control", "joints": [0,-21,-39,60,0,0], "target": [0,-21,-39,60,0,0],
  "limits": [[-105,105],[-104,98],[-80,100],[-98,86],[-90,90],[null,null]],
  "pan": 0, "tilt": 0, "roll": 0, "levelHorizon": true, "height": 330, "delta": [0,0,0]
}
```

The optional boolean `levelHorizon` in state advertises support and reports the planner's mode. Receiver sends
the selected value on input packets. True disables manual roll keys. Omitting the field preserves the original
behavior for older Receivers. Input diagnostics store this boolean as `mode` on the relay.

Receiver 0.1.20 also sends `flippedPhone` on each input. A missing flag means the standard mounting.
Receiver maps the control directions. Board 0.1.13 uses the flag to locate the active lens for steering.
Both mounts share the same joint limits, clearance geometry, position reference and return paths.

`active` grants operator input. `engaged` counts holding motors, and `torque` is true when all six hold. The arrays follow joint order J1 to J6. Measured `joints` are distinct from the current planner `target`. The HUD uses the kinematic lens pose. Angles are degrees and height is in millimetres. `delta` gives right, forward and up from Reset in millimetres. The simulator represents unrestricted J6 travel as null endpoints. The physical station reports the signed travel available on its hardware.

The operator sends an input every 50 ms including periods at rest. Each input echoes the latest device tick and increments `seq`.

```json
{
  "type": "input", "seq": 25, "tick": 152, "keys": ["KeyW"], "dx": 0, "dy": 0,
  "look": false, "flippedPhone": false, "speed": 1, "smooth": true, "path": "best", "action": "", "joint": null
}
```

- `KeyW` and `KeyS` travel along the camera view. Either shift key changes these to lift. `KeyA` and `KeyD` slide. `ArrowLeft` and `ArrowRight` roll. The on-screen buttons can also send `PanLeft`, `PanRight`, `TiltUp` and `TiltDown`.
- Mouse deltas accumulate in pixels between packets after local zoom and sensitivity scaling. `look` selects pointer capture. Set `speed` from 0.1 to 1.0. The gateway clamps legacy speeds up to 1.5 at 1.0 and always uses smooth response and best-effort planning.
- A one-shot command uses empty keys and zero deltas. Send `acquire`, `release`, `stop`, `hold` or `reset` in `action`. A slider uses `joint: [zeroBasedIndex, targetDegrees]` with an empty action.
- Hold cancels the current move and retains control. Stop also relinquishes control.
- Return to start (`reset`) selects the nearest equivalent J6 angle within travel. If the direct path is blocked, the Board tries centering J5 or moving the shoulder, elbow or wrist first. It checks every leg before starting and every step during motion. Between legs, it waits up to two seconds for fresh, settled motor readings and checks the next leg from the measured pose. Repeated clicks preserve the pending checks.
- The protocol still accepts legacy `mark`, `glide` and `turn` commands. Glide chooses the nearest equivalent J6 angle for a stored pose. Turn follows the requested signed arc in degrees, positive to the right.
- The gateway rejects replayed sequence numbers and inputs based on ticks aged 500 ms or more. Stop takes priority.
- During active control, 500 ms without a fresh echoed tick cancels motion and sets `inputHeld` while keeping `active` true.
  The Receiver clears pending gestures and sends a neutral heartbeat using a tick issued after the hold.
  Fresh steering then works without another Acquire. The deadline for this recovery is 1,500 ms from the last accepted tick's issue time.
- At the deadline the Board revokes control. Stop, peer loss and disconnect still revoke it immediately.
  Pending acquisition keeps its 500 ms deadline. Local station feedback expires after 400 ms.

## Geometry

The planner and reduced collision geometry derive from the project's Meeting Camera 1.6-E assembly. The underlying [SO-ARM100 geometry](https://github.com/TheRobotStudio/SO-ARM100/tree/141aea7bcac2744d92998e30268c413202a56f96) by TheRobotStudio is covered by the [included Apache 2.0 license](LICENSE-original-SO-ARM100.txt). The geometry here represents the project-specific wrist, phone mount and clearance samples. The model approximates rigid parts and excludes loose cables and objects on the table.
