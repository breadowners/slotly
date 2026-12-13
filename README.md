# Slotly

A browser-based 3D configurator for custom drawer organizers. Built with React, TypeScript, Vite, and Three.js.

## Run locally

Slotly is a local app with three workspaces: **Design** (the configurator), **Slicing** (PrusaSlicer's engine, on your computer) and **Manufacturing** (your Klipper printer via Moonraker / MainsailOS). Switch with the tabs in the top bar (`#design`, `#slicing`, `#manufacturing`; arrow keys move between them).

```sh
npm install
npm run dev        # development server with hot reload, http://localhost:5173
npm start          # production build + preview server, http://localhost:4173
```

Both servers include the local slicer bridge (`/api/slicer/*`). It only answers requests from this computer (loopback address, `localhost` host, same-machine origin), even though `npm run dev` listens on all interfaces. On a static host (no bridge) Design keeps working and Slicing explains how to run locally.

```sh
npm test           # unit tests: geometry, packing, jobs store, slicer bridge (+ a real slice when PrusaSlicer is installed), Moonraker client vs. the mock printer
npm run build
```

### Slicing (PrusaSlicer)

Slicing runs the PrusaSlicer 2.9 command line on your machine; the desktop app's GUI can't run inside a web page, so Slotly offers **Open in PrusaSlicer** for the full app. The bridge finds PrusaSlicer at, in order: `PRUSASLICER_PATH` (the executable or the `.app` bundle), `/Applications/Original Prusa Drivers/PrusaSlicer.app`, `/Applications/PrusaSlicer.app`, other `PrusaSlicer*.app` bundles in `/Applications` and `~/Applications`, Spotlight (`com.prusa3d.slic3r`), then `prusa-slicer` on `PATH`.

```sh
PRUSASLICER_PATH="/Applications/Original Prusa Drivers/PrusaSlicer.app" npm run dev
```

- Profiles are full PrusaSlicer configs in `slicer/profiles/*.ini` (or `SLOTLY_PROFILES_DIR`).
  - Default: `ender3pro-klipper-fast-draft.ini` — tuned from real Ender-3 Pro Bowden Klipper prints (0.28 mm draft, black PLA at 220 °C, `SET_PRESSURE_ADVANCE ADVANCE=0.35 SMOOTH_TIME=0.06`, 6 mm retraction @ 45 mm/s, no Z-hop, `avoid_crossing_perimeters = 1`, crisp 45 mm/s outer walls, slow anti-click first layer, supports off, 1 skirt loop).
  - Baseline: `ender3pro-klipper-calibrated.ini` — the original conservative 2026-11-01 calibrated profile, still selectable in the profile dropdown.
- **Automatic print versioning**: every slice of a plate or the Joint Fit Test increments a per-plate version counter (`v1`, `v2`, …) persisted in `jobsStore` and embedded in the G-code filename (`slotly-plate-01_v2_0.28mm_PLA_ENDER3PRO.gcode`, `slotly-joint-test-plate-01_v2_…`). Re-uploads never overwrite earlier prints on Moonraker, and version badges appear across Slice, Print → Plates, Current Job, Queue, Files, and History.
- Filament presets come from your PrusaSlicer user folder (`~/Library/Application Support/PrusaSlicer/filament` on macOS, `PRUSASLICER_DATADIR` to override). Only the keys a preset sets are merged over the profile; `inherits`, `compatible_*` and custom G-code keys are ignored.
- Quick overrides (layer heights, walls, top/bottom layers, infill, brim, skirt, supports, temperatures, seam) are validated against fixed bounds. Advanced `key = value` overrides are an allowlist of tuning settings (speeds, accelerations, cooling, infill, walls and seams, supports, ironing, retraction with bounds) that exist in the profile; G-code, post-processing, output names, host settings, motion/extrusion encoding (e.g. `extrusion_axis`, `extruder_offset`), nozzle/filament geometry and the bed shape stay locked.
- A plate that does not fit the profile's bed or height is refused before slicing, and a result that extrudes nothing, leaves the bed or misses a part fails instead of being offered for printing. The bridge embeds a plate preview (PNG thumbnail) in each G-code for Moonraker/Mainsail.
- The bridge answers same-origin requests only (Vite CORS is off).
- Plates keep Slotly's nesting (`--dont-arrange`). Slotly lays plates out on its printer bed from (0, 0); the bridge centers that bed on the profile's printable area (`bed_shape` 3..228 mm → +5.5 mm on the Ender-3 Pro) so the skirt stays on the bed, and warns when extrusion leaves the profile bed or height, or when the Design printer is larger than the profile.
- One slice runs at a time (5 min timeout). Recent results stay available as G-code downloads until the server stops.

### Manufacturing (Moonraker / MainsailOS)

The browser talks to Moonraker directly (default `http://mainsailos.local`, editable in the Manufacturing tab and remembered): JSON-RPC over `ws://<printer>/websocket` with automatic reconnect, and HTTP polling as a fallback. Moonraker must allow Slotly's origin in `moonraker.conf`:

```ini
[authorization]
cors_domains:
    http://localhost:*
    http://127.0.0.1:*
```

A page served over https cannot reach an http printer (mixed content), so run Slotly locally. Every physical action (start, pause, cancel, emergency stop, temperatures, G-code) asks for confirmation first.

### Mock printer

`tools/mock-moonraker.mjs` simulates Moonraker + Klipper (Ender-3 Pro): websocket JSON-RPC with notifications, the matching REST endpoints, uploads, job queue, history, temperature store, a print that heats up and progresses layer by layer, emergency stop / firmware restart, and a webcam (`/webcam/?action=snapshot|stream`). Use it to try printing without touching a real machine:

```sh
npm run mock:printer                                   # http://127.0.0.1:7125
npm run mock:printer -- --port 7126 --speed 20 --print-seconds 60
```

Then enter `http://127.0.0.1:7125` as the printer address in Manufacturing. The client tests start their own mock on a random port.

## What it does

- Uses internal drawer width, length, and height, all in millimeters, with synchronized sliders and typed numeric inputs; drag a field label sideways to scrub its value (Shift for ×10). Drawer size has no fixed maximum: slider ranges grow when you type a larger value. Organizer height also supports both input methods, and a height-budget meter shows whether the drawer or the printer's build height is the binding limit.
- Lets you choose a printer profile: Ender 3 Pro (default), Ender 3 V3 SE, Prusa MINI+, Prusa MK4S, Prusa CORE One, Prusa XL, Bambu Lab A1 mini, Bambu Lab A1 / P1S / X1C, Bambu Lab H2D, Voron 2.4 350, or a custom build volume (at least 50 mm per axis). Volumes are nominal manufacturer figures; check your own machine.
- Treats the printer as the only size limit. Organizer height may be up to the printer's build height (and 1 mm below the drawer height). Each tray footprint, including integrated tabs, fits the bed minus a 5 mm margin per side: its short side within the bed's short side and its long side within the bed's long side (210 × 210 mm on the Ender 3 Pro, 200 × 240 mm on the Prusa MK4S, 350 × 350 mm on the Prusa XL). On a rectangular bed the long side runs along whichever drawer axis needs fewer modules, and the packer turns those trays onto the long bed axis. Remaining minimums are physical: 0.8 mm walls (two perimeters), 0.6 mm base, 20 mm of usable drawer space, 20 mm modules, and compartments that leave at least 2 mm of opening.
- Limits a configuration to 2,000 modules. This is a browser preview performance limit, not a design rule; raise the maximum tile size or choose a larger printer to reduce the module count.
- Produces independent, complete trays with integrated floors, perimeter walls, and dividers. No glue or baseplate is required.
- Balances trays across the drawer within a configurable maximum tile size, from 20 mm up to the selected printer's limit. Switching printers keeps a custom tile size when it still fits; a tile size at the old maximum follows the new printer's maximum.
- Allows resizing individual module columns and rows while redistributing the remaining space.
- Configures height (including the base), wall and base thickness, edge clearance, and spacing between modules.
- Supports any number of compartment columns and rows per tray as long as every compartment keeps at least 2 mm of opening; two-column layouts support any division ratio that leaves both compartments that opening.
- Displays orbitable 3D and top views, selection, live dimension labels, an exploded preview, and an optional wireframe of the printer's build volume beside the drawer for scale. The interface has dark (default) and light themes; the choice is remembered in the browser.
- Direct manipulation in 3D and top views: drag the seam between two module columns or rows (the two neighbors trade size) or any compartment divider. Drags snap to 0.5 mm (Shift 5 mm, Alt free) and Esc cancels. The pointer may go past the printer bed: the module shows as a red ghost with a BED LIMIT marker and a callout naming the printer, and releasing commits the closest printable size with an error message. Undo/redo with ⌘Z / ⇧⌘Z (Ctrl+Z / Ctrl+Y) or the viewport buttons; a drag or a slider scrub is one step.
- Perimeter flare: drawer-facing walls can lean outward 0–45° (the FDM overhang limit), shown in a to-scale wall section with the base inset.
- Offers optional integrated vertical slide-fit dovetails or straight tongue-and-slot joints, with editable width (at least 6 mm), depth (at least 2 mm), fit clearance (at least 0.1 mm), and any number of joints per shared edge. There are no fixed upper bounds: per-module checks keep joints within each edge, inside each receiving compartment, clear of tray corners, and inside the print footprint. Male tabs include 45° FDM tip bevels (`maleJointPolygon`) so acute tips do not bulge or jam into finite-radius inside female corners while retaining full dovetail locking. Every tab and receiver is printed as part of its complete tray; no separate connector pieces are generated. Receiver pockets preserve the chosen inner wall thickness. Saved projects using a removed connector type reopen with no connection selected.
- **Merged bigger spaces & multi-level stacking** (project version 5, `src/levels.ts`, `src/zstack.ts`):
  - Click any seam between tiles (or drag a zone past the printer bed for auto-tiling) to remove the dividing wall and join pieces with flush floor dovetails (also tip-chamfered) plus optional stepped half-lap wall locks. Auto-tiled joint seams can be dragged within bed limits.
  - Add stacked upper layers (`+ L2`, …) with full or partial module coverage, supported by vertical corner/edge rod sockets (blind top sockets, 45° conical-roof bottom sockets, or through-holes on thin trays) and either flat-printed 45°-chord rods or off-the-shelf dowels.
- **Joint Fit Test calibration workflow** (`src/jointTest.ts`, `src/JointTestModal.tsx`):
  - Accessible from **Test joints** in Design, joint settings, Export, and the **Fit test** card at the top of Slice and Print.
  - Auto-detects active joint types (wall dovetail/tongue, merged open seams, stacking rod sockets) and packs compact, fast-printing test coupons (~14 mm tall by default) built with the exact same geometry functions as the full trays.
  - Supports **Current (1)**, **3-step**, or **5-step** tolerance sweeps (`±0.05` or `±0.10 mm`, clamped ≥ 0.10 mm). Each receiver coupon has `1..N` full-height tactile pips on its free right outer wall so pieces stay identifiable after removal from the bed.
  - Slices and prints through the same PrusaSlicer bridge + Moonraker pipeline (`jobsStore.testJob`, tracked independently of organizer plates and excluded from `+ Queue all`), with one-click **Apply** to copy the winning clearance back into the design.
- Automatically nests complete trays, including their full joint footprints, onto the selected printer's bed (square or rectangular), with 90° rotation, a 5 mm edge margin, and 6 mm part spacing.
- Shows actual model top views (including compartment walls, custom splits, and integrated joints) before download and exports a ZIP containing one arranged 3MF per plate, alternate combined plate STLs, SVG bed maps, a part manifest, the editable project JSON, and printing notes. A selected tray can still be downloaded as an individual STL.
- Saves valid configurations, including the printer, in browser storage and imports/exports project JSON (version 5; versions 1–4 migrate cleanly).

## Printing

Use **Export for printing → The whole drawer** to download automatically nested print plates. Open one file from `plates/` at a time in PrusaSlicer. Its complete trays with their integrated joints are already arranged, base-down at Z=0, in millimeters. Select the slicer profile for the printer you chose in Slotly, plus your filament settings, then slice. The print pack's file name, `START-HERE.txt`, manifest, SVG bed maps, and 3MF metadata name that printer and its build volume. The generic 3MF files preserve object positions but do not supply slicer presets or G-code.

`optional-plate-stls/` contains equivalent combined STL layouts for other slicers. Use either a plate's 3MF or STL, not both; both contain the same parts. `layouts/` contains SVG bed maps, and `plate-manifest.json` lists every part's plate, position, and rotation. Complete trays are never cut up to fit: the planner moves each one to another print plate as needed.

A 5 mm edge margin and 6 mm gap between parts are reserved. A brim up to 2 mm leaves separation between parts; check your skirt, purge line, and actual bed clips before printing. Use normal layer-by-layer printing, not sequential object-by-object printing. Trays print base-down with their full-height tabs and sockets. Print two neighboring modules to check fit clearance for your printer and filament before printing the full drawer. Assemble by lowering each new tray vertically over the previous tray’s tabs, working from the front-left corner across each row. Assemble outside the drawer when more vertical room is needed. Dovetails resist sideways separation; straight tongues align the trays and can pull apart sideways.

The color is a preview setting. Solid-model volume is geometric volume, not a slicer material or print-time prediction. These models have sharp corners and flat bases. Exports support STL and 3MF; STEP is not implemented.

## Reference

The user's inspiration was [Catch-All Trays / Desk organizer by HribaDesign](https://www.printables.com/model/376225-catch-all-trays-desk-organizer). Slotly generates original tray, dovetail, and tongue-and-slot geometry. Its joints are not replicas of, or dimensionally compatible with, that system's connectors. Arbitrary connector profile authoring and physical print validation remain future work.

## Geometry checks

Tests verify drawer coverage, bed limits, manifold edges and consistent winding across 108 compartment layouts, signed mesh volume, STL byte structure and bounds, connector geometry, invalid configuration rejection, printer-dependent height and tile limits, very large drawers (5,000 × 3,000 mm), thick walls, and the module-count guard. Packing tests cover square and rectangular beds of several printers, over-height parts, rotations, multiple parts per plate, exact module and integrated-joint counts, collision-free spacing, edge margins, positioned mesh bounds, 3MF structure, and ZIP contents. Preview regression tests check actual wall and floor locations, custom division ratios, 90° rotations, different compartment layouts, and consistency between on-screen and downloaded SVG drawings.

Integrated-joint tests cover watertight meshes across compartment layouts and the widened joint ranges, corner-cutting joint rejection, mating clearances, chamfered male tip clearance against female corners, dovetail retention, solid walls around receiver pockets, bed limits including tabs, open-seam floor dovetails + wall-end locks, multi-level rod sockets, and joint fit test coupon plates. PrusaSlicer 2.9.6 CLI reads tray exports as manifold, single-part objects. A 3MF import/export round trip checks that every nested part keeps its coordinates. Visual browser QA depends on the available local browser connection.

## Notes for future agents & maintainers

### Codebase map
- **Core geometry & packing**:
  - `src/geometry.ts` — settings, validation, multi-level tile/zone builder (`buildLevels`, `resolveZones`), divider math, flare warp, `tileGeometry` dispatch, binary STL.
  - `src/connections.ts` — wall dovetail/tongue contour math, FDM 45° tip bevels (`maleJointPolygon`, `femaleJointPolygon`, `jointTipChamfer`), fit checks, footprints.
  - `src/finish.ts` — watertight contour-loft mesher for rounded corners, pocket/floor fillets, rim breaks, and 45° foot chamfers (joint functional faces stay vertical/sharp).
  - `src/levels.ts` & `src/zstack.ts` — open-seam floor dovetails + stepped half-lap wall locks, multi-level rod sockets (45° conical blind roofs), flat-printed 45°-chord rods, and 2.5D harmonized watertight mesher (`zStackTrayGeometry`, also renders right-edge tactile pips `testMarks` for fit-test coupons).
  - `src/jointTest.ts` & `src/JointTestModal.tsx` — Joint Fit Test coupon generator, tolerance sweep math (`sweepTolerances`), calibration legend, and one-click tolerance apply.
  - `src/printing.ts` — MaxRects plate packer (`packPlates`), per-part override support (for multi-tolerance test plates), 3MF/STL/SVG exporters, ZIP print pack.
  - `src/project.ts` — project JSON schema v1–v5 migration and validation.
- **State, Slicing & Manufacturing**:
  - `src/appState.tsx` — shared React context for Design, Slice, Print, Undo/Redo, and Joint Fit Test state.
  - `src/jobs.ts` — localStorage-backed slicing store (`jobs`, independent `testJob`, monotonic `versions` counter, deterministic `designHash` stale detection).
  - `server/profiles.ts` & `server/slicer-bridge.ts` — local Vite middleware wrapping PrusaSlicer CLI (`/api/slicer/*`), INI merging, override allowlist/bounds, versioned `gcodeFilename`, PNG thumbnail injection.
  - `src/slicing/*` — Slicing workspace (`SlicingView.tsx`), sequential client queue (`runner.ts` with `start` + `startTest`), web-worker G-code parser & 3D toolpath preview.
  - `src/manufacturing/*` — direct Moonraker WebSocket/HTTP client (`moonraker.ts`), live webcam + job strip (`Stage.tsx`), plate/queue/files/history management (`JobsPanel.tsx`), version badge parser (`fileVersion` in `format.ts`), safety confirmation dialogs.

### Real printer calibration notes (`mainsailos.local` — Ender-3 Pro Bowden + SKR Mini E3 V3.0 + Klipper)
Recorded during real physical manufacturing tests (2026-12-13) so future agents don't re-introduce resolved issues:
- **Thermistor offset**: `[extruder]` in `printer.cfg` is set to `sensor_type: ATC Semitec 104GT-2` while the hardware has a stock Creality thermistor (`EPCOS 100K B57560G104F`). Displayed temperature reads **~12–15 °C higher** than actual nozzle temperature (`220 °C` displayed ≈ `~205 °C` real). Do **not** drop PLA temperature below `220 °C` in profiles unless `sensor_type` in `printer.cfg` has been corrected and PID-tuned first — `205 °C` displayed caused heavy extruder skipping on Layer 2.
- **Bowden Pressure Advance**: `printer.cfg` originally had direct-drive `0.04`, causing severe corner bulging ("dog-ears") that prevented dovetails from mating. `printer.cfg` was updated to `0.45`, and `ender3pro-klipper-fast-draft.ini` sets `SET_PRESSURE_ADVANCE ADVANCE=0.35 SMOOTH_TIME=0.06` in `start_gcode` to keep corners crisp without triggering extruder torque skips on `2000 mm/s²` infill reversals.
- **Extruder current & heater load**: `[tmc2209 extruder]` is `0.580 A` in `printer.cfg` (raising live to `0.65 A` stopped occasional Layer 2/3 skips; still worth saving to `printer.cfg` when idle). At `220 °C` with 100% part cooling on Layer 2, heater duty reached `94–98%` (likely missing/loose silicone sock on the MK8 block — lowering fan to ~75% eased load).
- **Validated fit tolerance**: **`0.20 mm`** tested clean and smooth on the chamfered-tip dovetail coupons with `ender3pro-klipper-fast-draft.ini` (`0.28 mm` layer height, `6 mm` retract @ `45 mm/s`, `retract_lift = 0`, `avoid_crossing_perimeters = 1`, `45 mm/s` outer walls).

### Verification notes
- `npm run build` runs `tsc -b && vite build`.
- `npm test` runs all `src/**/*.test.ts` and `server/*.test.ts`. Note that `moonraker.test.ts`, `actions.test.ts`, and the HTTP tests in `slicer-bridge.test.ts` bind loopback ports (`127.0.0.1`), so in a network-restricted sandbox run geometry/unit tests directly or run `npm test` with loopback binding allowed.
