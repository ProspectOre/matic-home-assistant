/** The alert the robot alert sensor names; any other state names nothing. */
export type RobotAlert = "bag_full" | "bag_missing" | "lid_open";

/** What Home Assistant sent the robot to, while it drives there. */
export type Destination = "room" | "spot" | "viewpoint" | "sink" | "photo";
