import type { Mat3, View3DProjection } from './view3d';

/**
 * Reorders a row-major `Mat3` into the column-major layout WebGL expects. WebGL1 cannot transpose
 * inside `uniformMatrix3fv`, so the transpose is done here with `transpose = false`.
 */
export function mat3ToColumnMajor(m: Mat3): Float32Array {
  return new Float32Array([m[0], m[3], m[6], m[1], m[4], m[7], m[2], m[5], m[8]]);
}

const VERTEX_SHADER = `
attribute vec2 aPosition;
void main() {
  gl_Position = vec4(aPosition, 0.0, 1.0);
}
`;

// One sample per output pixel: map the fragment's canvas position through the inverse homography
// and discard anything that leaves the prepared layer. A per-strip affine approximation cannot be
// seamless; a single projective sample is.
const FRAGMENT_SHADER = `
precision highp float;
uniform sampler2D uLayer;
uniform mat3 uInverse;
uniform vec2 uLayerSize;
uniform vec2 uOutputSize;

void main() {
  // gl_FragCoord is bottom-up; the layer and canvas are top-down.
  float canvasX = gl_FragCoord.x;
  float canvasY = uOutputSize.y - gl_FragCoord.y;
  vec3 p = uInverse * vec3(canvasX, canvasY, 1.0);
  if (p.z <= 1e-6) discard;
  vec2 src = p.xy / p.z;
  if (src.x < 0.0 || src.y < 0.0 || src.x > uLayerSize.x || src.y > uLayerSize.y) discard;
  gl_FragColor = texture2D(uLayer, src / uLayerSize);
}
`;

interface WarpState {
  canvas: HTMLCanvasElement;
  gl: WebGLRenderingContext;
  program: WebGLProgram;
  buffer: WebGLBuffer;
  texture: WebGLTexture;
  inverseLocation: WebGLUniformLocation;
  layerSizeLocation: WebGLUniformLocation;
  outputSizeLocation: WebGLUniformLocation;
  layerLocation: WebGLUniformLocation;
  textureWidth: number;
  textureHeight: number;
}

/**
 * Lazily initialized WebGL state. Kept module-scoped so a continuous preview reuses one context,
 * one program and one texture instead of allocating per frame. Nothing is created at import time.
 */
let state: WarpState | null = null;

function compileShader(
  gl: WebGLRenderingContext,
  type: number,
  source: string,
): WebGLShader | null {
  const shader = gl.createShader(type);
  if (!shader) return null;
  gl.shaderSource(shader, source);
  gl.compileShader(shader);
  if (!gl.getShaderParameter(shader, gl.COMPILE_STATUS)) {
    gl.deleteShader(shader);
    return null;
  }
  return shader;
}

function createState(width: number, height: number): WarpState | null {
  const canvas = document.createElement('canvas');
  canvas.width = width;
  canvas.height = height;
  const gl = canvas.getContext('webgl', {
    alpha: true,
    premultipliedAlpha: true,
    antialias: false,
    depth: false,
    stencil: false,
    preserveDrawingBuffer: false,
  }) as WebGLRenderingContext | null;
  if (!gl) return null;

  const vertexShader = compileShader(gl, gl.VERTEX_SHADER, VERTEX_SHADER);
  const fragmentShader = compileShader(gl, gl.FRAGMENT_SHADER, FRAGMENT_SHADER);
  if (!vertexShader || !fragmentShader) {
    if (vertexShader) gl.deleteShader(vertexShader);
    if (fragmentShader) gl.deleteShader(fragmentShader);
    return null;
  }

  const program = gl.createProgram();
  if (!program) {
    gl.deleteShader(vertexShader);
    gl.deleteShader(fragmentShader);
    return null;
  }
  gl.attachShader(program, vertexShader);
  gl.attachShader(program, fragmentShader);
  gl.linkProgram(program);
  gl.deleteShader(vertexShader);
  gl.deleteShader(fragmentShader);
  if (!gl.getProgramParameter(program, gl.LINK_STATUS)) {
    gl.deleteProgram(program);
    return null;
  }

  const buffer = gl.createBuffer();
  const texture = gl.createTexture();
  const inverseLocation = gl.getUniformLocation(program, 'uInverse');
  const layerSizeLocation = gl.getUniformLocation(program, 'uLayerSize');
  const outputSizeLocation = gl.getUniformLocation(program, 'uOutputSize');
  const layerLocation = gl.getUniformLocation(program, 'uLayer');
  if (
    !buffer ||
    !texture ||
    !inverseLocation ||
    !layerSizeLocation ||
    !outputSizeLocation ||
    !layerLocation
  ) {
    if (buffer) gl.deleteBuffer(buffer);
    if (texture) gl.deleteTexture(texture);
    gl.deleteProgram(program);
    return null;
  }

  // Fullscreen triangle: covers clip space with a single primitive and no index buffer.
  gl.bindBuffer(gl.ARRAY_BUFFER, buffer);
  gl.bufferData(
    gl.ARRAY_BUFFER,
    new Float32Array([-1, -1, 3, -1, -1, 3]),
    gl.STATIC_DRAW,
  );

  gl.bindTexture(gl.TEXTURE_2D, texture);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);

  return {
    canvas,
    gl,
    program,
    buffer,
    texture,
    inverseLocation,
    layerSizeLocation,
    outputSizeLocation,
    layerLocation,
    textureWidth: 0,
    textureHeight: 0,
  };
}

function disposeState(): void {
  if (!state) return;
  const { gl, program, buffer, texture } = state;
  gl.deleteBuffer(buffer);
  gl.deleteTexture(texture);
  gl.deleteProgram(program);
  state = null;
}

/**
 * Composites the prepared layer through one projective WebGL pass onto the destination canvas.
 * Returns `false` when the GPU path is unavailable — no DOM, no WebGL context, a lost context, a
 * zero size, or a layer beyond `MAX_TEXTURE_SIZE` — so the caller can use the strip fallback.
 * Never throws.
 */
export function compositeProjectedLayerGpu(
  ctx: CanvasRenderingContext2D,
  layer: HTMLCanvasElement,
  projection: View3DProjection,
): boolean {
  if (typeof document === 'undefined' || typeof document.createElement !== 'function') {
    return false;
  }
  const outputWidth = projection.outputWidth;
  const outputHeight = projection.outputHeight;
  const layerWidth = layer.width;
  const layerHeight = layer.height;
  if (
    !(outputWidth > 0) ||
    !(outputHeight > 0) ||
    !(layerWidth > 0) ||
    !(layerHeight > 0)
  ) {
    return false;
  }

  try {
    let warp = state;
    if (warp && (warp.canvas.width !== outputWidth || warp.canvas.height !== outputHeight)) {
      warp.canvas.width = outputWidth;
      warp.canvas.height = outputHeight;
    }
    if (!warp) {
      warp = createState(outputWidth, outputHeight);
      if (!warp) return false;
      state = warp;
    }

    const gl = warp.gl;
    if (gl.isContextLost()) {
      disposeState();
      return false;
    }
    const maxTexture = gl.getParameter(gl.MAX_TEXTURE_SIZE) as number;
    if (layerWidth > maxTexture || layerHeight > maxTexture) {
      return false;
    }

    gl.bindTexture(gl.TEXTURE_2D, warp.texture);
    gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, true);
    if (warp.textureWidth !== layerWidth || warp.textureHeight !== layerHeight) {
      gl.texImage2D(
        gl.TEXTURE_2D,
        0,
        gl.RGBA,
        layerWidth,
        layerHeight,
        0,
        gl.RGBA,
        gl.UNSIGNED_BYTE,
        null,
      );
      warp.textureWidth = layerWidth;
      warp.textureHeight = layerHeight;
    }
    gl.texSubImage2D(
      gl.TEXTURE_2D,
      0,
      0,
      0,
      gl.RGBA,
      gl.UNSIGNED_BYTE,
      layer,
    );

    gl.viewport(0, 0, outputWidth, outputHeight);
    gl.disable(gl.BLEND);
    gl.clearColor(0, 0, 0, 0);
    gl.clear(gl.COLOR_BUFFER_BIT);

    gl.useProgram(warp.program);
    gl.bindBuffer(gl.ARRAY_BUFFER, warp.buffer);
    const positionLocation = gl.getAttribLocation(warp.program, 'aPosition');
    gl.enableVertexAttribArray(positionLocation);
    gl.vertexAttribPointer(positionLocation, 2, gl.FLOAT, false, 0, 0);

    gl.activeTexture(gl.TEXTURE0);
    gl.bindTexture(gl.TEXTURE_2D, warp.texture);
    gl.uniform1i(warp.layerLocation, 0);
    gl.uniformMatrix3fv(warp.inverseLocation, false, mat3ToColumnMajor(projection.inverse));
    gl.uniform2f(warp.layerSizeLocation, layerWidth, layerHeight);
    gl.uniform2f(warp.outputSizeLocation, outputWidth, outputHeight);

    gl.drawArrays(gl.TRIANGLES, 0, 3);

    ctx.save();
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.drawImage(warp.canvas, 0, 0);
    ctx.restore();
    return true;
  } catch {
    disposeState();
    return false;
  }
}
