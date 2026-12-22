import { LitElement, css, html, nothing, type PropertyValues } from "lit";
import { tokens } from "./tokens";

const RUN_PICTURE_TAG = "matic-run-picture-v4";

/**
 * The robot's map of one clean, small, at the end of its Activity row. It is
 * asked for when the row is first seen, or seen again without a picture, and
 * once an empty `src` says a failed read can be tried again. A
 * clean the robot kept no picture of shows nothing in the same space, so a
 * late picture never moves the text. The row names the clean and its details
 * hold the large, described picture, so this one is hidden from screen readers.
 */
export class MaticRunPictureV4 extends LitElement {
  static override properties = {
    picture: { attribute: false },
    src: { attribute: false },
    ask: { attribute: false },
  };

  static override styles = [tokens, css`
:host { flex: none; display: block; inline-size: 3rem; block-size: 3rem; }
img { display: block; box-sizing: border-box; inline-size: 100%; block-size: 100%; padding: .125rem; object-fit: contain; border-radius: var(--ms-radius-sm); background: var(--ms-surface-sunken); }
img[hidden] { display: none; }
`];

  picture = "";
  src: string | undefined;
  ask: (picture: string) => void = () => {};
  #seen = false;
  readonly #observer = new IntersectionObserver((entries) => {
    this.#seen = entries.at(-1)?.isIntersecting === true;
    this.#request();
  });

  /** Also asked with a picture, which marks it as in use (readRunThumbnail). */
  #request(): void {
    if (this.#seen && this.picture) this.ask(this.picture);
  }

  override connectedCallback(): void {
    super.connectedCallback();
    this.setAttribute("aria-hidden", "true");
    this.#observer.observe(this);
  }

  override disconnectedCallback(): void {
    super.disconnectedCallback();
    this.#observer.disconnect();
    this.#seen = false;
  }

  protected override updated(changed: PropertyValues<this>): void {
    if (changed.has("picture") || (changed.has("src") && (changed.get("src") || this.src === ""))) this.#request();
  }

  protected override render() {
    return this.src ? html`<img src=${this.src} alt=""
      @error=${(event: Event) => { (event.currentTarget as HTMLImageElement).hidden = true; }}
      @load=${(event: Event) => { (event.currentTarget as HTMLImageElement).hidden = false; }}>` : nothing;
  }
}

if (!customElements.get(RUN_PICTURE_TAG)) customElements.define(RUN_PICTURE_TAG, MaticRunPictureV4);
