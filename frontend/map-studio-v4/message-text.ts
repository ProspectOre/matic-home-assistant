import { html, nothing } from "lit";

/** What happened in bold, then what to do about it: a message's first sentence and the rest. */
export const messageText = (text: string) => {
  const [what, then] = text.split(/(?<=[.!?])\s+(.*)/s);
  return html`<strong>${what}</strong>${then ? html` <span>${then}</span>` : nothing}`;
};
