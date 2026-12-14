// Keep DOM and persisted order unchanged until the pointer is released.
export function dragListRow(event: PointerEvent, selector: string, commit: (distance: number) => void) {
  const handle = event.currentTarget as HTMLElement;
  const row = handle.closest<HTMLElement>(selector);
  const group = row?.parentElement;
  if (!row || !group || !event.isPrimary || event.button !== 0 || group.querySelector("[data-dragging]")) return;
  event.stopPropagation();
  event.preventDefault();
  handle.setPointerCapture(event.pointerId);
  const rows = [...group.querySelectorAll<HTMLElement>(selector)];
  const start = rows.indexOf(row);
  const top = group.getBoundingClientRect().top;
  const boxes = rows.map(item => item.getBoundingClientRect());
  const origin = boxes[start]!;
  const gap = parseFloat(getComputedStyle(group).rowGap) || 0;
  const scroll = scrollParent(group);
  const listeners = new AbortController();
  const options = { signal: listeners.signal };
  let target = start;
  let y = event.clientY;
  let frame = 0;
  row.dataset.dragging = "";
  const valid = () => group.isConnected && rows.length === group.querySelectorAll(selector).length
    && rows.every((item, i) => group.children[i] === item) && row.contains(handle);
  const paint = () => {
    cancelAnimationFrame(frame);
    if (!valid()) return finish(false);
    if (scroll && scroll.scrollHeight > scroll.clientHeight) {
      const bounds = scroll.getBoundingClientRect();
      const before = scroll.scrollTop;
      scroll.scrollTop += y < bounds.top + 28 ? -6 : y > bounds.bottom - 28 ? 6 : 0;
      if (scroll.scrollTop !== before) frame = requestAnimationFrame(paint);
    }
    const dy = y - event.clientY + top - group.getBoundingClientRect().top;
    target = start;
    for (const [i, box] of boxes.entries()) {
      if (i < start && origin.top + dy < box.top + box.height / 2) target = Math.min(i, target);
      if (i > start && origin.bottom + dy > box.top + box.height / 2) target = i;
    }
    rows.forEach((item, i) => {
      const shift = i === start ? Math.max(boxes[0]!.top - origin.top, Math.min(boxes.at(-1)!.bottom - origin.bottom, dy))
        : i >= target && i < start ? origin.height + gap : i > start && i <= target ? -origin.height - gap : 0;
      item.style.translate = "0 " + shift + "px";
    });
  };
  const finish = (save: boolean) => {
    listeners.abort();
    cancelAnimationFrame(frame);
    delete row.dataset.dragging;
    for (const item of rows) item.style.removeProperty("translate");
    if (handle.hasPointerCapture(event.pointerId)) handle.releasePointerCapture(event.pointerId);
    if (save && target !== start && valid()) commit(target - start);
  };
  const cancel = () => finish(false);
  handle.addEventListener("pointermove", e => {
    if (e.pointerId !== event.pointerId) return;
    y = e.clientY;
    paint();
  }, options);
  handle.addEventListener("pointerup", e => {
    if (e.pointerId === event.pointerId) finish(true);
  }, options);
  handle.addEventListener("lostpointercapture", cancel, options);
  handle.addEventListener("pointercancel", cancel, options);
  // A removed grip can lose capture without receiving the release.
  window.addEventListener("pointerup", e => {
    if (e.pointerId === event.pointerId) cancel();
  }, options);
  window.addEventListener("blur", cancel, options);
  window.addEventListener("keydown", e => {
    if (e.key === "Escape") { e.stopPropagation(); cancel(); }
  }, { ...options, capture: true });
}

function scrollParent(group: HTMLElement): HTMLElement | null {
  let node: Element | null = group;
  while (node) {
    if (node instanceof HTMLElement && node.scrollHeight > node.clientHeight
      && /auto|scroll/.test(getComputedStyle(node).overflowY)) return node;
    const root = node.getRootNode();
    node = node.parentElement ?? (root instanceof ShadowRoot ? root.host : null);
  }
  return null;
}
