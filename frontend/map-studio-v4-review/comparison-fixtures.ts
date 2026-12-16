// Saved maps that line up, for the comparison states of the walkthrough.
// Fictional rooms on the synthetic floor; no household data.
import { SCENE_POINT_STRIDE, type SceneModel } from "../map-studio-v4/backend-contracts";
import { parseSceneBuffer } from "../map-studio-v4/scene-parser";
import { syntheticScene } from "./synthetic-fixtures";

export type ComparisonFixture = "unaligned" | "changed" | "same";

const SPAN = [180, 140] as const;
const METERS = 0.05;
const GROUP = "c".repeat(64);

type Room = readonly [id: string, name: string, minX: number, minY: number, maxX: number, maxY: number];
const BEFORE: readonly Room[] = [
  ["room_00000000000000a1", "Kitchen", 0.5, 0.5, 4, 3],
  ["room_00000000000000a2", "Living room", 4.2, 0.5, 8.5, 3.4],
  ["room_00000000000000a3", "Office", 0.5, 3.2, 3.8, 6.5],
  ["room_00000000000000a4", "Bedroom", 4, 3.6, 8.5, 6.5],
];
// The Office grew, the Bedroom became a Guest room.
const AFTER: readonly Room[] = [
  BEFORE[0]!, BEFORE[1]!,
  ["room_00000000000000a3", "Office", 0.5, 3.2, 4.4, 6.5],
  ["room_00000000000000a5", "Guest room", 4.6, 3.6, 8.5, 6.5],
];

/** The column and row, in cells, where the earlier changed map's floor ends. */
const EARLIER_FLOOR_END = [130, 100] as const;

/** The scene's points before `end` in both directions, with their floor and surface counts. */
const pointsBefore = (scene: SceneModel, end: readonly [number, number]) => {
  const stride = SCENE_POINT_STRIDE;
  const source = new Uint8Array(scene.buffer, scene.pointOffset, scene.total * stride);
  const view = new DataView(scene.buffer, scene.pointOffset, scene.total * stride);
  const kept: number[] = [];
  let floorCount = 0;
  for (let index = 0; index < scene.total; index += 1) {
    if (view.getUint16(index * stride, true) >= end[0] || view.getUint16(index * stride + 2, true) >= end[1]) continue;
    kept.push(index);
    if (index < scene.floorCount) floorCount += 1;
  }
  const points = new Uint8Array(kept.length * stride);
  kept.forEach((index, at) => points.set(source.subarray(index * stride, (index + 1) * stride), at * stride));
  return { points, floorCount, surfaceCount: kept.length - floorCount };
};

interface Coverage { readonly base64: string; readonly sha256: string }
let coverage: Promise<Coverage> | null = null;

/** Every cell observed, compressed and hashed as the backend sends it. */
const fullCoverage = (): Promise<Coverage> => coverage ??= (async () => {
  const mask = new Uint8Array(SPAN[0] * SPAN[1] / 8).fill(255);
  const compressed = new Uint8Array(await new Response(new Blob([mask]).stream()
    .pipeThrough(new CompressionStream("deflate"))).arrayBuffer());
  const digest = new Uint8Array(await crypto.subtle.digest("SHA-256", compressed));
  return {
    base64: btoa(String.fromCharCode(...compressed)),
    sha256: [...digest].map((byte) => byte.toString(16).padStart(2, "0")).join(""),
  };
})();

/** The catalog frame of an aligned saved map; null for one with no verified frame. */
export const comparisonFrame = async (fixture: ComparisonFixture) => {
  if (fixture === "unaligned") return null;
  const { sha256 } = await fullCoverage();
  return { format_version: 1, coordinate_version: 1, origin_cells: [0, 0], meters_per_cell: METERS, span_cells: SPAN,
    coverage: { status: "verified", observed_cells: SPAN[0] * SPAN[1], mask_sha256: sha256, diff_eligible: true },
    diff_eligible: true };
};

export const comparisonGroup = (fixture: ComparisonFixture): string | null => fixture === "unaligned" ? null : GROUP;

/** The earlier (`later` false) or later saved map of an aligned pair. */
export const comparisonScene = async (fixture: ComparisonFixture, later: boolean, revision: number): Promise<SceneModel> => {
  const base = syntheticScene();
  // The synthetic floor's rooms carry no robot room IDs, so nothing anchors
  // the maps to each other.
  if (fixture === "unaligned") return { ...parseSceneBuffer(base.buffer), revision, source: "history", etag: null };
  const { base64, sha256 } = await fullCoverage();
  const rooms = (later && fixture === "changed" ? AFTER : BEFORE).map(([room_id, name, minX, minY, maxX, maxY]) => {
    const boundary = [[minX, minY], [maxX, minY], [maxX, maxY], [minX, maxY]].map(([x, y]) => [x! / METERS, y! / METERS]);
    return { room_id, name, boundary, boundary_closed: true,
      center: [(minX + maxX) / 2 / METERS, (minY + maxY) / 2 / METERS] };
  });
  const metadata = new TextEncoder().encode(JSON.stringify({
    meters_per_cell: METERS, origin_cells: [0, 0], span_cells: SPAN, sample_step: 1, rooms, room_inventory_complete: true,
    coverage: { version: 1, status: "verified", encoding: "zlib-bitset-little-v1", origin_cells: [0, 0], meters_per_cell: METERS,
      span_cells: SPAN, observed_cells: SPAN[0] * SPAN[1], mask_sha256: sha256, mask_zlib_base64: base64, diff_eligible: true },
  }));
  // The earlier changed map had not yet mapped the far end of the floor, so the
  // two maps fit to different extents.
  const { points, floorCount, surfaceCount } = later || fixture !== "changed" ? {
    points: new Uint8Array(base.buffer, base.pointOffset), floorCount: base.floorCount, surfaceCount: base.surfaceCount,
  } : pointsBefore(base, EARLIER_FLOOR_END);
  const buffer = new ArrayBuffer(24 + metadata.byteLength + points.byteLength);
  const bytes = new Uint8Array(buffer);
  bytes.set(new Uint8Array(base.buffer, 0, 24));
  const header = new DataView(buffer);
  header.setUint32(12, metadata.byteLength, true);
  header.setUint32(16, floorCount, true);
  header.setUint32(20, surfaceCount, true);
  bytes.set(metadata, 24);
  bytes.set(points, 24 + metadata.byteLength);
  return { ...parseSceneBuffer(buffer), revision, source: "history", etag: null };
};
