export interface RobotAlerts {
  /** The Robot alert sensor's state. */
  readonly robotAlert: string | null;
  /** Whether the lid is among the alerts, also when the sensor names a bag first. */
  readonly lidOpen?: boolean | undefined;
}

/** What Home Assistant sent the robot to, while it drives there. */
export type Destination = "room" | "spot" | "viewpoint" | "sink" | "photo";
