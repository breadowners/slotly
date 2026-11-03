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

- Uses internal drawer width, length, and height, all in millimeters.
- Produces independent, complete trays with integrated floors, perimeter walls, and dividers. No glue or baseplate is required.
- Balances trays across the drawer within a configurable 30–210 mm tile limit, allowing a 5 mm margin per side on the Ender 3 Pro's nominal 220 × 220 mm bed.
- Allows resizing individual module columns and rows while redistributing the remaining space.
- Configures height (including the base), wall and base thickness, edge clearance, and spacing between modules.
- Supports 1–6 compartment columns and rows per tray; two-column layouts support custom division ratios.
- Displays orbitable 3D and top views, selection, dimensions, and an exploded preview.
- Optionally adds removable U-shaped bridge clips. Custom width, thickness, grip depth, and fit clearance are editable. Trays remain whole prints and clips print separately, bridge-down, without support.
- Downloads binary STL for a selected tray or a ZIP containing every tray, an optional connector STL, a project JSON, and printing notes.
- Saves valid configurations in browser storage and imports/exports project JSON.

## Printing

Open each STL in PrusaSlicer using an Ender 3 Pro profile. Tray STLs are base-down at Z=0 and use millimeters. Allow room for brims and your actual bed clips. Each tray fits separately; the assembled drawer layout is intentionally larger than a single print bed. Clip count is given in its STL filename and in the print notes. Print one test clip before printing the full set and tune fit clearance for your printer and filament.

The color is a preview setting. Solid-model volume is geometric volume, not a slicer material or print-time prediction. These models have sharp corners and flat bases. Exports currently support STL; STEP is not implemented.

## Reference

The user's inspiration was [Catch-All Trays / Desk organizer by HribaDesign](https://www.printables.com/model/376225-catch-all-trays-desk-organizer). Slotly generates original tray and bridge-clip geometry. Its bridge clips are not replicas of, or dimensionally compatible with, that system's connectors. Arbitrary connector profile authoring and physical print validation remain future work.

## Geometry checks

Tests verify drawer coverage, bed limits, manifold edges and consistent winding across 108 compartment layouts, signed mesh volume, STL byte structure and bounds, connector geometry, and invalid configuration rejection. Visual browser QA depends on the available local browser connection.
