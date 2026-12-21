# Tilto relay

One Go process serves the phone page, negotiates WebRTC, forwards encoded audio and video, and routes controller messages.
Room state lives in memory. Restarting the process ends all meetings. Use one process per public media endpoint.

## Local development

Install Go 1.26 or newer. From this directory on macOS or Linux, run

```sh
go test -race ./...
TILTO_DEV=1 go run .
```

Open [the camera](http://127.0.0.1:8080/meetings/) and [the receiver](http://127.0.0.1:8080/receiver/) on the same computer to test.
A physical phone needs a trusted HTTPS origin. Put the HTTP service behind a reverse proxy that supports WebSocket upgrades.
Keep development mode off on the public server. It exposes the browser build of the receiver and allows opaque browser origins.

The tests create disposable local rooms and use real Pion peers and generated RTP packets. They exercise late joins, microphone unmute,
a replacement viewer, loss of a publisher, role isolation and socket cleanup. They use ephemeral local ports and require no camera or arm.

## Configuration

Set environment variables before starting the process. Limit access to the environment file to the service owner.

| Variable | Default | Meaning |
| --- | --- | --- |
| `TILTO_HTTP` | `127.0.0.1:8080` | HTTP and WebSocket listen address |
| `TILTO_PUBLIC_IP` | Local interfaces | The server's public IPv4 address for ICE, even when HTTPS uses a domain |
| `TILTO_UDP_PORT` | `50000` | One UDP port shared by all media sessions |
| `TILTO_TCP_PORT` | Off | Optional passive ICE-TCP fallback. It can use the same number as the UDP port |
| `TILTO_ROOT` | `..` | Directory containing `site`, `shared` and optionally `desktop/renderer` |
| `TILTO_UPDATES` | Off | Directory of public release files and signed update manifests mounted at `/updates/` |
| `TILTO_CREATOR_KEY` | Public creation | Shared bearer credential for starting meetings. Set a random value before exposing a pilot |
| `TILTO_MAX_ROOMS` | `12` | Concurrent meeting cap, including unpublished reservations |
| `TILTO_MAX_VIEWS` | `4` | Maximum WebRTC receiver connections per room |
| `TILTO_ORIGINS` | Empty | Comma-separated additional allowed origins including scheme and port |
| `TILTO_DEV` | Off | Set to `1` for local browser development |

For a public server, use a stable IPv4 address and allow the configured media ports through both the host and provider firewalls.
Forward the same public and private media port numbers if the server is behind NAT. Only HTTP and WebSockets pass through the HTTPS proxy.
The built-in ICE-TCP option still requires reachability on its own TCP port. Networks restricted to HTTPS proxies may need TURN support.

Same-origin HTTPS and the desktop origin `tilto://app` are accepted by default. Local development allows same-origin HTTP.
Clients such as a board without a browser Origin header authenticate with a capability token. Origin checks supplement these credentials.

The relay accepts one new room per second with a burst of 12. A separate global limiter allows 30 requests per second with a burst of 60
for meeting changes, media offers and WebSocket upgrades. Diagnostics have a separate budget. Keep private keys, manifests under preparation and credentials outside
all published folders. Publish only trusted files, with no symlinks to private directories.

## Endpoints

| Route | Authorization | Purpose |
| --- | --- | --- |
| `GET /healthz` | Public | HTTP service readiness |
| `GET /meetings/` | Public | Transmitter page |
| `GET /meetings/{id}` | Public | Meeting link instructions. Invite secrets stay in the URL fragment |
| `POST /meetings/v1` | Optional creator bearer | Create room and return credentials |
| `DELETE /meetings/v1/{id}` | Publisher bearer | End meeting, close peers and invalidate credentials |
| `POST /stream/v1/{id}/publish` | Publisher bearer | Submit the camera WebRTC offer |
| `POST /stream/v1/{id}/subscribe` | Viewer bearer | Submit the receiver WebRTC offer |
| `POST /stream/v1/{id}/camera` | Publisher bearer | Set the camera state independently of the microphone |
| `GET /stream/v1/{id}/camera` | Viewer bearer | Read the publisher's camera setting |
| `POST /stream/v1/{id}/publish/diagnostics` | Publisher bearer | Report camera capture and transmission events |
| `POST /stream/v1/{id}/subscribe/diagnostics` | Viewer bearer | Report reception, decoding and display events |
| `POST /control/v1/{id}/diagnostics` | Device bearer | Send Board events and USB motor diagnostics |
| `GET /control/v1/{id}/device` | Device token | WebSocket upgrade for the controller gateway |
| `GET /control/v1/{id}/operator` | Operator token | WebSocket upgrade for the desktop operator |

Send an empty JSON object when creating a room. HTTP 201 returns `id`, `publishToken`, `viewToken` and `deviceToken`.
The ID is a 12-character base64url string. Each token is an independent 256-bit capability encoded as 43 base64url characters.
Authorization for HTTP uses `Authorization: Bearer <token>`. The phone keeps the publisher token and shows two codes.

| Code | Contents | Destination |
| --- | --- | --- |
| Meeting code | `<id>.<viewToken>` | Receiver, for video and audio |
| Arm board code | `tilto1.<origin>.<id>.<deviceToken>` | Board app on the computer connected to the arm by USB |

The board app then displays a **Control code** in the form `tilto-control1.<origin>.<id>.<operatorToken>`.
Here `<origin>` is the canonical server origin encoded as unpadded base64url. The receiver checks the origin and meeting ID before pairing.
The operator needs the meeting and control codes together. Keep the arm board code on the arm side. Ending the meeting invalidates all codes.

## Video and audio

Both browser clients offer one video track and optionally one audio track, using `sendonly` for the phone and `recvonly` for viewers.
Gather candidates first and submit a JSON session description with `type` set to `offer` and the SDP in `sdp`. The reply is an ordinary
WebRTC answer with candidates included. Both sides connect to the server. Each leg uses DTLS-SRTP. The server sees encoded media packets.
It keeps no recording. The desktop applies stabilization after decoding.

The first video packets select VP8 or H.264. The relay forwards that codec to each viewer and requests keyframes for new viewers.
Audio uses Opus. The phone reserves an audio sender even when it starts with the microphone off.
Tapping the microphone icon attaches audio to that sender and preserves the existing connection. The relay omits the
video orientation extension so the camera encodes the intended orientation in the pixels.

Send `{"off":true}` to stop forwarding video or `{"off":false}` to resume. Both camera endpoints return the current setting
in the same format. It defaults to false and persists across publisher reconnects. A pause keeps audio and WebRTC connected,
drops queued commands and sends offline presence to the gateway and operator. Control stays paused until the connected
publisher sends a video frame boundary again. The receiver must also wait for fresh decoded frames and new operator input.

Viewers can join during a pause. Once the relay knows the video codec, the same peer carries video when the camera resumes.
If the publisher reconnects with the camera off, the relay can negotiate audio first. The answer then has `a=inactive` for video.
When the camera resumes, those audio-only viewers must subscribe again to negotiate video after the first packet arrives.

HTTP 409 means the camera is already publishing or the viewer is waiting for its first video packets. A viewer can retry with a short delay.
Other failures include 401 for a missing creator key, 403 for denied access, 404 for an expired room, 429 for rate or viewer limits,
and 503 for full room capacity. Failed negotiations return 400.

One publisher can supply several viewers. At 3 Mbps video plus 64 kbps audio, one hour uses about 1.38 GB inbound and
1.38 GB outbound per viewer, before protocol overhead and retransmissions. Measure the complete path on the intended networks.

## Control

The relay handles meeting access and arm control separately. Board and Receiver follow independent release schedules and share the control protocol below.
Each socket starts with a JSON text frame within four seconds. The relay reserves one exclusive slot per role.

1. The board app connects to `/control/v1/{id}/device` and sends `{"type":"auth","token":"<deviceToken>"}`.
2. The relay replies privately on the device socket with `{"type":"paired","token":"<operatorToken>"}` followed by
   `{"type":"presence","online":false}`. The board app uses the fresh token to construct the control code.
3. The receiver connects to `/control/v1/{id}/operator` and sends `{"type":"auth","token":"<operatorToken>","viewToken":"<viewToken>"}`.
   Both credentials must match the room and the operator token must belong to the current device socket.
4. Both sides receive `{"type":"presence","online":true}` once paired and receiving video from the publisher. Until then the relay drops inputs.
   A camera interruption sends offline presence to the peers and invalidates queued commands.

The operator can reconnect with the same codes while the board stays connected. Disconnecting the device revokes its control code and
closes the operator socket. Pairing the board again produces a fresh control code. The meeting code remains valid for watching video.

| Close code | Reason | Action |
| --- | --- | --- |
| 1008 | `Invalid control credential` | Check the codes for this meeting and board session |
| 1008 | `Control role unavailable` | Disconnect the other app occupying this role before retrying |
| 1008 | `Board disconnected` | Request the new control code after the local operator reconnects the board |
| 1011 | `Camera reconnecting` | Wait for fresh video and reuse the current codes if the board stayed connected |
| 1000 | `Meeting ended` | Start a new meeting and pair the board again |

Each further frame is a JSON text object with a string `type`. The relay reserves `auth`, `paired` and `presence`.
The limit is 16 KiB per frame and 120 frames per second with a burst of 50. Frames sent without a peer are discarded.
If the outgoing queue fills or stalls for 300 ms, the affected socket closes. Control transport is independent of the media receiver.
The gateway owns command validation and the motion watchdog. The receiver should stop issuing commands when video stalls.

The relay caps incoming speed requests at 1×. Slower requests pass through as sent.
The gateway validates movement parameters again and remains responsible for stopping on stale inputs.

## Network recovery

Unconnected offers expire after 25 seconds. The relay cancels this handshake deadline once the peer connects.
If the camera temporarily loses ICE connectivity, the relay pauses control forwarding, drops queued commands and
announces offline presence to the gateway so it stops the previous motion. A fresh camera offer using the original
publisher credential can replace a disconnected or failed publication. A second offer while the first is healthy returns 409.

When a publisher closes or is replaced, its viewers and operator disconnect. The gateway remains paired during a two-minute
reconnection window. The same room tokens work for the camera, operator and viewers. While waiting for the camera to
reconnect and send video, an operator sees offline presence. The gateway requires new operator input to resume motion.
An explicit meeting end closes every socket and invalidates the tokens.

A new room awaiting its first publication gets the same two-minute grace period. All rooms expire after 12 hours.
Expiration runs every ten seconds.

## Diagnostics

Run `journalctl -u tilto --since "10 minutes ago" -o cat` on a systemd deployment. Group `Media`, `Control`, `Board` and `Diagnostics` lines
by their random `room` label. This label lasts through reconnects. A fresh publication gets a new `source` label.
The control log includes `auth_start`, `open`, `paired`, `revoked` and `close` for the relevant socket role.
Look for `auth_rejected`, `role_unavailable` and `pair_failed` when tracing failed connections. Logs use the random room label and omit credentials.
The standard deployment also [archives service diagnostics](../docs/diagnostics.md) hourly.

Every five seconds and at track end the relay reports video packets, RTP markers, payload bytes, write errors and milliseconds since the last marker.
Zero counts during a blocked read indicate silence. Compare marker counts with client capture, encoding, decoding and rendering counters.
The relay counts packet boundaries and cannot assess picture content.

Board uses a separate HTTP channel from the control WebSocket. A device bearer is valid until the meeting ends,
including after a socket disconnect. The relay accepts JSON or gzip, up to 32 KiB both on the wire and expanded,
at up to ten requests per second per room. A report contains a 16-character hexadecimal `run` ID, a positive
`batch` number and 1–160 events. Events carry `ms` (Unix milliseconds), `source` (`board` or `station`),
`event` and `data`. The relay validates the [field names and enums](board_fields.json) before writing a
`Board` journal line and returning HTTP 204. Deduplicate retries by room, run and batch.
See [Board diagnostics](../docs/diagnostics.md#tilto-board) for timing, motor data and retention.

The phone or receiver sends JSON with a random 12-digit hexadecimal `client`, a three-part numeric `version` and 1–15 `events` per request, up to 16 KiB.
Each event carries Unix milliseconds in `time`, a positive `seq`, an allowed `event` name and optional integer measurements from `diagnostics.go`.
Group retries by client and sequence. These media reports exclude raw requests, media, invites and motor commands.
Successful reports return HTTP 200. Limits are 30 reports/s globally (burst 90), 2/s per room for the publisher (burst 8) and a shared
viewer budget of 2/s per configured viewer slot (burst 8 per slot).
