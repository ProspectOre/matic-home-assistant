import { ContractError } from "./backend-contracts";
import type { GalleryRoute, GalleryViewpoint } from "./photo-gallery-data";
import { parseGalleryRoute, parseGalleryViewpoint } from "./photo-gallery-data";
import type { Stop } from "./tour-camera";
import { BackendError, type MaticBackend } from "./backend";

/** The body that saves a spot; viewpoint_view.py checks it. */
export interface ViewpointSave {
  readonly name: string;
  readonly x: number;
  readonly y: number;
  /** Radians, counter-clockwise from the map's +x axis. */
  readonly heading: number;
  /** The map the spot was placed on. */
  readonly map_session_key: string;
}

type PhotoBodyReader = (response: Response, signal: AbortSignal, maxBytes: number) => Promise<ArrayBuffer>;

export const photoChangeResponse = async (
  response: Response,
  signal: AbortSignal,
  readBody: PhotoBodyReader,
): Promise<unknown> => {
  if (response.status === 204) return null;
  let value: unknown = null;
  try {
    value = JSON.parse(new TextDecoder().decode(await readBody(response, signal, /\/(controls|routes(\/[^/]+)?|(names|schedules)\/[^/]+)$/.test(response.url) ? 65536 : 4096)));
  } catch {
    if (response.ok) throw new ContractError("invalid-json-response");
  }
  if (response.ok) return value;
  const error = value && typeof value === "object" ? (value as { error?: unknown }).error : null;
  throw new BackendError(typeof error === "string" && /^[a-z_]{1,64}$/.test(error) ? error : "request-failed", response.status);
};

const viewpointsPath = (entryId: string, viewpointId?: string): string =>
  `/api/matic_robot/photo_gallery/${encodeURIComponent(entryId)}/viewpoints${viewpointId ? `/${encodeURIComponent(viewpointId)}` : ""}`;

/** Save a new spot, or replace the one `viewpointId` names. */
export const saveViewpoint = async (
  backend: MaticBackend,
  entryId: string,
  viewpointId: string | null,
  viewpoint: ViewpointSave,
  signal?: AbortSignal,
): Promise<GalleryViewpoint> => parseGalleryViewpoint(await backend.photoChange(
  viewpointsPath(entryId, viewpointId ?? undefined),
  { method: viewpointId ? "PUT" : "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(viewpoint) }, signal,
));

export const deleteViewpoint = (
  backend: MaticBackend,
  entryId: string,
  viewpointId: string,
  signal?: AbortSignal,
): Promise<void> => backend.photoChange(viewpointsPath(entryId, viewpointId), { method: "DELETE" }, signal).then(() => {});

const routesPath = (entryId: string, routeId?: string): string =>
  `/api/matic_robot/photo_gallery/${encodeURIComponent(entryId)}/routes${routeId ? `/${encodeURIComponent(routeId)}` : ""}`;

/** Save a new route, or replace the one `routeId` names. */
export const saveRoute = async (
  backend: MaticBackend,
  entryId: string,
  routeId: string | null,
  route: { readonly name: string; readonly stops: readonly Stop[] },
  signal?: AbortSignal,
): Promise<GalleryRoute> => parseGalleryRoute(await backend.photoChange(
  routesPath(entryId, routeId ?? undefined),
  { method: routeId ? "PUT" : "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(route) }, signal,
));

export const deleteRoute = (backend: MaticBackend, entryId: string, routeId: string, signal?: AbortSignal): Promise<void> =>
  backend.photoChange(routesPath(entryId, routeId), { method: "DELETE" }, signal).then(() => {});

export const starPhoto = async (
  backend: MaticBackend,
  entryId: string,
  photoId: string,
  starred: boolean,
  signal?: AbortSignal,
): Promise<boolean> => {
  const value = await backend.photoChange(
    `/api/matic_robot/photo_gallery/${encodeURIComponent(entryId)}/photos/${encodeURIComponent(photoId)}/star`,
    { method: "PUT", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ starred }) }, signal,
  );
  const reply = value && typeof value === "object" ? (value as { starred?: unknown }).starred : undefined;
  if (typeof reply !== "boolean") throw new ContractError("invalid-photo-star");
  return reply;
};
