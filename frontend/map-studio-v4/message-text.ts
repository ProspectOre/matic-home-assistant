import { html, nothing } from "lit";

/** A name for a message, with an invisible space after its punctuation so "St. Clair" doesn't end the sentence. */
export const inMessage = (name: string) => name.replace(/[.!?]/g, "$&\u200b");

/** What happened in bold, then what to do about it: a message's first sentence and the rest. */
export const messageText = (text: string, names: object = {}) => {
  for (const name of Object.values(names)) text = text.replaceAll(name, () => inMessage(`${name}`));
  const [what, then] = text.split(/(?<=[.!?])\s+(.*)/s);
  return html`<strong>${what}</strong>${then ? html` <span>${then}</span>` : nothing}`;
};
