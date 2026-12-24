import { html, nothing } from "lit";

/** What happened in bold, then what to do about it: a message's first sentence and the rest. */
export const messageText = (text: string, names: object = {}) => {
  // An invisible space after the punctuation in a name, so "St. Clair" doesn't end the sentence.
  for (const name of Object.values(names)) text = text.replaceAll(name, () => `${name}`.replace(/[.!?]/g, "$&\u200b"));
  const [what, then] = text.split(/(?<=[.!?])\s+(.*)/s);
  return html`<strong>${what}</strong>${then ? html` <span>${then}</span>` : nothing}`;
};
