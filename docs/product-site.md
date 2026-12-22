# TILTO product site

The relay serves the homepage at `/` and the interactive Receiver demo at `/demo/` from the same static tree as meetings and downloads.
The homepage loads the orbit viewer when a visitor selects **Explore in 3D**. The gallery and finish previews also work with WebGL disabled.
The film plays on request. The product views are design renders. The four finishes preview material choices.

The demo uses WebGL 2 and a local virtual room. The camera pose comes from the Board solver and Receiver geometry.
The solver runs in the browser without access to meeting codes, media devices or USB. It draws on input and resize.
The web demo resets immediately, while the physical arm uses a planned return.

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
node --test tests/product.test.mjs
```

The build produces `site/product/three.js` and `site/demo/kinematics.js` and copies the two canvas arm modules from the Receiver.
Keep the simulation limits and speeds in `site/demo/motion.js` aligned with `controller/src/session.mjs` and `controller/src/planner.mjs`.
The camera room and the product viewer share the same Three.js module. Geometry, Three.js and DM Sans notices ship with the product assets.

## Release check

- Change a finish, open the 3D view, orbit, zoom and reset. Close the viewer and check that the finish stays selected.
- Play and close the film. Enlarge each detail and switch between the three poses.
- Open **Try Receiver**. Tilt down to the chessboard. Move forward and slide, then use **Return to start**.
- Check **Open meetings** and **Downloads**. The [Linux release](../deploy/README.md) includes `site` and `shared`.
