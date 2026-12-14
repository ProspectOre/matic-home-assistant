import type * as wire from "./backend-schema";
import type { AreaOutline } from "./area-outline";
import { ContractError, type AreaCircle, type CleaningMode, type CoverageSetting, type Unchecked } from "./backend-contracts";

interface TransientAreaDraft {
  readonly floorToken: string;
  readonly name: string;
  readonly circles: readonly AreaCircle[];
  readonly outline?: AreaOutline | null;
  readonly cleaningMode: CleaningMode;
  readonly coverageSetting: CoverageSetting;
}

export const reviewTransientArea = async (
  json: (path: string, init: RequestInit) => Promise<unknown>,
  path: string,
  value: TransientAreaDraft,
): Promise<{ readonly areaRef: string; readonly name: string }> => {
  const payload = await json(`${path}/review`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      floor_token: value.floorToken,
      name: value.name,
      circles: value.circles,
      ...(value.outline?.closed ? { outline: value.outline.points } : {}),
      cleaning_mode: value.cleaningMode,
      coverage_setting: value.coverageSetting,
    }),
  });
  const body = payload as Unchecked<{ area_ref: string; name: string }>;
  if (!body || typeof body.area_ref !== "string" || !/^[A-Za-z0-9_-]{32,128}$/u.test(body.area_ref)
    || typeof body.name !== "string" || body.name.length < 1 || body.name.length > 128) {
    throw new ContractError("invalid-area-review-response");
  }
  return { areaRef: body.area_ref, name: body.name };
};

export async function saveArea(json: (init: RequestInit) => Promise<unknown>, value: Omit<TransientAreaDraft, "floorToken"> & { areaId: string | null }) {
    const payload = await json({
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        ...(value.areaId ? { area_id: value.areaId } : {}),
        name: value.name,
        circles: value.circles,
        ...(value.outline?.closed ? { outline: value.outline.points } : {}),
        cleaning_mode: value.cleaningMode,
        coverage_setting: value.coverageSetting,
      } satisfies wire.AreaSave),
    });
    const id = payload && typeof payload === "object" ? (payload as Unchecked<wire.AreaSaved>).id : undefined;
    if (typeof id !== "string") throw new ContractError("invalid-area-save-response");
    return id;
}

export function deleteAreaRequest(path: string, areaId: string, BackendError: typeof import("./backend").BackendError) {
  return {
    url: `${path}?area_id=${encodeURIComponent(areaId)}`,
    init: { method: "DELETE", headers: { Accept: "application/json" } },
    read: async (response: Response): Promise<unknown> => {
      if (response.status === 409) return response.json();
      if (!response.ok) throw new BackendError("area-delete-failed", response.status);
      return undefined;
    },
  };
}
