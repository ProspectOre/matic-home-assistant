import { build } from "esbuild";

export async function loadRenderer(page) {
  const bundle = await build({
    stdin: {
      contents: 'export { RendererController } from "./frontend/map-studio-v4/renderer-controller"; export { WorkspaceStore, topView } from "./frontend/map-studio-v4/state"; export { createGalleryState } from "./frontend/map-studio-v4-review/gallery-state";',
      resolveDir: process.cwd(),
    },
    bundle: true,
    format: "esm",
    write: false,
  });
  await page.route("**/map-studio-v4-gpu-upload.js", (route) => route.fulfill({
    contentType: "text/javascript",
    body: bundle.outputFiles[0].text,
  }));
  await page.goto("/", { waitUntil: "domcontentloaded" });
  await page.evaluate(async () => {
    const constants = {
      ARRAY_BUFFER: 0x8892, DYNAMIC_DRAW: 0x88e8, STATIC_DRAW: 0x88e4,
      COPY_READ_BUFFER: 0x8f36, COPY_WRITE_BUFFER: 0x8f37, NO_ERROR: 0,
      OUT_OF_MEMORY: 0x0505,
      VERTEX_SHADER: 0x8b31, FRAGMENT_SHADER: 0x8b30, COMPILE_STATUS: 0x8b81,
      LINK_STATUS: 0x8b82, UNSIGNED_SHORT: 0x1403, UNSIGNED_BYTE: 0x1401,
      DEPTH_TEST: 0x0b71, LEQUAL: 0x0203, BLEND: 0x0be2, SRC_ALPHA: 0x0302,
      ONE_MINUS_SRC_ALPHA: 0x0303, COLOR_BUFFER_BIT: 0x4000,
      DEPTH_BUFFER_BIT: 0x0100, POINTS: 0x0000,
    };
    const contexts = [];
    const nativeRequestAnimationFrame = window.requestAnimationFrame.bind(window);
    let frame = 0;
    window.requestAnimationFrame = (callback) => nativeRequestAnimationFrame((time) => {
      frame += 1;
      callback(time);
    });
    const originalGetContext = HTMLCanvasElement.prototype.getContext;
    HTMLCanvasElement.prototype.getContext = function (kind, options) {
      if (kind !== "webgl2") return originalGetContext.call(this, kind, options);
      let objects = 0;
      const context = {
        id: contexts.length + 1,
        calls: [],
        boundBuffer: null,
        currentVertexArray: null,
        vertexArrayBuffers: new Map(),
        vertexArrayLayouts: new Map(),
        vertexArrayAttributes: new Map(),
        initializedBytes: new Map(),
        buffers: new Map(),
        errors: [],
        failNextCreateBuffer: false,
        failNextAllocation: false,
        failNextSubData: false,
        createBuffer() {
          if (this.failNextCreateBuffer) {
            this.failNextCreateBuffer = false;
            return null;
          }
          const buffer = { context: this.id, id: `${this.id}:${objects += 1}` };
          this.initializedBytes.set(buffer.id, 0);
          this.buffers.set(buffer.id, new Uint8Array());
          return buffer;
        },
        createVertexArray() { return { id: `${this.id}:vao:${objects += 1}` }; },
        createShader() { return {}; },
        createProgram() { return {}; },
        getShaderParameter() { return true; },
        getProgramParameter() { return true; },
        getUniformLocation() { return {}; },
        bindVertexArray(vertexArray) { this.currentVertexArray = vertexArray; },
        bindBuffer(target, buffer) { this.boundBuffer = buffer; },
        vertexAttribIPointer(index, size, type, stride, offset) {
          if (this.currentVertexArray) {
            this.vertexArrayBuffers.set(this.currentVertexArray.id, this.boundBuffer);
            if (index === 0) this.vertexArrayLayouts.set(this.currentVertexArray.id, { stride, offset });
            const attributes = this.vertexArrayAttributes.get(this.currentVertexArray.id) ?? {};
            attributes[index] = { size, type, stride, offset, integer: true };
            this.vertexArrayAttributes.set(this.currentVertexArray.id, attributes);
          }
        },
        vertexAttribPointer(index, size, type, normalized, stride, offset) {
          if (this.currentVertexArray) {
            this.vertexArrayBuffers.set(this.currentVertexArray.id, this.boundBuffer);
            const attributes = this.vertexArrayAttributes.get(this.currentVertexArray.id) ?? {};
            attributes[index] = { size, type, normalized, stride, offset, integer: false };
            this.vertexArrayAttributes.set(this.currentVertexArray.id, attributes);
          }
        },
        bufferData(target, bytes, usage) {
          // Point storage is allocated by size; the overlay geometry's own buffers take whole arrays and are not counted.
          if (typeof bytes !== "number") return void this.buffers.delete(this.boundBuffer?.id);
          if (this.failNextAllocation) {
            this.failNextAllocation = false;
            this.errors.push(constants.OUT_OF_MEMORY);
          } else {
            this.buffers.set(this.boundBuffer?.id, new Uint8Array(bytes));
          }
          this.initializedBytes.set(this.boundBuffer?.id, 0);
          this.calls.push({ type: "allocate", buffer: this.boundBuffer?.id, bytes, frame });
        },
        bufferSubData(target, offset, data) {
          if (this.failNextSubData) {
            this.failNextSubData = false;
            this.errors.push(constants.OUT_OF_MEMORY);
            this.calls.push({ type: "chunk-error", buffer: this.boundBuffer?.id, offset, bytes: data.byteLength, frame });
            return;
          }
          const end = offset + data.byteLength;
          this.initializedBytes.set(this.boundBuffer?.id, Math.max(this.initializedBytes.get(this.boundBuffer?.id) ?? 0, end));
          this.buffers.get(this.boundBuffer?.id)?.set(new Uint8Array(data.buffer, data.byteOffset, data.byteLength), offset);
          this.calls.push({ type: "chunk", buffer: this.boundBuffer?.id, offset, bytes: data.byteLength, frame });
        },
        copyBufferSubData(readTarget, writeTarget, readOffset, writeOffset, size) {
          const source = this.boundReadBuffer;
          const target = this.boundWriteBuffer;
          if (!source || !target || readOffset + size > (this.buffers.get(source.id)?.length ?? 0)
            || readOffset + size > (this.initializedBytes.get(source.id) ?? 0)
            || writeOffset + size > (this.buffers.get(target.id)?.length ?? 0)) {
            this.errors.push(constants.OUT_OF_MEMORY);
            return;
          }
          this.buffers.get(target.id).set(this.buffers.get(source.id).subarray(readOffset, readOffset + size), writeOffset);
          this.initializedBytes.set(target.id, Math.max(this.initializedBytes.get(target.id) ?? 0, writeOffset + size));
          this.calls.push({ type: "copy", source: source.id, buffer: target.id, offset: writeOffset, bytes: size, frame });
        },
        deleteBuffer(buffer) { this.calls.push({ type: "delete", buffer: buffer?.id, frame }); this.buffers.delete(buffer?.id); },
        getError() { return this.errors.shift() ?? constants.NO_ERROR; },
        get liveBufferCount() { return this.buffers.size; },
        drawArrays(mode, first, count) {
          if (mode !== constants.POINTS) return; // The overlay geometry draws triangles, not the uploaded scene.
          const buffer = this.vertexArrayBuffers.get(this.currentVertexArray?.id);
          const initialized = this.initializedBytes.get(buffer?.id) ?? 0;
          const { stride = 8, offset = 0 } = this.vertexArrayLayouts.get(this.currentVertexArray?.id) ?? {};
          const end = offset + (first + count - 1) * stride + 8;
          this.calls.push({ type: "draw", first, count, stride, offset,
            valid: count === 0 || end <= initialized,
            attributes: { ...this.vertexArrayAttributes.get(this.currentVertexArray?.id) }, frame });
        },
      };
      context.bindBuffer = (target, buffer) => {
        context.boundBuffer = buffer;
        if (target === constants.COPY_READ_BUFFER) context.boundReadBuffer = buffer;
        if (target === constants.COPY_WRITE_BUFFER) context.boundWriteBuffer = buffer;
      };
      const gl = new Proxy(context, { get(target, key) {
        if (key in target) return target[key];
        if (key in constants) return constants[key];
        return () => {};
      } });
      contexts.push(gl);
      return gl;
    };
    const { RendererController, createGalleryState, WorkspaceStore, topView } = await import("/map-studio-v4-gpu-upload.js");
    window.__gpuUploadHarness = { RendererController, createGalleryState, WorkspaceStore, topView, contexts };
  });
}
