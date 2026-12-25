import type { HassEntityLike } from "./contracts";

/** A default as its select entity reports it; null while the entity has none. */
export const defaultValue = ({ state, attributes }: HassEntityLike): string | null =>
  Array.isArray(attributes?.options) && attributes.options.includes(state) ? state ?? null : null;
