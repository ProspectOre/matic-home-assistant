/** The dashboard card's settings, as a dashboard stores them. A setting left out keeps its default. */
export interface CardConfig {
  readonly type: string;
  /** The robot's vacuum entity; without one, the first robot. */
  readonly entity?: string;
  readonly show_map?: boolean;
  readonly show_clean_everything?: boolean;
  readonly show_plans?: boolean;
  /** The saved plans to list, by name and in this order; none lists them all. */
  readonly plans?: readonly string[];
}
