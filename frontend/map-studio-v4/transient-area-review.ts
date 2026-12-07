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
