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

- Profiles are full PrusaSlicer configs in `slicer/profiles/*.ini` (or `SLOTLY_PROFILES_DIR`). The default, `ender3pro-klipper-calibrated.ini`, is the calibrated Ender-3 Pro Klipper profile (0.28 mm draft, black PLA at 220 °C, `START_PRINT BED=… EXTRUDER=…`).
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
- Offers optional integrated vertical slide-fit dovetails or straight tongue-and-slot joints, with editable width (at least 6 mm), depth (at least 2 mm), fit clearance (at least 0.1 mm), and any number of joints per shared edge. There are no fixed upper bounds: per-module checks keep joints within each edge, inside each receiving compartment, clear of tray corners, and inside the print footprint. Every tab and receiver is printed as part of its complete tray; no separate connector pieces are generated. Receiver pockets preserve the chosen inner wall thickness. Saved projects using a removed connector type reopen with no connection selected.
- Automatically nests complete trays, including their full joint footprints, onto the selected printer's bed (square or rectangular), with 90° rotation, a 5 mm edge margin, and 6 mm part spacing.
- Shows actual model top views (including compartment walls, custom splits, and integrated joints) before download and exports a ZIP containing one arranged 3MF per plate, alternate combined plate STLs, SVG bed maps, a part manifest, the editable project JSON, and printing notes. A selected tray can still be downloaded as an individual STL.
- Saves valid configurations, including the printer, in browser storage and imports/exports project JSON (version 2). Version 1 projects still open and use the Ender 3 Pro.

## Printing

Use **Export for printing → The whole drawer** to download automatically nested print plates. Open one file from `plates/` at a time in PrusaSlicer. Its complete trays with their integrated joints are already arranged, base-down at Z=0, in millimeters. Select the slicer profile for the printer you chose in Slotly, plus your filament settings, then slice. The print pack's file name, `START-HERE.txt`, manifest, SVG bed maps, and 3MF metadata name that printer and its build volume. The generic 3MF files preserve object positions but do not supply slicer presets or G-code.

`optional-plate-stls/` contains equivalent combined STL layouts for other slicers. Use either a plate's 3MF or STL, not both; both contain the same parts. `layouts/` contains SVG bed maps, and `plate-manifest.json` lists every part's plate, position, and rotation. Complete trays are never cut up to fit: the planner moves each one to another print plate as needed.

A 5 mm edge margin and 6 mm gap between parts are reserved. A brim up to 2 mm leaves separation between parts; check your skirt, purge line, and actual bed clips before printing. Use normal layer-by-layer printing, not sequential object-by-object printing. Trays print base-down with their full-height tabs and sockets. Print two neighboring modules to check fit clearance for your printer and filament before printing the full drawer. Assemble by lowering each new tray vertically over the previous tray’s tabs, working from the front-left corner across each row. Assemble outside the drawer when more vertical room is needed. Dovetails resist sideways separation; straight tongues align the trays and can pull apart sideways.

The color is a preview setting. Solid-model volume is geometric volume, not a slicer material or print-time prediction. These models have sharp corners and flat bases. Exports support STL and 3MF; STEP is not implemented.

## Reference

The user's inspiration was [Catch-All Trays / Desk organizer by HribaDesign](https://www.printables.com/model/376225-catch-all-trays-desk-organizer). Slotly generates original tray, dovetail, and tongue-and-slot geometry. Its joints are not replicas of, or dimensionally compatible with, that system's connectors. Arbitrary connector profile authoring and physical print validation remain future work.

## Geometry checks

Tests verify drawer coverage, bed limits, manifold edges and consistent winding across 108 compartment layouts, signed mesh volume, STL byte structure and bounds, connector geometry, invalid configuration rejection, printer-dependent height and tile limits, very large drawers (5,000 × 3,000 mm), thick walls, and the module-count guard. Packing tests cover square and rectangular beds of several printers, over-height parts, rotations, multiple parts per plate, exact module and integrated-joint counts, collision-free spacing, edge margins, positioned mesh bounds, 3MF structure, and ZIP contents. Preview regression tests check actual wall and floor locations, custom division ratios, 90° rotations, different compartment layouts, and consistency between on-screen and downloaded SVG drawings.

Integrated-joint tests cover watertight meshes across compartment layouts and the widened joint ranges, corner-cutting joint rejection, mating clearances, dovetail retention, solid walls around receiver pockets, and bed limits including tabs. PrusaSlicer 2.9.6 CLI reads all 12 default tray exports (six per joint type) as manifold, single-part objects. A 3MF import/export round trip checks that every nested part keeps its coordinates. Visual browser QA depends on the available local browser connection.
