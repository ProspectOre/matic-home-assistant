import type { Unchecked } from "./backend-contracts";
import type { HistoryError } from "./backend-schema";

export type ArchiveBodyReader = (
  response: Response,
  signal: AbortSignal,
  maxBytes: number,
  invalidCode?: string,
) => Promise<ArrayBuffer>;

type ArchiveErrorFactory = (code: string, status: number | null) => Error;

/** Consume the bounded JSON response for the optional history archive API. */
export async function decodeArchiveResponse(
  response: Response,
  signal: AbortSignal,
  readBody: ArchiveBodyReader,
  makeError: ArchiveErrorFactory,
  maxResponseBytes = 72 * 1024 * 1024,
): Promise<unknown> {
  if (!response.ok) {
    let code = "archive-request-failed";
    try {
      const value: unknown = JSON.parse(new TextDecoder().decode(await readBody(response, signal, 4096)));
      const error = value && typeof value === "object" ? (value as Unchecked<HistoryError>).error : undefined;
      if (typeof error === "string" && /^[a-z0-9-]{1,80}$/u.test(error)) code = error;
    } catch { /* Keep bounded generic failure when the error body is unavailable. */ }
    throw makeError(code, response.status);
  }
  const bytes = await readBody(response, signal, maxResponseBytes, "archive-response-too-large");
  return JSON.parse(new TextDecoder().decode(bytes)) as unknown;
}

/** Browsing history is a short read. Large transfers and mutations keep their original deadline. */
export function archiveRequestOptions(entryId: string, operation: string, body: unknown, readBody: ArchiveBodyReader, BackendError: typeof import("./backend").BackendError) {
  return {
    path: `/api/matic_robot/slam_history/${encodeURIComponent(entryId)}/${operation}`,
    init: {
      method: body === undefined ? "GET" : "POST",
      headers: { Accept: "application/json", "Content-Type": "application/json" },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    },
    read: (response: Response, signal: AbortSignal) => decodeArchiveResponse(
      response, signal, readBody, (code, status) => new BackendError(code, status),
      operation === "current" ? 64 * 1024 : undefined),
    timeout: operation === "manage" && body === undefined ? 15_000 : 60_000,
  };
}
