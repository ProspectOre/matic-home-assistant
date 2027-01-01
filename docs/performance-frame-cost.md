# Map frame cost

Use the frame-cost test to catch repeated work in a camera frame and the
[device benchmark](#measuring-a-device) to measure smoothness on hardware.
The [hardware measurements](#hardware-measurements) use the same synthetic scene.

## What a frame draws

WebGL draws the scene's points or close-zoom surfaces, every floor-plane
layer (room colors, room outlines, the selection, zones, floor types, the
travel path and the Wi-Fi map, which is interpolated once into a texture when
its readings change) and the robot, a mesh that walls in front of it hide. The
2D canvas above it holds what follows the camera in screen space: room names,
the last-seen mark and the drawing tools. A browser without WebGL2, or one
whose overlay programs do not link, paints the same shapes on the 2D canvas;
so do forced colours for the robot.

A pan from the keyboard uses the cached viewport. An anchored pan or zoom
reads the canvas position once and reuses it for both ends of the gesture.
The map measures its floating controls when their layout changes. Each
scene keeps the widths of its room names for as long as it owns the rooms.
Moving a control redraws the labels without uploading the scene again.

WebGL applies each point’s color adjustment once, before shading its pixels.
Matrices and overlay buffers stay in use across camera changes. Moving the
cursor alone redraws the 2D canvas. A still map draws nothing, including
when Ride along is waiting for the robot to move.

The robot moves on every frame between the poses Home Assistant pushes. Each
pose carries the robot's own time, so the map plays them back on that clock a
moment late: the longest recent interval between poses plus the latest
arrival, so a pose that reaches the browser late or in a burst with another
does not make the robot stop and jump. The path between poses is a cubic curve
whose slopes come from the poses before, held to twice the mean speed so the
robot does not overshoot a stop. When the delay changes, the playback runs at
0.9 to 1.25 times real time until it catches up, never backwards. Ride along
moves the camera in the same frame as the robot. The robot's mesh is
part of the scene, so such a frame redraws the scene as a camera frame does,
uploading nothing. A robot that has stopped draws nothing.

## CI gate

`tests/browser/map_studio_v4_frame_cost.spec.mjs` runs in the Test
workflow's Chromium project. How long a frame takes on a runner's software GL
says little about a phone, so the gate counts what a frame does, which is the
same on every machine, with every layer and the robot on, in the 3D and the top
view.

| Per camera frame | Limit | Measured |
|---|---:|---:|
| Layout reads | 0 | 0 |
| Typed arrays created | 0 | 0 |
| Buffer and texture uploads | 0 | 0 |
| Shader and program calls | 0 | 0 |
| 2D canvas redraws | 1 | 1 |
| Draw calls | 32 | 32 |
| WebGL calls | 385 | 381 to 385 |
| Room name measurements after warm-up | 0 | 0 |
| Median script time | 8 ms | 0.5 ms |

The photo appearance draws room outlines without filling their interiors,
which removed eight draw calls from this fixture. The WebGL call limit and
original timing measurements above are unchanged.

The counts are limits on this fixture: a change that adds a draw call fails
until the limit is raised on purpose. Script time is the one measure that
varies by machine. Three runs in a loaded four-core container gave a median of
0.5 ms, a 95th percentile of 0.7 to 3.8 ms and a maximum of 4.8 ms; the 8 ms
ceiling, half a 60 Hz frame, is a proposal until the owner agrees a limit.

The fixture includes the floating controls in a shadow root. It checks
that an anchored gesture reads layout only once, a centered gesture needs
no layout read, resizing a control repacks labels, and hiding them
disconnects their observers. The same spec checks that a cursor move makes
no WebGL call, and that the frames of a 400,000-point upload redraw the 2D
canvas at most twice and read no layout. A frame of a moving robot makes the
draw calls of a camera frame and no more WebGL calls, one 2D canvas redraw, no
upload or program call, reads no layout and creates no typed array; a pose
where the robot already is draws nothing.

## Auto quality

Auto thins the scene when camera frames arrive late. It times the interval
between animation frames, which includes the GPU, where script time does not.
Animation frames are aligned to the display's refresh, so the measure is the
mean interval over four frames ([frame-governor.ts](../frontend/map-studio-v4/frame-governor.ts)).

| Rule | Value |
|---|---|
| Slow sample, desktop | mean over 24 ms (under 42 frames a second) |
| Slow sample, touch | mean over 40 ms (under 25 frames a second) |
| Display slower than the limit | limit becomes 1.5 times its refresh |
| Reduce | two slow samples in a row: detail × 0.75, never under 0.25 |
| Recover | 30 samples in a row under 0.8 of the limit: detail + 0.25 |
| Undone recovery | the next waits twice as long, up to 16 times |
| Timed frames | those that move the camera |
| Touch point budget | 350,000 points before any reduction |
| Small scenes | Auto keeps all points up to 50,000 |

Both renderers apply Auto reductions to the touch budget. Otherwise each level
could still draw 300,000 of 1.2 million points. A delayed idle callback cannot
raise the refresh interval beyond the length of the preceding frame.

Only camera motion counts. Lower detail would do little for a delay caused
by other work, such as the 112 ms frame seen when opening a 5,300-point gallery.
The last detail level stays in effect until enough timely camera frames restore it.
The proposed limits have tests in `tests/node/frame_governor.test.mjs`.

## Measuring a device

```sh
npm run build:map-studio-v4
node scripts/measure_frame_rate.mjs --tracking --seconds 60
```

Open the printed address and keep the tab visible. On an authorized Android
device, use `adb reverse tcp:<port> tcp:<port>` over USB and remove it afterward.
The server verifies the build stamp and freezes every module for the run.

The default pans, rotates and zooms a synthetic 1.2 million point scene for ten seconds
each in 3D and overhead, with labels, zones, floor types, Wi-Fi, trail and robot.
`--tracking` adds Ride along with ten poses per second. Compare Auto and
`--quality maximum` at the same size. `--points 1500000` tests the largest scene.

Keep the revision, change flag, hashes, browser, adapter and canvas size. Compare camera
changes per second, drawn points, frame rate, p95, p99 and gaps over 25 and 50 ms.
Callbacks alone cannot prove display rate. Reject hidden tabs, errors and stationary cameras.
`node scripts/measure_android_latency.mjs` measures touch-to-present latency over USB.

## Hardware measurements

At `af0c5f6f` (bundle hash `ef3a9e3f755d`), the camera moved through 1.2 million
points with all layers on. Rates are animation callbacks per second in a visible tab.
Each view ran for 60 seconds, or 30 on the phone. Canvas sizes are backing pixels.

| Browser and device | Canvas | Points drawn | 3D | Top | Ride along |
|---|---:|---:|---:|---:|---:|
| Safari 27.3.1, iPhone 18 Pro | 1206×718 | 300,000 | 54.9 | 54.4 | 60.0 |
| Chrome 159, Galaxy Tab A9+ | 1350×780 | 300,000 | 89.5 | 88.9 | 89.7 |
| Same tablet, Maximum | 1350×780 | 1,200,000 | 60.3 | 61.2 | 89.6 |
| Safari 27.3.1, Mac | 1288×1054 | 1,200,000 | 59.9 | 60.0 | 59.8 |
| Headless Chromium 153, Mac with Metal | 2120×1360 | 1,200,000 | 60.0 | 60.0 | 60.0 |

Auto had no intervals over 50 ms on either touch device. Desktop Safari and
Maximum on the tablet each had two. Software rendering can be much slower.
In a four-core container, Chromium 153 with SwiftShader drew 0.9–1.2 frames
a second in 3D and 1.3–2.1 from above at 920×680. CI limits the work per frame
in Chromium. Repeat the device run to measure display performance after a change.
