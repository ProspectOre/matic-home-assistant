import assert from "node:assert/strict";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { build } from "esbuild";

const { outputFiles } = await build({
  stdin: {
    contents: `
      export { RendererGl } from "./renderer-gl";
      export { RobotMesh } from "./robot-model";
      export { OverlayGeometry } from "./overlay-geometry";
      export { SurfaceGeometry } from "./surface-geometry";
    `,
    resolveDir: fileURLToPath(new URL("../../frontend/map-studio-v4", import.meta.url)),
    loader: "ts",
  },
  bundle: true, write: false, platform: "node", format: "esm", target: "es2022",
});
const { RendererGl, RobotMesh, OverlayGeometry, SurfaceGeometry } = await import(
  `data:text/javascript;base64,${Buffer.from(outputFiles[0].text).toString("base64")}`,
);

// Track ownership even when a driver refuses one allocation partway through
// a constructor. No draw calls or GPU memory estimates are involved.
function context(failure) {
  const live = new Set();
  const seen = new Map();
  const fails = name => {
    const count = (seen.get(name) ?? 0) + 1;
    seen.set(name, count);
    return failure === `${name} ${count}`;
  };
  const gl = {
    VERTEX_SHADER: 1, FRAGMENT_SHADER: 2, LINK_STATUS: 3, COMPILE_STATUS: 4,
    shaderSource() {}, compileShader() {}, attachShader() {}, linkProgram() {},
    getProgramParameter: () => !fails("link"),
    getShaderParameter: () => { fails("compile check"); return true; },
    getUniformLocation: () => null, bindBuffer() {}, bindVertexArray() {}, bufferData() {},
    bindTexture() {}, texParameteri() {}, enableVertexAttribArray() {}, vertexAttribPointer() {},
    vertexAttribIPointer() {}, vertexAttribDivisor() {}, enable() {}, depthFunc() {}, blendFuncSeparate() {},
  };
  for (const name of ["Program", "Shader", "Buffer", "VertexArray", "Texture"]) {
    gl[`create${name}`] = () => {
      if (fails(name)) return null;
      const resource = { name };
      live.add(resource);
      return resource;
    };
    gl[`delete${name}`] = resource => {
      if (resource === null) return;
      assert.equal(resource.name, name);
      assert.ok(live.delete(resource), `released ${name} twice`);
    };
  }
  return { gl, seen, live: () => [...live].map(resource => resource.name) };
}

const programs = [
  ["points", gl => {
    const points = new RendererGl();
    // The renderer controller releases partially initialised point resources
    // before switching to Canvas 2D.
    try { points.init({ getContext: () => gl }); } finally { points.release(); }
  }, ["Buffer 1", "VertexArray 1"]],
  ["surface", gl => new SurfaceGeometry(gl).dispose(), []],
  ["robot", gl => new RobotMesh(gl).dispose(), ["VertexArray 1", "Buffer 1", "Buffer 2"]],
  ["overlays", gl => new OverlayGeometry(gl).dispose(), ["link 3", "Buffer 2", "VertexArray 3", "Texture 1"]],
];
for (const [name, construct, resources] of programs) {
  for (const failure of ["Program 1", "Shader 1", "Shader 2", "link 1", ...resources]) {
    test(`${name} releases every handle if ${failure} fails`, () => {
      const { gl, live } = context(failure);
      assert.throws(() => construct(gl), /failed|unavailable/u);
      assert.deepEqual(live(), []);
    });
  }
  test(`${name} checks the linked program without waiting on individual shaders`, () => {
    const { gl, live, seen } = context();
    construct(gl);
    assert.equal(seen.get("link"), name === "overlays" ? 3 : 1);
    assert.equal(seen.has("compile check"), false);
    assert.deepEqual(live(), []);
  });
}
