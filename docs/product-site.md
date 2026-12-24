# TILTO product site

The relay serves the homepage at `/` and the interactive Receiver demo at `/demo/` from the same static tree as meetings and downloads.
The homepage loads the orbit viewer when a visitor selects **Explore in 3D**. The gallery and finish previews also work with WebGL disabled.
The film loads the local Video.js player on request. Photo previews open in a dedicated dialog.
The finish picker sets `tilto.finish` for the landing page, pose gallery and demo. With storage disabled, it applies to the open page.

The demo uses WebGL 2 and a local virtual room. The camera pose comes from the Board solver and Receiver geometry.
The solver runs in the browser without access to meeting codes, media devices or USB. It draws on input and resize.
The demo runs the Board planner at 60 Hz. **Return to start** follows a planned joint trajectory. **Reset view** only resets the orbit camera.
On a wide display, the arrow in the 3D view moves it between panels. Mouse mode uses pointer lock where available and otherwise tracks the cursor over the picture.

## Local preview

Run the Go service described in the [project README](../README.md#run-a-local-demo) and open the [homepage](http://127.0.0.1:8080/).
The checked-in static files are ready to serve. On a new deployment, update the canonical URL and Open Graph image in `site/index.html`.
Page links and asset requests are relative to the serving origin.

## Updating the simulator

After changing the Board solver, arm geometry or Three.js version, regenerate the browser modules from the repository root.
Use the desktop dependencies from the lockfile, Node.js 24 and esbuild 0.28.2.

```sh
npm ci --prefix desktop --ignore-scripts
npm exec --package=esbuild@0.28.2 -- node scripts/build-product.mjs
node --test tests/product*.test.mjs
```

The build produces `site/product/three.js` and `site/demo/kinematics.js` and copies the Receiver renderer, arm geometry, license and fallback modules.
Keep the simulation limits in `site/demo/motion.js` aligned with `controller/src/session.mjs`. Speeds come from `controller/src/planner.mjs`.
The camera room and the product viewer share the same Three.js module. Geometry, Three.js and DM Sans notices ship with the product assets.

## Product assets

The studio images and `tilto.glb` come from the TILTO Intro Blender master. Run `scripts/seat-fasteners.py` in the loaded scene before rendering or exporting.
It locates the recessed seats on both sides of J2–J4 in each link’s local coordinates. The original film stays unchanged.

The pose gallery uses the joint vectors in `tests/product-poses.test.mjs`. The captions measure the lens from the calibrated base, excluding the decorative display stand.
The height range uses straight Lift from Start with automatic roll correction. Reach measures horizontal distance from the base axis. Overhead uses the default phone orientation.
Each pose has a Pearl White WebP and three variants with the suffixes `-sage`, `-clay` and `-graphite`.
Receiver previews use a 1376 × 862 viewport, with `-ru` before the finish suffix for Russian.

To rebuild the self-hosted film controls, install `@videojs/html@10.10.0` and `esbuild@0.27.2` at the repository root and run `node scripts/build-player.mjs`.
Keep `site/product/player-license.txt` alongside the bundle.

## Release check

- Change a finish, open the 3D view, orbit, zoom and reset. Close the viewer and check that the finish stays selected.
- Play and close the film. Check captions in both languages. Enlarge each detail and switch between the three poses and all four finishes.
- Open **Try Receiver**. Move the model to the left, zoom and reset its view. Aim with **Mouse**, press Escape, then use **Return to start**.
- Check **Open meetings** and **Downloads**. The [Linux release](../deploy/README.md) includes `site` and `shared`.
