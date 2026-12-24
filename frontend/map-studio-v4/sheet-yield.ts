import type { MaticMapCanvasV4 } from "./map-canvas";

/**
 * Gives the map the space above the Now bar while a card on it needs the room.
 * Returns the undo, which leaves alone a sheet that didn't move, that someone
 * has moved since or that now shows another page.
 */
export const yieldSheet = (canvas: MaticMapCanvasV4): (() => void) => {
  const { optionsSheet: sheet, state } = canvas;
  const previous = sheet?.detent;
  if (!sheet?.narrow || !previous || previous === "peek" || state.fullMap) return () => {};
  const { compact } = sheet;
  // Animating the sheet would keep resizing the fit camera. Keep the floor still for the next tap on the map.
  sheet.setDetent("peek", true);
  return () => {
    if (sheet.narrow && sheet.compact === compact && sheet.detent === "peek"
      && state.workflow === canvas.state.workflow && state.selection.entryId === canvas.state.selection.entryId) {
      sheet.setDetent(previous, true);
    }
  };
};
