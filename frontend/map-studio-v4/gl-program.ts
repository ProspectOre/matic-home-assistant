/**
 * Transfer ownership only after both stages link. A failed compilation also
 * fails the link, so the driver can compile both stages before our one check.
 * WebGL keeps attached shaders alive until the program is released.
 */
export function linkProgram(gl: WebGL2RenderingContext, vertex: string, fragment: string, failure: string): WebGLProgram {
  const program = gl.createProgram();
  if (!program) throw new Error(failure);
  try {
    for (const [type, source] of [[gl.VERTEX_SHADER, vertex], [gl.FRAGMENT_SHADER, fragment]] as const) {
      const shader = gl.createShader(type);
      if (!shader) throw new Error(failure);
      try {
        gl.shaderSource(shader, source);
        gl.compileShader(shader);
        gl.attachShader(program, shader);
      } finally {
        gl.deleteShader(shader);
      }
    }
    gl.linkProgram(program);
    if (!gl.getProgramParameter(program, gl.LINK_STATUS)) throw new Error(failure);
    return program;
  } catch (error) {
    gl.deleteProgram(program);
    throw error;
  }
}
