// The photo trip being built, as Photos hands it to the map to draw.

/** A room's outline in metres. */
export type RoomOutline = readonly (readonly [number, number])[];

/** One spot of a photo trip on the map. */
export interface RouteStopMark {
  readonly x: number;
  readonly y: number;
  /** The way the camera faces; null when a saved trip names only the room. */
  readonly heading: number | null;
  /** Photos taken at the spot, turning evenly between them. */
  readonly count: number;
  /** True for the spot being adjusted. */
  readonly active: boolean;
}

export interface RouteMarks {
  /** In the order the robot visits them. */
  readonly stops: readonly RouteStopMark[];
  /** Rooms where photos are off. */
  readonly closed: readonly RoomOutline[];
}

/** A press on the map while Photos is open: where the robot should go or, from the camera arrow, what the camera should face. */
export interface PhotoTap {
  readonly x: number;
  readonly y: number;
  /** The handle that was dragged; a plain tap has none. */
  readonly by?: "pin" | "arrow";
}
