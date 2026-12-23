# Simulated robot test harness

[Documentation](README.md) · [Plan run contract](e2e-contract.md) · [Contributing](../CONTRIBUTING.md)

`tests/e2e` runs Home Assistant Core, the config entry, its robot session and
platforms, and the real Hermes client against a simulated robot. Nothing
between Home Assistant and the network is mocked: the client dials the robot's
mDNS name, completes TLS, pins the certificate, authenticates, and speaks gRPC
over HTTP/2 to `tests/e2e/hermes_sim.py`.
The tests run in the normal `pytest` command, so the Test workflow's `ci` job
covers them on hosted `ubuntu-latest`.

## Live and development server

`tests/live` puts Matic Map in front of the same simulator. `server.py` writes
a throwaway, already onboarded Home Assistant configuration with the robot
paired, runs Home Assistant Core and its frontend in-process on 127.0.0.1:8123,
and serves a control endpoint on 8124 that moves the robot. Test's `live` job
runs `npx playwright test --config playwright.live.config.mjs` against it on the
locked Home Assistant and on the newest stable one, and `ci` requires both.
Locally, run the same command after `npm ci` and `pip install -e '.[test]'`.

`python tests/live/server.py` is also the development server: open
http://127.0.0.1:8123 (loopback is signed in as the owner) and move the robot
with `curl -X POST http://127.0.0.1:8124/step/<name>` for a name in `STEPS`;
`GET /state` returns the phase, queued rooms and commands received.

## What is simulated

| Part | Simulator behavior |
| --- | --- |
| TLS identity | A CA and `robot_server` leaf with Matic's DirectoryName SAN, generated per test. The test points `MATIC_INTERMEDIATE_CA` at that CA; pinning code is unchanged. |
| Name resolution | The robot's `.local` name resolves to loopback. |
| Network path | A loopback relay in front of the server, which tests reset, cut or silence. TLS passes through it, so pinning still sees the robot. |
| `HermesDiscoveryRPC` | `GetBotInfo` returns the simulated identity. |
| Credentials | Bluetooth is not served. A test issues the credential with `add_credential`, as a completed pairing would. For setup, `sim_pairing.py` stands in for the Bluetooth bond alone: it asks for the code through the flow's real passkey exchange and issues a credential for the right one. Scanning, the BlueZ agent, bonds, the GATT exchange and real code timing are not simulated. |
| `Hermes` | `Handshake` and `FetchCollection` require a credential the robot issued. Properties answer snapshots; tracked subscriptions wait for each sequence acknowledgment and then push changes. Unserved names return `UNIMPLEMENTED`. |
| `user_command` | STOP, PAUSE, RESUME and DOCK are matched against the captured official-app bytes, which the simulator holds separately from the integration's encoders, and move the robot between phases. A coverage START starts a native task; an UPDATE with the task's session ID keeps finished rooms and replaces the rest. A NavigateTo with a room goal, a sink posture or a map-tap posture moves the robot (see below). |
| Robot state | `kabuki_state` for docked, charging, cleaning, paused, returning, stopped, low-charge recharge and a blocking fault, using state-code sets seen on real robots, with battery, errors, software version and current area. |
| Floor and task | `coverage_plan` serves the floor and retains the commanded goals as room visits, so a room cleaned again appears twice; `active_session_key` carries the task's session, and sixteen zero bytes when idle where a robot reports a v4 UUID, so a test that needs the idle revision a handoff saves sets one; `coverage_session_history` gets a record with per-room, per-mode results when the task ends, in the older shape without a mission or floor; a test can add an app-started record in the current shape, which names its mission and floor. One live photographic and one structural map page confirm the floor. `sink_summon_locations` holds a sink posture once a test saves one. |
| Navigation | The robot arrives at once: ready in the room without a task, paused with one. `DrivingRobot` in `sim_drive.py`, the live server's robot, reports the drive from `hold_drive` until `finish_drive`, then names the room with an article, as a robot did. A sink trip waits until the `refilled` step, then returns. A map-tap posture parks at its point: `latest_pose` reports that point and the posture's heading as a quaternion, and the current area is the room containing it. `block_next_goal` makes the next posture unreachable; the robot then reports nothing, because how a real robot reports one is not recorded. |

Tests move the robot with scripted steps such as `start_cleaning`, `finish_room`,
`finish_session`, `arrive_at_dock`, `low_charge_recharge`, `fault`,
`app_takes_over`, `refilled`, `hold_photos`, `release_photos`, `hold_commands`
and `release_commands`, then await the integration's accepted state. History
timestamps use the wall clock because the integration binds a record to the
dispatch time. A few tests shorten a wait constant (the dock-after-stop poll,
the history window) rather than wait minutes; the logic is unchanged.

## Faults

`robot.faults` breaks the streams of one collection or channel, by name (`bot_info`, the identity read, takes `delay` and `stall`);
`simulator.link` breaks the connection. Both are in `tests/e2e/sim_faults.py`.
A `reset` or `corrupt` acts once, on the first stream that has handled `after`
messages, so the retry succeeds; an open subscription takes it at once.

| Control | Effect |
| --- | --- |
| `faults.delay(name, seconds)` | Every response or command acknowledgment on `name` waits first, until `faults.clear()`. |
| `faults.stall(name)` | Nothing more is sent on `name` until `faults.clear()`; a command is applied and never acknowledged. |
| `faults.reset(name, after=n)` | One stream is reset after `n` messages. On a channel, 0 loses the command and 1 loses only its acknowledgment. |
| `faults.corrupt(name)` | One response carries a value that is not a protobuf message; with `frame=True` the gRPC message is not a `CollectionResponse`. |
| `link.drop()` | Every open connection is reset; the next dial succeeds. |
| `link.cut()` | Connections and new dials are reset until `link.restore()`. |
| `link.stall()` | Connections stay open and nothing is delivered until `link.restore()`. |
| `simulator.refuse_pings(seconds)` | A connection whose HTTP/2 pings come closer together gets GOAWAY `ENHANCE_YOUR_CALM`, as gRPC servers send. How the robot itself treats pings is not known. Every connection also gets a clean GOAWAY at its 1,000th request, as seen from the robot; here that request goes unanswered. |

## Recorded responses

`tests/e2e/recordings` holds robot responses as bytes, one file per firmware
version and moment, with the facts a correct decoder reads from them.
`test_recorded_responses.py` replays each file to the real client and to a
loaded config entry, so a decoder that stops agreeing with the bytes fails.
Both files today are `"origin": "synthetic"`: assembled once from the wire
shapes the decoders and simulator document for firmware 181.10, with invented
rooms and times. They are not evidence of what a robot sends. A `recorded`
file needs a read-only capture with names, identifiers, networks and maps
replaced before it is committed.

## Covered today

- Setup reads identity, state and firmware version, registers the device and
  unloads cleanly.
- A clean started outside Home Assistant is paused, resumed and sent home; a
  held task gets STOP, then DOCK once the stop settles.
- Low-charge recharge and resume.
- Robot errors appear only after a confirming sample and clear again.
- Managed plan runs (`clean_room_sequence`, Kitchen then Study), following the
  [plan run contract](e2e-contract.md): all rooms verified from native
  history, a session that ends after one room (partial credit), return home
  during a run (cancelled, STOP then DOCK, then `stopped_docked`), the app
  taking over (no credit, no STOP), recharge and resume, a robot fault
  (failed), a restart that rejoins the same native task without dispatching
  again, and a restart after the task ended (unverified). Rooms with their
  own mode and strength send only those goals and get per-mode history.
- Changing a running plan: skip the next room, bring the last room forward,
  clean a finished room again, and refusing to skip the only room left.
- Each vacuum action and `send_command` command sends its one command, and a
  malformed call sends nothing. Go to room during a plan keeps the run's task.
- A sink trip waits for the refill and docks; with no saved sink, it's refused.
- An occupancy-aware saved plan holds a room whose sensor is on.
- A full bag raises a Repair after a confirming sample; it clears with the error.
- Custom-area geometry reaches the native command. Saved area plans and a
  room → area → room plan preserve mission order, dock handoffs and separate
  room and area history; unknown areas are refused before dispatch.
- Native schedules expose all three cleaning modes, ordered and unordered
  rooms, disabled entries and local-time occurrences through the HA calendar.
  A new native scheduled session takes over without a managed STOP.
- Child lock, pet waste avoidance, voice assistant, Deep Mop and water flow send
  the robot's own bytes, follow a change made in the app, and don't show one the
  robot didn't take.
- The Wi-Fi survey switch starts a scheduled scan, records signal strength at
  a fresh pose without a network name, stops sampling, and clears saved cells.
- Grouped native history held past verification reconciles only the original
  session's observed rooms. Wrong-session evidence expires without credit or
  redispatch, and late credit preserves the original terminal run outcome.
- Camera and photo check calls cross the real service, client and image HTTP paths:
  arrival and capture freshness, wrong or unknown rooms, takeover, opt-in,
  cooldown, blocked-room manual snapshots, preview bytes, authentication and
  photos kept on disk across a reload.
- Entities go unavailable while the robot is off the network or silent, then
  recover. A reset or undecodable message makes the state stream resubscribe.
- A three-room plan runs dock to dock past the robot's 1,000-request limit in every
  room and on the way home: one command, no lost link, no unavailable state.
- A keepalive ping finds a silent link with no request waiting; refused pings
  double its interval; one stream's fault leaves the others open.
- A lost or unacknowledged plan start fails the run and is not sent again.
- A revoked credential starts reauthentication. Setup handles each pairing code outcome. Reconfigure saves a moved robot's address only after the pinned robot answers there, and names each failure: unreachable, timed out, new certificate, refused pairing, another serial or another robot. It pairs again, over Bluetooth or a pasted pairing, and re-pins a reset robot.
- Matic Map's plan list, previews, delete and progress reset, as it sends them.
- Client level: unknown credentials, fingerprint and serial pinning, snapshot,
  tracked and pushed collections, unsupported endpoints, map-tap postures and held photos.
- In a browser against Home Assistant: choosing Kitchen and Study sends one
  coverage command, the panel follows the robot and returns to ready at the dock.
  Open history reflects delayed completion without a page reload. Go to this spot
  parks where the map was tapped, twice in a row, with the panel free each time.
  Go to room and Map-started Skip keep their command and queue. Drawing, saving
  and cleaning a custom area reaches the native area mission; history shows the
  next native schedule; the Wi-Fi layer reads a survey cell and follows its switch.

## Not covered yet

The scripted check on an installed host, real-store upgrade and rollback, and
physical robot acceptance remain separate milestones. New camera capabilities
such as aimed views or image analysis need their own implementation and tests.

## What this proves

Passing here is simulated evidence. It shows the integration and client agree
with the simulator, and the simulator encodes what was observed from real
robots. It does not replace installing the candidate on a Home Assistant host or
accepting it on a robot, and release notes must not present it as either.
