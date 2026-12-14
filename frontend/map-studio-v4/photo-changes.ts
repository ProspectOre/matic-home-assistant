import { ContractError } from "./backend-contracts";
import type { GalleryViewpoint } from "./photo-gallery-data";
import { parseGalleryViewpoint } from "./photo-gallery-data";
import { BackendError, type MaticBackend, type ViewpointSave } from "./backend";

type PhotoBodyReader = (response: Response, signal: AbortSignal, maxBytes: number) => Promise<ArrayBuffer>;

export const photoChangeResponse = async (
  response: Response,
  signal: AbortSignal,
  readBody: PhotoBodyReader,
): Promise<unknown> => {
  if (response.status === 204) return null;
  let value: unknown = null;
  try {
    value = JSON.parse(new TextDecoder().decode(await readBody(response, signal, response.url.endsWith("/controls") ? 65536 : 4096)));
  } catch {
    if (response.ok) throw new ContractError("invalid-json-response");
  }
  if (response.ok) return value;
  const error = value && typeof value === "object" ? (value as { error?: unknown }).error : null;
  throw new BackendError(typeof error === "string" && /^[a-z_]{1,64}$/.test(error) ? error : "request-failed", response.status);
};

export const saveViewpoint = async (
  backend: MaticBackend,
  entryId: string,
  viewpoint: ViewpointSave,
  signal?: AbortSignal,
): Promise<GalleryViewpoint> => parseGalleryViewpoint(await backend.photoChange(
  `/api/matic_robot/photo_gallery/${encodeURIComponent(entryId)}/viewpoints`,
  { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(viewpoint) }, signal,
));

export const deleteViewpoint = (
  backend: MaticBackend,
  entryId: string,
  viewpointId: string,
  signal?: AbortSignal,
): Promise<void> => backend.photoChange(
  `/api/matic_robot/photo_gallery/${encodeURIComponent(entryId)}/viewpoints/${encodeURIComponent(viewpointId)}`,
  { method: "DELETE" }, signal,
).then(() => {});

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
