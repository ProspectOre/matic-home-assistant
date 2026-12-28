export interface RobotAlerts {
  /** The Robot alert sensor's state. */
  readonly robotAlert: string | null;
  /** Whether the lid is among the alerts, also when the sensor names a bag first. */
  readonly lidOpen?: boolean | undefined;
}

/** What Home Assistant sent the robot to, while it drives there. */
export type Destination = "room" | "spot" | "viewpoint" | "sink" | "photo";

/** What the robot does with its map, or which map work it waits for (mapping_stage in client/mapping.py). */
export type MappingStage = "mapping" | "labeling_rooms" | "clearing_map" | "new_area" | "unmapped";
