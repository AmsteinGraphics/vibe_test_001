# Fractal Builder

Web app that grows a fractal from a base 3D model (GLB exported from Blender).

**Live:** https://amsteingraphics.github.io/vibe_test_001/

## Modelling convention

| Material | Meaning |
|---|---|
| **red** | Attach port: the face of a copy that gets glued onto its parent. Exactly one (may be several faces). |
| **blue** | Growth port: where the next copy is placed. Each connected group of blue faces is a separate port, so several groups make the fractal branch. |
| anything else | Body. |

Ports are recognised by material name (`red` / `blue`) or by base colour.

For every blue port, a copy is placed so its red face's centre lands on the blue face's centre, facing into
the parent, scaled by `√(blue area ÷ red area)`. In-plane orientation uses world X projected onto each face
(world Z when the face looks along X); use the twist controls to rotate around the face normal.

## Controls

Iterations, twist per step (optionally alternating), scale multiplier, gap, mirroring, per-port enable / twist /
scale, minimum scale and maximum copies. **Export GLB** bakes the result into plain meshes (with depth colours as
vertex colours) for re-import into Blender.

## Run locally

```sh
cd web && python3 -m http.server 8000
# open http://localhost:8000
```

## Releasing

The version lives in `web/index.html` (three spots: the title badge and the `?v=` on `style.css` and `app.js`).
Bump all three together; the `?v=` change makes browsers fetch fresh files instead of cached ones.

No build step: Three.js is loaded from a CDN. Pushing to `main` deploys `web/` via GitHub Actions.
