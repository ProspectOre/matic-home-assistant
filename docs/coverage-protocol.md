# Cleaning coverage protocol

[Protocol notes and source versions](protocol-notes.md#sources) · [Coexistence](coexistence.md)

## Saved cleaning coverage

In a read-only sample, all 20 `coverage_session_thumbnails` records matched
`coverage_session_history` by the same 22-byte key. Field `2/1` contains a
WebP image with the floor and coverage already combined. Vacuum-only and
mop-only results matched teal and mauve areas respectively. Earlier mixed
runs also showed indigo where both modes cleaned. The robot
draws the image a quarter turn clockwise from the map's axes, so the viewer turns
it back. It does not infer coverage from a route or align old floors to a live map.

The Android library references `map_combined_coverage`, `CoverageMapTile`
and `process_coverage_map_tile_message`. The app's `coverage.gdshader` reads
sweep and mop from the low and high nibbles of a texture. Two active-clean samples yielded 91 and 119 distinct pages. The 32 × 32 cells
are column-major at 15 mm. Both mission envelopes and the signed cell origin
must agree with the page key. Tracked reads acknowledge each tile sequence
before the next one arrives. A private session key brackets each read because
tiles lack a run identifier. Only increases over each tile’s first read are
displayed; an unseen tile starts its own baseline, not proof of earlier passes.

## Live graphics delivery

Matic Android 1.188.3 (123) consumes one graphics message channel. Its
client dispatches coverage tiles, robot pose and trajectory independently.
The scene handler forwards coverage tiles to its native renderer, and the
active coverage session controls whether that layer is shown. This
establishes the client data path, not the native transport route, resumption
rules, or exact baseline semantics when a run changes.

Our existing authenticated tracked collection stream supports incremental
delivery on the same subscription. The loopback test checks a replacement
page and a newly emitted tile without reopening that stream. This is not
physical evidence of firmware replay or of parity after a dropped link.

The coverage tile identifies the SLAM mission, not the cleaning run. Two
cleans can share the same mission and map. The coverage producer
verifies the opaque active cleaning identity and current frame before
publishing a batch, and discards staged tiles if either changes.
Within a batch, the first observation sets an unseen tile's baseline;
independent per-cell maxima preserve both modes even if an intermediate
update drops out of the latest reading. Raw diagnostics still count only
the latest readings. A verified deletion clears that tile's staged and retained
observations. A recreated tile starts a new baseline.
An unavailable identity is not proof that the previous clean is still
active. Neither the browser's request cadence nor a pose can establish
that boundary. The config entry owns the tracked subscription; the private
HTTP view returns the verified in-memory projection without opening a
subscription or requesting data from the robot.

An empty tile-batching tick does not open a robot request. When the stream
is quiet, the owner rechecks the active identity after a two-second interval
rather than opening a new request every half-second. A batch with tiles or
deletions still requires a fresh post-read identity match before publication.
State, connection and floor changes still retire the previous scope directly.
