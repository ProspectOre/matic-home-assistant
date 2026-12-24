/** A name in the quotation marks of the page's language, as its translated texts use them. */
export const quoted = (locale: string, name: string): string => {
  const language = locale.slice(0, 2);
  return language === "fr" ? `«\u00a0${name}\u00a0»` : language === "es" ? `“${name}”` : `"${name}"`;
};
