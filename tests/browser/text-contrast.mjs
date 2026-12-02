// Measure text on solid CSS surfaces, including translucent controls in a shadow tree.
export const textContrastRatios = (locator) => locator.evaluateAll((elements) => {
  const canvas = document.createElement("canvas");
  canvas.width = canvas.height = 1;
  const context = canvas.getContext("2d", { willReadFrequently: true });
  const paint = (cssColor) => {
    context.fillStyle = cssColor;
    context.fillRect(0, 0, 1, 1);
  };
  const channel = (byte) => {
    const value = byte / 255;
    return value <= 0.04045 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4;
  };
  const luminance = () => {
    const [r, g, b] = context.getImageData(0, 0, 1, 1).data;
    return 0.2126 * channel(r) + 0.7152 * channel(g) + 0.0722 * channel(b);
  };

  return elements.map((element) => {
    const backgrounds = [];
    for (let node = element; node; node = node.assignedSlot ?? node.parentElement ?? node.getRootNode().host) {
      backgrounds.push(getComputedStyle(node).backgroundColor);
    }
    paint("white");
    for (const color of backgrounds.reverse()) paint(color);
    const background = luminance();
    paint(getComputedStyle(element).color);
    const foreground = luminance();
    return (Math.max(foreground, background) + 0.05) / (Math.min(foreground, background) + 0.05);
  });
});
