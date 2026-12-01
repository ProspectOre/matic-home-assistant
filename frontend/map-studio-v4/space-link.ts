import type { LitElement } from "lit";
import type { WorkspaceIntent, WorkspaceState } from "./contracts";
import { needsDraftConfirmation } from "./draft-navigation";
import { SHELL_TAG } from "./element-tags";
import type { MaticMapShellV4 } from "./shell";
import { spaceOf } from "./spaces";
import type { WorkspaceStore } from "./state";

/**
 * A link into the panel (docs/redesign/structure.md): `#home`, `#plans`,
 * `#plans/{id}`, `#activity`, `#activity/{run id}` or `#room/{id}`. Repairs
 * and the device page open them. The review stage's `#w=…&h=…&step=N` is none.
 */
export type SpaceLink =
  | { readonly kind: "home" }
  | { readonly kind: "plans"; readonly planId: string | null }
  | { readonly kind: "activity"; readonly runId: string | null }
  | { readonly kind: "room"; readonly roomId: string };

type LinkIntent = Extract<WorkspaceIntent, { type: "open-space" | "select-plan" | "open-run" }>;
/** One step of following a link: an intent, or the room whose card the map opens. */
type Step = LinkIntent | { readonly room: string };

const LINK = /^#(?:(home)|(plans|activity)(?:\/(.+))?|room\/(.+))$/u;

export const parseSpaceLink = (hash: string): SpaceLink | null => {
  const [, home, space, id, room] = LINK.exec(hash) ?? [];
  try {
    if (home) return { kind: "home" };
    if (room) return { kind: "room", roomId: decodeURIComponent(room) };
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
  const space = link.kind === "room" ? "home" : link.kind;
  const open: LinkIntent = { type: "open-space", space };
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

/** Whether the store shows the step done: its space open, its plan chosen or Cleaning history open. */
const landed = (state: WorkspaceState, step: LinkIntent): boolean =>
  step.type === "open-space" ? spaceOf(state.workflow, state) === step.space
    : step.type === "select-plan" ? state.workflow === "plan" && state.selection.planId === step.planId
      : state.workflow === "runs";

/**
 * Follows the address's link once the panel knows where it is, one step at a
 * time, each through the shell as a tap would: a link wins over a Try again
 * reload's workflow, and one that would leave a dirty draft asks first. Keep
 * editing drops the link; Discard or a save lets the shell finish the step
 * that asked, and the rest follow. A plan opens only once the plans are read
 * and only if it is there, and a run or room that is gone opens nothing, so
 * an unknown id stays at its space's root without a notice. The link leaves
 * the address as it is read.
 */
export class SpaceLinkOpener {
  readonly #store: WorkspaceStore;
  readonly #panel: LitElement;
  #steps: readonly Step[] = [];
  #asked = false;
  #following = false;

  constructor(store: WorkspaceStore, panel: LitElement) {
    this.#store = store;
    this.#panel = panel;
    store.subscribe(() => this.#next());
  }

  check(): void {
    const link = parseSpaceLink(location.hash);
    if (!link) return;
    forgetSpaceLink();
    this.#steps = link.kind === "room" ? [...linkIntents(link), { room: link.roomId }] : linkIntents(link);
    this.#asked = false;
    this.#next();
  }

  #next(): void {
    const step = this.#steps[0];
    if (!step || this.#following) return;
    const state = this.#store.value;
    if (this.#asked) {
      if (state.dialog === "discardDraft") return;
      if ("room" in step || needsDraftConfirmation(state, step)) return this.#done();
      if (!landed(state, step)) return;
      this.#asked = false;
      return this.#advance();
    }
    if (state.coherence === "booting" || state.coherence === "verifying") return;
    if ("type" in step && step.type === "select-plan") {
      const plans = state.resources.plans;
      if (plans.status === "loading" || plans.status === "idle") return;
      if (plans.status !== "ready" || spaceOf(state.workflow, state) !== "plans"
        || !plans.value?.plans.some((plan) => plan.id === step.planId)) return this.#done();
    }
    this.#following = true;
    void this.#follow(step).then((followed) => {
      this.#following = false;
      if (this.#steps[0] !== step) return this.#next();
      if (followed) return this.#advance();
      this.#asked = true;
    });
  }

  // The shell judges a draft by the state it has drawn, so each step waits
  // for the store's latest to reach it.
  async #follow(step: Step): Promise<boolean> {
    await this.#panel.updateComplete;
    const shell = this.#panel.renderRoot.querySelector<MaticMapShellV4>(SHELL_TAG);
    await shell?.updateComplete;
    return shell?.followLink(step) ?? true;
  }

  #advance(): void {
    this.#steps = this.#steps.slice(1);
    this.#next();
  }

  #done(): void {
    this.#steps = [];
  }
}
