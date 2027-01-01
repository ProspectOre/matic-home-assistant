import { html, type LitElement } from "lit";
import type { HassLike, WorkspaceIntent, WorkspaceState } from "./contracts";
import { needsDraftConfirmation } from "./draft-navigation";
import { SHELL_TAG } from "./element-tags";
import { PHOTO_LINK_HANDLED, photoLink, forgetPhotoLink, type PhotoLink } from "./photo-link";
import { robotPending } from "./robot-link";
import { translate } from "./localize";
import type { MaticMapShellV4 } from "./shell";
import { activeSpace, spaceOf } from "./spaces";
import type { WorkspaceStore } from "./state";

/**
 * A link into the panel (docs/redesign/structure.md): `#home`, `#plans`,
 * `#plans/{id}`, `#photos`, `#activity`, `#activity/{run id}`, `#room/{id}` or
 * `#robot/{entry id}`. Repairs, the device page and the dashboard card open them. The review stage's `#w=…&h=…&step=N` is none.
 */
export type SpaceLink =
  | { readonly kind: "home" }
  | { readonly kind: "photos" }
  | { readonly kind: "plans"; readonly planId: string | null }
  | { readonly kind: "activity"; readonly runId: string | null }
  | { readonly kind: "room"; readonly roomId: string }
  | { readonly kind: "robot"; readonly entryId: string };

type LinkIntent = Extract<WorkspaceIntent, { type: "open-space" | "select-plan" | "open-run" | "select-entry" }>;
/** One step of following a link: an intent, or the room whose card the map opens. */
type Step = LinkIntent | Extract<WorkspaceIntent, { type: "open-workflow" }> | { readonly room: string };

const LINK = /^#(?:(home)|(plans|activity)(?:\/(.+))?|room\/(.+)|robot\/(.+))$/u;

export const parseSpaceLink = (hash: string): SpaceLink | null => {
  const [, home, space, id, room, robot] = LINK.exec(hash) ?? [];
  try {
    if (hash === "#photos") return { kind: "photos" };
    if (home) return { kind: "home" };
    if (room) return { kind: "room", roomId: decodeURIComponent(room) };
    if (robot) return { kind: "robot", entryId: decodeURIComponent(robot) };
    const decoded = id === undefined ? null : decodeURIComponent(id);
    if (space === "plans") return { kind: "plans", planId: decoded };
    if (space === "activity") return { kind: "activity", runId: decoded };
  } catch {
    // A malformed escape names nothing.
  }
  return null;
};

/** What a link asks the shell for, in order. A room's card follows Home's opening (inspectRoom). */
export const linkIntents = (link: SpaceLink): readonly LinkIntent[] => {
  const space = link.kind === "room" || link.kind === "robot" ? "home" : link.kind;
  const open: LinkIntent = { type: "open-space", space };
  if (link.kind === "robot") return [{ type: "select-entry", entryId: link.entryId }, open];
  if (link.kind === "plans" && link.planId !== null) return [open, { type: "select-plan", planId: link.planId }];
  if (link.kind === "activity" && link.runId !== null) return [open, { type: "open-run", runId: link.runId }];
  return [open];
};

/** Drops the link from the address, so a reload or Back doesn't follow it again. */
const forgetSpaceLink = (): void => {
  const url = new URL(location.href);
  url.hash = "";
  history.replaceState(history.state, "", url);
};

/** Whether the store shows the step done: its space or workflow open, its plan chosen or Cleaning history open. */
const landed = (state: WorkspaceState, step: Exclude<Step, { readonly room: string }>): boolean =>
  step.type === "select-entry" ? state.selection.entryId === step.entryId
    : step.type === "open-space" ? activeSpace(state) === step.space
    : step.type === "open-workflow" ? state.workflow === step.workflow
      : step.type === "select-plan" ? state.workflow === "plan" && state.selection.planId === step.planId
        : state.workflow === "runs";

/**
 * Follows the address's link once the panel knows where it is, one step at a
 * time, each through the shell as a tap would: a link wins over a Try again
 * reload's workflow, and one that would leave a dirty draft asks first. Keep
 * editing drops the link; Discard or a save lets the shell finish the step
 * that asked, and the rest follow. A plan opens only once the plans are read
 * and only if it is there, else Plans opens at its root; a run or room that
 * is gone opens nothing, so an unknown id stays at its space's root without
 * a notice. A room's card is Home's own, so a room link leaves Choose rooms
 * for Home first. The link leaves the address as it is read.
 */
export class SpaceLinkOpener {
  readonly #store: WorkspaceStore;
  readonly #panel: LitElement & { hass?: HassLike };
  #steps: readonly Step[] = [];
  #waiting = false;
  #photo: PhotoLink | null = null;
  #asked = false;
  #confirmed = false;
  #following = false;

  constructor(store: WorkspaceStore, panel: LitElement & { hass?: HassLike }) {
    this.#store = store;
    this.#panel = panel;
    store.subscribe(() => this.#next());
    panel.addEventListener(PHOTO_LINK_HANDLED, (event) => {
      const link = store.value.linkedPhoto;
      if (link && link === (event as CustomEvent<PhotoLink>).detail) {
        this.cancel();
      }
    });
  }

  // Keep the previous robot's controls out of reach until HA has resolved
  // the link. Cancel returns to the same view, including any unsaved draft.
  get waiting(): boolean { return this.#waiting; }

  waitingView(retry: () => void) {
    if (!this.#waiting) return null;
    const localize = this.#panel.hass?.localize;
    const { resources: { catalog }, host, rechecking } = this.#store.value;
    const household = this.#panel.hass?.user?.is_admin === false;
    if (this.#photo && (household || (host.connected && catalog.status === "error" && catalog.problem !== "no-loaded-robot"))) {
      return html`<p role="alert">${household || catalog.problem === "access-required"
        ? translate(localize, "v4_photo_access", "Sign in to Home Assistant as an administrator to view this photo.")
        : translate(localize, "v4_map_load_failed", "Home Assistant couldn't load the map.")}</p>
        ${household ? null : html`<button type="button" class="ms-btn ms-btn--primary" ?disabled=${rechecking} @click=${retry}>${translate(localize, "v4_retry", "Try again")}</button>`}`;
    }
    if (host.waitingForRobot) return html`<p role="status">${translate(localize, "v4_robot_offline_body", "Check the robot's power and Wi-Fi.")}</p>`;
    return html`<p role="status">${translate(localize, "v4_waiting_robot", "Waiting for the robot")}</p>`;
  }

  #wait(value: boolean): void {
    if (this.#waiting === value) return;
    this.#waiting = value;
    this.#panel.requestUpdate();
  }

  cancel(): void {
    this.#wait(false);
    this.#confirmed = false;
    this.#steps = [];
    const link = this.#photo;
    this.#photo = null;
    // Photos may still be reading the gallery after it accepted the target.
    if (this.#store.value.linkedPhoto) this.#store.dispatch({ type: "transition", linkedPhoto: null });
    const current = link && photoLink();
    if (current && link.entryId === current.entryId && link.photoId === current.photoId) forgetPhotoLink();
  }

  hostChanged(): void {
    if (this.#waiting) this.#next();
  }

  check(hash: string): void {
    if (!this.#panel.isConnected) return;
    // Back abandons the pending address. A confirmed draft departure
    // owns its target even if closing the dialog takes the query away.
    if (!hash && (this.#store.value.linkedPhoto || (this.#waiting && !this.#confirmed))) return this.cancel();
    if (hash === "#photo") {
      const photo = photoLink();
      if (!photo || (this.#photo?.photoId === photo.photoId && this.#photo.entryId === photo.entryId)) return;
      this.cancel();
      this.#photo = photo;
      this.#asked = false;
      this.#steps = [{ type: "select-entry", entryId: photo.entryId }, { type: "open-workflow", workflow: "photos" }];
      return this.#next();
    }
    const link = parseSpaceLink(hash);
    if (!link) return;
    this.cancel();
    if (location.hash === hash) forgetSpaceLink();
    this.#steps = link.kind === "room"
      ? [...linkIntents(link), { type: "open-workflow", workflow: "none" }, { room: link.roomId }] : linkIntents(link);
    this.#asked = false;
    this.#next();
  }

  #next(): void {
    const step = this.#steps[0];
    if (this.#following || !this.#panel.isConnected || (!step && !this.#photo)) return;
    const state = this.#store.value;
    if (this.#photo && (this.#panel.hass?.user?.is_admin === false || state.resources.catalog.problem === "access-required")) {
      // A denial closes the gallery and clears its private data. The opener
      // still owns this request until the gallery acknowledges it.
      if (!step) this.#steps = [{ type: "open-workflow", workflow: "photos" }];
      return this.#wait(true);
    }
    if (!step) {
      if (state.linkedPhoto !== this.#photo) this.cancel();
      return;
    }
    if (this.#asked) {
      if (state.dialog === "discardDraft") return;
      if ("room" in step || needsDraftConfirmation(state, step)) return this.cancel();
      if (!landed(state, step)) return;
      this.#asked = false;
      this.#confirmed = true;
      return this.#advance();
    }
    const starting = state.coherence === "booting" || state.coherence === "verifying";
    // Check registration again while a newly selected robot's catalog loads.
    const target = "type" in step && step.type === "select-entry" ? step.entryId : this.#photo?.entryId;
    if (target && !state.robots.some(robot => robot.entryId === target)) {
      // The host publishes the shorter robot list before clearing the old
      // catalog and notices. Report the missing robot after that transition.
      if (robotPending(state, this.#panel.hass, target)
        || (this.#photo && state.selection.entryId === target && state.resources.catalog.problem !== "no-loaded-robot")) return this.#wait(true);
      const missingPhoto = this.#photo;
      this.cancel();
      if (missingPhoto && (!state.notice || state.notice.tone === "success")) {
        this.#store.dispatch({ type: "set-notice", notice: {
          tone: "info", key: "v4_photo_robot_missing", fallback: "Can't open this photo. Its robot is no longer connected to Home Assistant.",
        } });
      }
      return;
    }
    if ("type" in step && step.type === "select-entry") {
      if (this.#photo && landed(state, step)) {
        // A registered placeholder can keep the last robot's entry and map.
        // Wait for that robot only if the notification actually targets it.
        if (!state.host.connected) return this.#wait(true);
        this.#wait(false);
        return this.#advance();
      }
      this.#wait(false);
    } else if (this.#photo) {
      if (state.selection.entryId !== this.#photo.entryId) return this.cancel();
      if (!state.host.connected || !state.optionalUiReady || state.owner?.entryKey !== this.#photo.entryId
        || state.resources.entry?.entryId !== this.#photo.entryId) return this.#wait(true);
      this.#wait(false);
    } else if (starting && !("type" in step && step.type === "open-space" && step.space === "home")) return;
    if ("room" in step ? state.workflow !== "none" : step.type === "open-workflow" && landed(state, step)) {
      return "room" in step ? this.cancel() : this.#advance();
    }
    if ("type" in step && step.type === "select-plan") {
      const plans = state.resources.plans;
      if (plans.status === "loading" || plans.status === "idle") return;
      if (plans.status !== "ready" || spaceOf(state.workflow, state) !== "plans") return this.cancel();
      if (!plans.value?.plans.some((plan) => plan.id === step.planId)) {
        this.#steps = [{ type: "open-workflow", workflow: "plans" }];
        return this.#next();
      }
    }
    this.#following = true;
    void this.#follow(step).then((followed) => {
      this.#following = false;
      if (this.#steps[0] !== step || followed === undefined) return this.#next();
      if (followed) return this.#advance();
      this.#asked = true;
    });
  }

  // The shell judges a draft by the state it has drawn, so each step waits
  // for the store's latest to reach it.
  async #follow(step: Step): Promise<boolean | undefined> {
    await this.#panel.updateComplete;
    const shell = this.#panel.renderRoot.querySelector<MaticMapShellV4>(SHELL_TAG);
    await shell?.updateComplete;
    if (this.#steps[0] !== step || !this.#panel.isConnected) return;
    if (shell) {
      const followed = shell.followLink(step);
      if (followed === null) return void this.cancel();
      return followed;
    }
    // The household view has one space, and only its robot to choose.
    if ("type" in step && step.type === "select-entry") this.#store.dispatch(step);
    return true;
  }

  #advance(): void {
    this.#steps = this.#steps.slice(1);
    // A browser traversal back over a draft confirmation can lose the
    // query before the gallery mounts. Keep its target for this visit only.
    if (!this.#steps.length && this.#photo) {
      const link = this.#photo;
      const state = this.#store.value;
      if (state.workflow === "photos" && state.selection.entryId === link.entryId) {
        this.#store.dispatch({ type: "transition", linkedPhoto: link });
      } else this.cancel();
    }
    this.#next();
  }
}
