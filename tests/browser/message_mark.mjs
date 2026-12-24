/** The icon a stylesheet draws before a message: its color, and whether it has a shape. */
export const mark = (message) => message.evaluate((element) => {
  const style = getComputedStyle(element, "::before");
  return { color: style.backgroundColor, drawn: style.maskImage.startsWith("url(") && style.content !== "none" };
});

/** The color a token has where the message is. */
export const tokenColor = (message, token) => message.evaluate((element, name) => {
  const probe = element.appendChild(document.createElement("i"));
  probe.style.color = `var(${name})`;
  const { color } = getComputedStyle(probe);
  probe.remove();
  return color;
}, token);
