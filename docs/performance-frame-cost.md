# Map frame cost

Use the frame-cost test to catch repeated work in a camera frame and the
[device benchmark](#measuring-a-device) to measure smoothness on hardware.
The historical container results below used software rendering.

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

A slow touch device reduces detail from its existing budget. Otherwise
lowering the scale on a 1.2 million point scene could still draw the same
300,000 points at every setting. The point and close-zoom renderers use the
same budget. An idle frame delayed by other work cannot raise the refresh
interval beyond the duration of the preceding frame.

Only camera frames are timed because a still map's frames are slow from page
work that less detail does not buy back: opening the gallery in headless
Chromium measured 112 ms a frame on a 5,300-point scene. These values are
proposals. They are covered by `tests/node/frame_governor.test.mjs` and have
not been tuned on a device.

A reduction lasts until the camera has moved through enough on-time frames, so
a map that was slow to move stays thinned while it is still. Drawing a still
map at full detail is a separate change.

## Measuring a device

```sh
npm run build:map-studio-v4
node scripts/measure_frame_rate.mjs --tracking --seconds 60
```

Open the printed address in the browser under test and keep the tab visible.
On an authorized Android device you can use `adb reverse tcp:<port> tcp:<port>`
over USB. Remove that forwarding rule afterward. The server checks the build
against its source stamp and serves a fixed copy of its JavaScript, including
the modules the camera loads later. The page uses synthetic data throughout.

The default run pans, rotates and zooms a 1.2 million point scene for ten
seconds per view in 3D and overhead. The scene includes room names, zones,
floor types, a Wi-Fi survey, a trail and the robot. Use `--tracking` to add
Ride along with poses arriving ten times per second. Compare Auto with
`--quality maximum` at the same viewport and point count. Use `--points 1500000`
for the largest supported scene.

Each result gives the commit, local changes flag, source and bundle hashes,
browser, adapter and canvas size. Compare camera changes per second with the
animation frame rate. Check the 95th and 99th percentiles, intervals over
25 and 50 ms, and the number of points actually drawn. Browser callbacks
alone cannot establish how many frames reached the display. A hidden tab,
a page error or a stationary camera invalidates the run.

`node scripts/measure_android_latency.mjs` measures touch-to-present latency on
the same scene, on an Android device attached over USB.

## Container receipt

Headless Chromium 153 on SwiftShader (software GL), 920×680 canvas, device
pixel ratio 1, four cores shared with other work, two runs. This shows that
the path works. It is not a device frame rate.

| View | Frames a second | Interval p50, ms | Points drawn of 1,200,000 |
|---|---:|---:|---:|
| 3D | 0.9, 1.2 | 1,433, 717 | 600,000 |
| Top | 1.3, 2.1 | 783, 467 | 400,000, 300,000 |

## Open

- Frame rate on a supported phone and a reference desktop, with the command
  above. The 0.5 targets were 30 and 55 frames a second.
- The agreed limits: the script-time ceiling and the Auto values above.
- WebKit and Firefox run the frame-cost spec nowhere; the counts are the
  renderer's own calls and do not depend on the engine.
