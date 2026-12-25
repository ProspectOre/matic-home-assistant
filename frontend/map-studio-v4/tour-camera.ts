export type Pose = { x: number; y: number; heading: number; map_session_key: string };
export type Stop = { room: string; pose?: Pose; look_around?: number } | { viewpoint: string; look_around: number };
