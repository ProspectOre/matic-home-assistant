import { html, type TemplateResult } from "lit";

/** Substitute a room name or list into translated text with its own text direction. */
export const VALUE_MARK = "\u0000";

export const isolatedValue = (text: string, value: string | number): string | TemplateResult => {
  const [first, ...rest] = text.split(VALUE_MARK);
  return rest.length ? html`${first}${rest.map((part) => html`<bdi dir="auto">${value}</bdi>${part}`)}` : text;
};
