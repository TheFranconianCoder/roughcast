# ADR 0008: The tilted window is a timed annotation

## Status

Accepted (2026-12-04)

## Context

Roughcast previews and exports share one canvas renderer (ADR 0003: the browser renders, the
server finishes). A 3D view that must appear in the exported video therefore cannot be a CSS-only
preview transform. Canvas 2D has no perspective transform, so a tilted plane needs an explicit
projection step.

The intended effect is narrower than tilting the whole output: the framed window — video body,
chrome, shadow, border and the annotations attached to it — is viewed from a slight angle, while
the frame background stays flat. A single project-wide switch cannot express "tilt only this part
of the take", so the effect is timed like every other annotation.

Annotations are positioned against the body and must follow the window plane. The editor also has
to keep selection and pointer dragging accurate on the projected window.

## Rules & Solutions

- **A timed annotation, not a project switch ->** Store the effect as a `view3d` annotation in
  `project.annotations` with `startMs`, `endMs`, `yaw`, `pitch` and the shared `enterMs`/`exitMs`.
  It is autosaved, participates in undo/redo, appears in the timeline and the element list, and
  supports selection, deletion, timing edits and edge links. Do not put the angles in
  `localStorage`, a CSS class or a removed project-wide tilt field.
- **Ramp in and out ->** Resolve the visible pose from the annotation: for a single active range,
  yaw and pitch ramp from flat (0/0) to the stored angles over `enterMs` after the start, hold, and
  ramp back to flat over `exitMs` before the end. Outside the range the render is flat. A single
  active range is exactly flat at its edges; when ranges overlap, the cross-fade rule below
  applies.
- **Same-kind overlaps cross-fade ->** Fold the active `view3d` annotations in start order (stable
  by array index on a tie): each one lerps the folded pose toward its angles by its own ramp weight
  (`min(enter, exit)`). A single range still ramps from flat; an overlapping range starts from the
  pose already on screen and hands back to the older range on exit. Do not snap to flat at an
  overlap boundary. Inside a range the folded pose is returned even when it is exactly flat; return
  no pose only outside every range. `activeZoom()` uses the same fold over `scale`, `x` and `y`.
- **Flat frames composite exactly ->** Render a `view3d` range through the projected path for its
  whole duration, including the flat edges. At a flat pose composite the prepared layer 1:1 at its
  origin with no strip warp, so the switch from the direct flat path at the range boundary produces
  identical pixels. A cropped layer's offset matrix is a translation, not the identity; test the
  unoffset projection for flatness instead of relying on `isIdentityProjection` on the offset.
- **Fallback seam geometry ->** Only the Canvas 2D fallback warps in strips. Clip each strip to
  the projection of its sampled source rectangle, and let the 0.5 px source halo expand every
  interior strip so adjacent clip quads overlap. Do not clip to an axis-aligned band sampled at the
  layer's vertical center: with a nonzero pitch the strip edges are slanted, so the band cuts the
  top and bottom and leaves pitch-dependent vertical gaps. The overlap hides the antialiased seam
  by compositing the shared edge twice; that may leave a faint line on the semi-transparent shadow
  and border, so the strip path is a degradation path, never the exact primitive.
- **Fallback coverage is a pure invariant ->** Expose the strip geometry so a unit test can
  unproject sampled output points and assert that every point inside the prepared layer is covered
  by a strip's clip quad and source range. This test keeps the fallback honest; it must not be
  mistaken for proof that the primary warp is seamless.
- **No cross-kind blend ->** A `view3d` tilt and a zoom are different effects (perspective vs. 2D
  scale and pan). When they overlap, both apply in sequence as before. Never blend a pose with a
  zoom state.
- **Frame gate for takes ->** A single take shows the effect only when `frame.enabled` is true. The
  annotation can still exist and stays inert while the frame is off.
- **One renderer ->** Preview and export call the same function. Do not add an export-only
  projection pass; if the preview shows the tilt, the export must produce the same pixels.
- **Background stays flat, window is projected ->** Paint the frame background as before. Render
  the window layer (shadow, window clip, video body, annotations, chrome, border) into an offscreen
  canvas, then composite it through the projection. Never project the frame background.
- **No perspective API in Canvas 2D ->** Represent the plane transform as a 3x3 homography and
  keep the forward and inverse mappings in a pure helper. Composite the prepared layer with a
  single projective pass: sample the layer per output fragment through the inverse homography on
  WebGL. The horizontal strip warp is the fallback, not the primitive.
- **Annotations ride the window ->** Draw annotations into the window layer before projection.
  Do not leave annotations flat over a projected window, and do not draw them after the
  projection. The `view3d` annotation itself is a controller and is never drawn.
- **Pointer input is inverse-projected ->** Convert screen coordinates back through the inverse
  homography before the existing zoom/body mapping. Project selection handles with the same
  forward matrix, and draw the selection outline as a projected quadrilateral. The `view3d`
  annotation has no bounds, handles or hit target.
- **Compositions use the content plane ->** A composition has per-clip windows and a shared
  annotation area. Use the composition content rectangle as the projection plane and include the
  active clip window plus its annotations in the layer; the composition background stays flat. The
  tilt lives in `edit.annotations`.
- **Auto-fit on the unzoomed plane ->** Fit the projected plane inside the output with at most a 2%
  margin of the smaller output dimension. The margin is headroom for the perspective expansion
  beyond the flat plane, never an inset of the flat plane itself:
  `allowed = flatExtent <= outputHalf ? flatExtent + max(0, outputHalf - flatExtent - margin) :
  outputHalf - margin`, where `flatExtent` is measured from the output center. A zero pose must be
  the exact identity and the fit must be continuous from it; otherwise the first tilted frame steps
  in size. An oversized flat plane keeps the old fit and shrinks. Apply zoom in flat space before
  projection, so zoom may still extend past the output as it does today; auto-fit must not cancel
  the user's zoom.
- **The projected layer covers the output ->** Do not render the window into an output-sized
  offscreen canvas and then project it: the homography maps that layer boundary inward, so an
  edge zoom is cut before the projection and leaves a flat background strip where the zoom should
  reach the output edge. Size the layer to the intersection of the inverse-projected output
  corners (plus the shadow extent) and the zoomed window/content rectangle, and translate the
  projection matrix by the layer origin. Every output pixel whose preimage lies inside the zoomed
  window must be rendered.
- **GPU warp is not a second renderer ->** The scene stays one Canvas 2D draw. The projection step
  is a single WebGL pass over the already-rendered prepared layer: one fullscreen triangle, one
  output-sized WebGL canvas, the inverse homography evaluated per fragment, then one `drawImage`
  onto the output canvas. Do not move scene drawing into WebGL and do not add a second scene
  renderer.
- **Warp samples exactly once ->** In the fragment shader compute
  `p = inverse * (canvasX, canvasY, 1)`, discard when the homogeneous component is not positive or
  `p.xy / p.z` leaves the layer, and write the sampled texel with blending disabled. One sample per
  output pixel is what removes the strip seams; a per-strip affine approximation cannot.
- **Premultiplied texture ->** Upload with `UNPACK_PREMULTIPLY_ALPHA_WEBGL = true`, keep the context
  premultiplied, and write the sample without blending. A straight-alpha upload plus blending
  darkens the transparent layer edge under linear filtering.
- **Row-major `Mat3`, column-major WebGL ->** Upload `inverse` in column-major order
  (`[m0, m3, m6, m1, m4, m7, m2, m5, m8]`) with `transpose = false`; WebGL1 cannot transpose in
  `uniformMatrix3fv`.
- **`gl_FragCoord` is bottom-up ->** Convert it to canvas coordinates
  (`outputHeight - gl_FragCoord.y`) before the inverse; otherwise the projected window is mirrored
  vertically.
- **Flat poses skip the GPU ->** Keep the prepared-layer 1:1 blit before any warp; the GPU pass
  must not run at a flat pose. Do not let the warp change the pixels at a range's flat edge.
- **Texture limits gate the backend ->** Fall back to strips when WebGL is unavailable, the context
  is lost, the layer exceeds `MAX_TEXTURE_SIZE`, or the output or layer size is zero. Dispose and
  recreate the lazy context after a loss.
