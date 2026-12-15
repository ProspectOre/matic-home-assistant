import type {
  CadenceReason,
  ManualRoomSequencePreview,
  NextRunPreviewBlocker,
  PlanRoom,
} from "../map-studio-v4/backend-contracts";
import type { WorkspaceState } from "../map-studio-v4/contracts";
import { entryFloorKey, entryMissionKey } from "../map-studio-v4/backend-contracts";
import { manualRoomPreviewKey } from "../map-studio-v4/manual-preview-key";

interface GalleryPreviewOverrides {
  readonly reasons?: Readonly<Record<string, readonly CadenceReason[]>>;
  readonly effective?: Readonly<Record<string, Pick<PlanRoom, "cleaningMode" | "coverageSetting">>>;
  readonly blocker?: NextRunPreviewBlocker | null;
}

// The overrides a preview was built with, keyed by its token, so the preview
// keeps the backend's exact shape (effects compares previews by value) and
// survives the gallery's structuredClone. A preview without overrides keeps the
// plain gallery token.
const GALLERY_PREVIEW_TOKEN = "e".repeat(64);
const overridesByToken = new Map<string, GalleryPreviewOverrides>();
const hasOverrides = (overrides: GalleryPreviewOverrides): boolean => Object.values(overrides).some((value) => value !== undefined);
const tokenFor = (overrides: GalleryPreviewOverrides): string => {
  if (!hasOverrides(overrides)) return GALLERY_PREVIEW_TOKEN;
  const token = "e".repeat(56) + overridesByToken.size.toString(16).padStart(8, "0");
  overridesByToken.set(token, overrides);
  return token;
};

/**
 * The gallery's stand-in for the backend's room preview. The overrides (due
 * reasons, effective settings and a blocker) are remembered by the
 * preview's token, so the gallery's re-application after every intent keeps
 * them, and later overrides merge over them; a loading or failed preview a
 * scenario or test set deliberately is left alone.
 */
export const withGalleryRoomPreview = (state: WorkspaceState, overrides?: GalleryPreviewOverrides): WorkspaceState => {
  if (state.workflow !== "rooms") {
    return { ...state, manualRoomPreview: { status: "idle", value: null, problem: null } };
  }
  if (!overrides && (state.manualRoomPreview.status === "loading" || state.manualRoomPreview.status === "error")) return state;
  const key = manualRoomPreviewKey(state);
  const entry = state.resources.entry;
  if (!entry || !key || !state.selection.entryId) return { ...state, manualRoomPreview: { status: "idle", value: null, problem: null } };
  const rooms = state.resources.plans.value?.rooms ?? [];
  // New overrides merge over the ones the preview carries, so a test can add
  // a blocker to a scenario's due work.
  const carriedToken = state.manualRoomPreview.value?.preview.previewToken ?? GALLERY_PREVIEW_TOKEN;
  const carried = overridesByToken.get(carriedToken) ?? {};
  const applied: GalleryPreviewOverrides = overrides ? { ...carried, ...overrides } : carried;
  const dailyLimitHeldRooms = state.selection.roomIds.flatMap((roomId) => {
    const room = rooms.find((candidate) => candidate.roomId === roomId);
    const limit = room?.dailyLimit;
    return room && limit?.reached && limit.limit !== null
      ? [{ roomId, name: room.name, limit: limit.limit, completedToday: limit.completedToday, reached: true, ...(limit.reason ? { reason: limit.reason } : {}) }]
      : [];
  });
  const heldRoomIds = new Set(dailyLimitHeldRooms.map((room) => room.roomId));
  const previewRooms = state.selection.roomIds.flatMap((roomId) => {
    if (heldRoomIds.has(roomId)) return [];
    const settings = state.selection.roomSettings.find((room) => room.roomId === roomId);
    if (!settings) return [];
    const effective = state.selection.useRoomSchedule ? applied.effective?.[roomId] : undefined;
    return [{
      roomId,
      name: rooms.find((room) => room.roomId === roomId)?.name ?? roomId,
      cleaningMode: effective?.cleaningMode ?? settings.cleaningMode,
      coverageSetting: effective?.coverageSetting ?? settings.coverageSetting,
      cadenceReasons: applied.reasons?.[roomId] ?? [],
    }];
  });
  const preview: ManualRoomSequencePreview = {
    entryId: state.selection.entryId,
    floorToken: "f".repeat(64),
    // A re-application without new overrides keeps its token.
    previewToken: overrides ? tokenFor(applied) : carriedToken,
    rooms: previewRooms,
    entries: previewRooms,
    blocker: applied.blocker ?? (dailyLimitHeldRooms.length && !previewRooms.length ? "daily_limit_reached" : null),
    ...(dailyLimitHeldRooms.length ? { dailyLimitHeldRooms } : {}),
  };
  return {
    ...state,
    manualRoomPreview: {
      status: "ready",
      problem: null,
      value: {
        key,
        generation: state.generation,
        floorKey: entryFloorKey(entry),
        missionKey: entryMissionKey(entry),
        preview,
      },
    },
  };
};
