import { randomUUID } from "node:crypto";
import { fileURLToPath } from "node:url";

export const COMPONENT_ASSETS = fileURLToPath(new URL("../../custom_components/matic_robot/", import.meta.url));

export async function armFirstMapOpportunity(page, panelTag) {
  const markerPath = `/__matic-first-map-${randomUUID()}`;
  const starts = [];
  let startsAtMarker = [];
  const isAssetPath = (path) => path === "/matic_icons.js"
    || path.startsWith("/map_studio_v4/") && path.endsWith(".js");
  page.on("request", (request) => {
    const path = new URL(request.url()).pathname;
    if (path === markerPath) {
      // Playwright delivers request-start events in issue order. Snapshotting
      // at the marker includes scripts still in flight at the first map frame.
      startsAtMarker = [...starts];
    } else if (isAssetPath(path)) starts.push(path);
  });
  await page.route(`**${markerPath}`, (route) => route.fulfill({
    status: 200,
    contentType: "application/json",
    body: JSON.stringify({ starts: startsAtMarker }),
  }));
  await page.evaluate(({ tag, markerPath }) => {
    window.__firstMapObservedResources = [];
    const observer = new PerformanceObserver((records) => {
      window.__firstMapObservedResources.push(...records.getEntries().map(({ name, startTime }) => ({ name, startTime })));
    });
    observer.observe({ type: "resource", buffered: true });
    window.__firstMapOpportunity = new Promise((resolve) => {
      const observe = () => {
        const element = document.querySelector(tag);
        if (!element?.getWorkspaceSnapshot().map.available) {
          requestAnimationFrame(observe);
          return;
        }
        const markerTime = performance.timeOrigin + performance.now();
        void fetch(markerPath, {
          method: "POST",
          cache: "no-store",
          body: JSON.stringify({ markerTime }),
        }).then((response) => response.json()).then(({ starts }) => {
          const completed = performance.getEntriesByType("resource")
            .filter(({ startTime }) => performance.timeOrigin + startTime <= markerTime)
            .map(({ name }) => new URL(name).pathname);
          const observed = window.__firstMapObservedResources
            .filter(({ startTime }) => performance.timeOrigin + startTime <= markerTime)
            .map(({ name }) => new URL(name).pathname);
          resolve([...new Set([...starts, ...completed, ...observed])]
            .filter((path) => path === "/matic_icons.js" || path.startsWith("/map_studio_v4/") && path.endsWith(".js"))
            .sort());
          observer.disconnect();
        });
      };
      requestAnimationFrame(observe);
    });
  }, { tag: panelTag, markerPath });
}

export async function firstMapOpportunityPaths(page) {
  return page.evaluate(() => window.__firstMapOpportunity);
}
