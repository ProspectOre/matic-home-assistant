export async function loadQualityModules(page) {
  const { build } = await import("esbuild");
  const bundle = await build({
    stdin: { contents: `export { EffectController } from "./frontend/map-studio-v4/effects";
      export { WorkspaceStore } from "./frontend/map-studio-v4/state";
      export { createGalleryState, withGalleryRoomPreview } from "./frontend/map-studio-v4-review/gallery-state";
      export { PreferenceStore, preferencesKey } from "./frontend/map-studio-v4/preferences";
      export { PLAN_TOOLS_TAG, PLAN_VIEWS_TAG, PLANS_SPACE_TAG, SHELL_TAG } from "./frontend/map-studio-v4/element-tags";
      export { workspacePoseConnection } from "./tests/browser/workspace_pose_connection.mjs";
      import "./frontend/map-studio-v4/shell";`, resolveDir: process.cwd() },
    bundle: true, format: "esm", write: false,
  });
  await page.route("**/quality-modules.js", (route) => route.fulfill({ contentType: "text/javascript", body: bundle.outputFiles[0].text }));
  await page.goto("/", { waitUntil: "domcontentloaded" });
}
