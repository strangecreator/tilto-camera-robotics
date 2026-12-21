# Tilto arm controller

The gateway joins one meeting as the device. It converts operator input into coordinated six-joint motion and sends telemetry back to the receiver. Video and audio travel separately through the [relay](../server/README.md).

The standalone simulator runs with Node.js 22.12 or newer on Windows, Linux or macOS. The USB adapter uses the existing calibrated **SO-101 Variant E 1.6-E Mac station** on the arm side. A future board can implement the same device protocol. This repository includes the gateway and simulator. Hardware operation also needs the matched station and arm.

## Try a meeting without hardware

1. Install Node.js with npm. From this `controller` folder, run the three commands below. Tests use memory and loopback sockets.
2. On the meeting page, start the camera. Select **Copy code** beside **Arm board code**. Paste the private code into the waiting
   terminal and press Enter. Input stays hidden. Use HTTPS for a deployed server, or HTTP on loopback for a same-machine test.
3. Select **Copy code** beside **Meeting code** and give that code to the operator. Paste it in Tilto and join. A **Simulated**
   label identifies synthetic telemetry. Once the live picture appears, enable torque and try A, D, W and the mouse. The
   instrument scales and joint readouts follow the planner. The physical phone stays still.
4. Press **Stop** to halt. A second operator can take over when the first leaves. End the meeting or press Ctrl+C in the gateway terminal to disconnect.

```sh
npm ci
npm test
node gateway.mjs --simulate
```

Use your supervisor's secret storage to set `TILTO_BOARD_CODE` for unattended tests. The gateway also accepts older device links at the hidden prompt or through `TILTO_DEVICE_URL`.

The board code authenticates the arm gateway. Give the remote operator the meeting code. The two credentials grant different roles and expire when the meeting ends.

## Private Mac bundle

Use the original `SO101-Meeting-Mac-v1.6-E.zip` for the calibrated arm. The developer package is a different archive. If you
already have `Tilto-arm-Mac-0.1.6.zip`, unpack it on the arm-side Mac and skip the export.

From this repository's `controller` folder, use Python 3.9 or newer and point `ARCHIVE` at the original file.

```sh
python3 export_station.py "$ARCHIVE"
```

The exporter checks the release digest and copies only the matched Mac station and gateway into `.private/Tilto-arm-Mac.zip`. Share this archive privately with the colleague operating this arm. It contains hardware references, interpreter binaries and station source. Keep it outside public downloads and version control.

On the arm-side Mac, open two terminals in the unpacked `Tilto-arm-Mac` folder. First test the station's memory-only bus. The first terminal runs the station.

```sh
cd station
./Preview.command --no-browser
```

In the second terminal, install the gateway, verify the tests, then enter the loopback URL printed by the first terminal.

```sh
cd controller
npm ci
npm test
read -r STATION
node gateway.mjs --preview "$STATION"
```

Paste the private board code at the hidden prompt. Use the same meeting workflow as the standalone simulator. Preview checks the
station mode before opening a control socket. Use Ctrl+C in the gateway and then in the station to exit.

## Supervised USB operation

Use the matched Variant E arm and its own calibrated station. A different assembly requires its own reference pose, encoder mapping, travel envelope and clearance verification. Keep a local operator with a physical power cutoff, a clear work area and support for the links and phone. Network Stop depends on communication and station power.

1. Close the local movement controls and other USB clients. Start the matched, supported arm in a clear pose. In the first terminal, from `station`, run `./Start\ USB.command --no-browser`.
2. From `controller` in the second terminal, run the commands below. Enter the station URL shown in the first terminal, then the
   private board code at the hidden prompt. Confirm the trusted relay address and operator before authorizing a hardware session.
3. Verify six measured joints and the live image. The gateway starts with operator control inactive. The operator explicitly enables torque, or acquires control if the joints already hold. The station must confirm all six holds before motion. Resolve blocked poses or alarms at the arm.
4. Use **Stop** before leaving. The servos can continue holding. Disconnect the gateway with Ctrl+C. Handle torque release locally with the arm supported.

```sh
read -r STATION
node gateway.mjs --station "$STATION" --allow-motion
```

Optionally add `--allow-release` while a local operator can support the entire arm and phone for release. This delegates the torque-off command to the remote operator. Stop movement first. The desktop asks for confirmation and the gateway checks for a stationary arm.

The station retains its encoder configuration, thermal checks, communication checks, ownership and per-write travel checks. The gateway reads the six reference offsets from the local 1.6-E movement page and uses the station's current command envelope. It exchanges measured counts only with that loopback service. The relay sees operator commands and telemetry in degrees and millimetres. Changing the arm requires a new calibration.

## Device protocol, version 1

The phone generates `tilto1.<origin>.<id>.<deviceToken>`. Split on the three dots. Decode the origin as unpadded base64url to
recover the canonical server origin, including any custom port. Use the 12-character ID and 43-character device token as supplied.
Keep the entire code private. Legacy links carry the same fields as `https://<server>/meetings/<id>#device=<token>`.

Connect to `wss://<server>/control/v1/<id>/device`. The operator connects to the matching `/operator` endpoint. Each sends a first
text frame `{"type":"auth","token":"…"}` using its own role token. The relay sends `{"type":"presence","online":true}` or `false`
on connection and each peer change.

Send a state about every 50 ms while the operator is present. The following values illustrate the wire format.

```json
{
  "type": "state", "tick": 152, "simulated": true, "online": true, "active": true,
  "torque": true, "engaged": 6, "canRelease": true, "moving": false, "marked": false,
  "status": "In control", "joints": [0,-21,-39,60,0,0], "target": [0,-21,-39,60,0,0],
  "limits": [[-105,105],[-104,98],[-80,100],[-98,86],[-90,90],[null,null]],
  "pan": 0, "tilt": 0, "roll": 0, "height": 330, "delta": [0,0,0]
}
```

`active` grants operator input. `engaged` counts holding motors, and `torque` is true when all six hold. The arrays follow joint order J1 to J6. Measured `joints` are distinct from the current planner `target`. The HUD uses the kinematic lens pose. Angles are degrees and height is in millimetres. `delta` gives right, forward and up from Reset in millimetres. The simulator represents unrestricted J6 travel as null endpoints. The physical station reports the signed travel available on its hardware.

The operator sends an input every 50 ms including periods at rest. Each input echoes the latest device tick and increments `seq`.

```json
{
  "type": "input", "seq": 25, "tick": 152, "keys": ["KeyW"], "dx": 0, "dy": 0,
  "look": false, "speed": 1, "smooth": true, "path": "best", "action": "", "joint": null
}
```

- `KeyW` and `KeyS` travel along the camera view. Either shift key changes these to lift. `KeyA` and `KeyD` slide. `ArrowLeft` and `ArrowRight` roll. The on-screen buttons can also send `PanLeft`, `PanRight`, `TiltUp` and `TiltDown`.
- Mouse deltas accumulate in pixels between packets after local zoom and sensitivity scaling. `look` selects pointer capture. Set `speed` from 0.1 to 1.0. The gateway clamps legacy speeds up to 1.5 at 1.0 and always uses smooth response and best-effort planning.
- A one-shot command uses empty keys and zero deltas. Send `acquire`, `release`, `stop`, `hold` or `reset` in `action`. A slider uses `joint: [zeroBasedIndex, targetDegrees]` with an empty action.
- Hold cancels the current move and retains control. Stop also relinquishes control. Return to start (`reset`) uses the calibrated meeting pose and selects the nearest equivalent J6 angle within travel. The planner checks the complete return path before starting and checks each step as the arm moves.
- The protocol still accepts legacy `mark`, `glide` and `turn` commands. Glide chooses the nearest equivalent J6 angle for a stored pose. Turn follows the requested signed arc in degrees, positive to the right.
- The gateway rejects replayed sequence numbers and ignores ticks older than 500 ms. Stop takes priority. Expired input, peer loss or disconnect cancels motion and requires explicit reacquisition. Local station feedback also expires after 400 ms. Acquire, stop and release remain separate operations across reconnects.

## Geometry

The planner and reduced collision geometry derive from the project's Meeting Camera 1.6-E assembly. The underlying [SO-ARM100 geometry](https://github.com/TheRobotStudio/SO-ARM100/tree/141aea7bcac2744d92998e30268c413202a56f96) by TheRobotStudio is covered by the [included Apache 2.0 license](LICENSE-original-SO-ARM100.txt). The geometry here represents the project-specific wrist, phone mount and clearance samples. The model approximates rigid parts and excludes loose cables and objects on the table.
