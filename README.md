# Slotly

A browser-based 3D configurator for custom drawer organizers. Built with React, TypeScript, Vite, and Three.js.

## Run locally

```sh
npm install
npm run dev
```

Open the local URL printed by Vite (normally http://localhost:5173).

```sh
npm run build
npm test
```

## What it does

- Uses internal drawer width, length, and height, all in millimeters, with synchronized sliders and typed numeric inputs. Organizer height also supports both input methods.
- Produces independent, complete trays with integrated floors, perimeter walls, and dividers. No glue or baseplate is required.
- Balances trays across the drawer within a configurable 30–210 mm tile limit, allowing a 5 mm margin per side on the Ender 3 Pro's nominal 220 × 220 mm bed.
- Allows resizing individual module columns and rows while redistributing the remaining space.
- Configures height (including the base), wall and base thickness, edge clearance, and spacing between modules.
- Supports 1–6 compartment columns and rows per tray; two-column layouts support custom division ratios.
- Displays orbitable 3D and top views, selection, dimensions, and an exploded preview.
- Offers optional integrated vertical slide-fit dovetails or straight tongue-and-slot joints, with editable width, depth, fit clearance, and 1–3 joints per shared edge. Every tab and receiver is printed as part of its complete tray; no separate connector pieces are generated. Receiver pockets preserve the chosen inner wall thickness. Saved projects using a removed connector type reopen with no connection selected.
- Automatically nests complete trays, including their full joint footprints onto 220 × 220 mm print plates, with 90° rotation, a 5 mm edge margin, and 6 mm part spacing.
- Shows actual model top views (including compartment walls, custom splits, and integrated joints) before download and exports a ZIP containing one arranged 3MF per plate, alternate combined plate STLs, SVG bed maps, a part manifest, the editable project JSON, and printing notes. A selected tray can still be downloaded as an individual STL.
- Saves valid configurations in browser storage and imports/exports project JSON.

## Printing

Use **Export for printing → The whole drawer** to download automatically nested print plates. Open one file from `plates/` at a time in PrusaSlicer. Its complete trays with their integrated joints are already arranged, base-down at Z=0, in millimeters. Select your Ender 3 Pro printer profile and filament settings, then slice. The generic 3MF files preserve object positions but do not supply slicer presets or G-code.

`optional-plate-stls/` contains equivalent combined STL layouts for other slicers. Use either a plate's 3MF or STL, not both; both contain the same parts. `layouts/` contains SVG bed maps, and `plate-manifest.json` lists every part's plate, position, and rotation. Complete trays are never cut up to fit: the planner moves each one to another print plate as needed.

A 5 mm edge margin and 6 mm gap between parts are reserved. A brim up to 2 mm leaves separation between parts; check your skirt, purge line, and actual bed clips before printing. Use normal layer-by-layer printing, not sequential object-by-object printing. Trays print base-down with their full-height tabs and sockets. Print two neighboring modules to check fit clearance for your printer and filament before printing the full drawer. Assemble by lowering each new tray vertically over the previous tray’s tabs, working from the front-left corner across each row. Assemble outside the drawer when more vertical room is needed. Dovetails resist sideways separation; straight tongues align the trays and can pull apart sideways.

The color is a preview setting. Solid-model volume is geometric volume, not a slicer material or print-time prediction. These models have sharp corners and flat bases. Exports support STL and 3MF; STEP is not implemented.

## Reference

The user's inspiration was [Catch-All Trays / Desk organizer by HribaDesign](https://www.printables.com/model/376225-catch-all-trays-desk-organizer). Slotly generates original tray, dovetail, and tongue-and-slot geometry. Its joints are not replicas of, or dimensionally compatible with, that system's connectors. Arbitrary connector profile authoring and physical print validation remain future work.

## Geometry checks

Tests verify drawer coverage, bed limits, manifold edges and consistent winding across 108 compartment layouts, signed mesh volume, STL byte structure and bounds, connector geometry, and invalid configuration rejection. Packing tests cover rotations, multiple parts per plate, exact module and integrated-joint counts, collision-free spacing, edge margins, positioned mesh bounds, 3MF structure, and ZIP contents. Preview regression tests check actual wall and floor locations, custom division ratios, 90° rotations, different compartment layouts, and consistency between on-screen and downloaded SVG drawings.

Integrated-joint tests cover watertight meshes across compartment layouts, mating clearances, dovetail retention, solid walls around receiver pockets, and bed limits including tabs. PrusaSlicer 2.9.6 CLI reads all 12 default tray exports (six per joint type) as manifold, single-part objects. A 3MF import/export round trip checks that every nested part keeps its coordinates. Visual browser QA depends on the available local browser connection.
