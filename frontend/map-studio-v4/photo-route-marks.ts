// The photo check being built, as Photos hands it to the map to draw.

/** A room's outline in metres. */
export type RoomOutline = readonly (readonly [number, number])[];

/** One stop of a photo check on the map. */
export interface RouteStopMark {
  readonly x: number;
  readonly y: number;
  /** The way the camera faces; null when the robot chooses. */
  readonly heading: number | null;
  /** Photos taken at the stop, turning evenly between them. */
  readonly count: number;
  readonly outline: RoomOutline;
  /** True for the stop being adjusted. */
  readonly active: boolean;
}

export interface RouteMarks {
  /** In the order the robot visits them. */
  readonly stops: readonly RouteStopMark[];
  /** Rooms where photos are off. */
  readonly closed: readonly RoomOutline[];
}
