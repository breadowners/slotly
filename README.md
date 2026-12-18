# Slotly

**Design, nest, slice, and 3D print custom drawer organizers — end to end in the browser.**

Slotly is an open-source, browser-based 3D CAD configurator and local manufacturing studio built with React, TypeScript, Vite, and Three.js. Enter your inside drawer measurements and printer bed size, sculpt compartments directly in 3D, run a quick physical joint-fit calibration test, automatically nest hollow pieces onto minimal print plates, slice via local PrusaSlicer CLI, and send versioned G-code straight to a Klipper / Moonraker printer.

[![License: MIT](https://img.shields.io/badge/License-MIT-blue.svg)](LICENSE)

![Slotly 3D drawer organizer configurator with semi-transparent drawer shell and plate badges](docs/screenshots/design-drawer-3d.png)

---

## Screenshots

| Bottomless & Open-Wall Divider Frame | Automatic 2D Hollow-Shape Nesting |
| --- | --- |
| ![Bottomless open-wall divider frame in 3D drawer view](docs/screenshots/bottomless-frame-3d.png)<br>Delete floors and outer perimeter walls directly in 3D to cut material by ~60% (570 cm³ → 226 cm³) and collapse 6 plates down to 2. | ![2D shape-nested print plates in the Export modal](docs/screenshots/nested-plates-2d.png)<br>True 2D silhouette nesting (`0° / 90° / 180° / 270°`) interlocks hollow L/U/blade frames inside each other's open cavities with ≥ 6 mm clearance. |

| Multi-Level Stacking with Support Rods | Built-In Joint Fit Test Calibration |
| --- | --- |
| ![Two-layer stacked organizer with vertical support rods](docs/screenshots/multilevel-stack-3d.png)<br>Add full or partial upper shelves (`L2`, …) on support-free conical rod sockets with merged front compartments. | ![Joint Fit Test modal with 3-step tolerance sweep](docs/screenshots/joint-fit-test.png)<br>Print compact 14 mm tolerance coupons (`±0.05 mm`) with tactile pips for every active joint type, then apply the winning fit in one click. |

---

## Highlights

- **Three integrated workspaces**: **Design** (`#design`), **Slice** (`#slicing`, powered by local PrusaSlicer CLI), and **Print** (`#manufacturing`, direct Klipper / Moonraker WebSocket + webcam + job queue).
- **Direct 3D CAD editing**:
  - Drag module seams and interior dividers directly in 3D/Top views with live millimeter callouts, bed-limit ghosts, and `0.5 mm` / `5 mm` / free snapping.
  - **Click any wall, divider, or floor** in 3D and press **`Delete` / `Backspace`** to remove individual elements (delete a divider wall, delete a shared wall to merge two cells, delete an outer perimeter wall to rest flush against the drawer, or delete a single cell's bottom floor). Full **`Ctrl+Z` / `⌘Z`** undo/redo.
  - Toggle the **semi-transparent 3D Drawer** shell, **3D plate badges (`P01`, `P02`, …)** linked straight to Slice, exploded view, editable dimensions, and printer build volume.
- **Bottomless & open-wall material saving**:
  - Toggle **Bottomless** (or remove individual cell floors and outer walls) to print open divider frames that use the drawer itself as the floor/perimeter — saving ~35–45% filament and print time.
  - Works seamlessly with merged spaces (joining via full-height stepped half-lap wall locks) and multi-level stacks (Layer 1 open, upper stacked shelves keep solid floors).
- **Automatic 2D shape nesting (`0° / 90° / 180° / 270°`)**:
  - Solid trays pack with MaxRects; hollow/bottomless L-shapes, U-shapes, and divider blades nest directly into each other's open cavities using their true 2D wall silhouettes while guaranteeing **≥ 6 mm** clearance everywhere and `5 mm` bed margins (cutting a typical 6-piece divider set from 6 plates down to 2).
- **Zero-glue interlocking joints & auto-tiling**:
  - Integral vertical slide-fit **dovetails** or **tongue-and-slot** joints with 45° FDM male tip bevels so acute corners never bulge or jam into female inside corners.
  - Click any seam (or drag a zone past your printer bed) to merge/auto-tile bigger spaces with flush floor dovetails and stepped half-lap wall locks.
  - Stack multiple layers (`+ L2`, …) with full or partial coverage on corner/edge rod sockets (45° conical blind roofs for zero supports) and flat-printed 45°-chord rods or store-bought dowels.
- **Real watertight edge finishes & wall flare**:
  - True 3D contour-lofted outer corner radii, concentric pocket fillets, floor scoop fillets, top chamfers/fillets, 45° anti-elephant's-foot bottom chamfers, and `0–45°` outward wall flare — every exported STL/3MF is strictly manifold.
- **Built-in Joint Fit Test calibration**:
  - Generates compact ~14 mm tolerance-sweep coupons (`±0.05` / `±0.10 mm`) for your active joint types with tactile right-edge pips (`1..N`), slices/prints through the same pipeline, and applies the winning clearance back to your design in one click.
- **Automatic print versioning (`v1`, `v2`, …)**:
  - Every slice increments a per-plate version embedded in the G-code filename so re-uploads never overwrite earlier prints on Moonraker.

---

## Quick Start

```sh
git clone https://github.com/breadowners/slotly.git
cd slotly
npm install
npm run dev        # development server + local slicer bridge at http://localhost:5173
```

Other scripts:

```sh
npm start          # production build + preview server at http://localhost:4173
npm test           # full unit test suite (geometry, nesting, slicer bridge, mock printer)
npm run build      # TypeScript check + production Vite bundle
npm run mock:printer  # simulated Moonraker/Klipper printer at http://127.0.0.1:7125
```

Both `npm run dev` and `npm start` include the local slicer bridge (`/api/slicer/*`), which only answers loopback/same-origin requests from your machine. When hosted as a static site (without the local bridge), **Design** and **Export (3MF / STL / SVG / ZIP)** continue to work fully in the browser.

---

## Slicing (Local PrusaSlicer CLI)

Slicing runs the PrusaSlicer 2.9 CLI locally on your computer (with an **Open in PrusaSlicer** button whenever you want the desktop GUI). The bridge auto-detects PrusaSlicer in order: `PRUSASLICER_PATH`, `/Applications/Original Prusa Drivers/PrusaSlicer.app`, `/Applications/PrusaSlicer.app`, other `PrusaSlicer*.app` bundles in `/Applications` and `~/Applications`, Spotlight (`com.prusa3d.slic3r`), then `prusa-slicer` on `PATH`.

```sh
PRUSASLICER_PATH="/Applications/Original Prusa Drivers/PrusaSlicer.app" npm run dev
```

- **Profiles (`slicer/profiles/*.ini`, or `SLOTLY_PROFILES_DIR`)**:
  - Default: `ender3pro-klipper-fast-draft.ini` — tuned from real Ender-3 Pro Bowden Klipper prints (0.28 mm draft, 220 °C PLA, `SET_PRESSURE_ADVANCE ADVANCE=0.35 SMOOTH_TIME=0.06`, 6 mm retraction @ 45 mm/s, no Z-hop, `avoid_crossing_perimeters = 1`, crisp 45 mm/s outer walls, slow anti-click first layer, supports off, 1 skirt loop).
  - Baseline: `ender3pro-klipper-calibrated.ini` — conservative calibrated profile, selectable in the profile dropdown.
- **Filament presets**: auto-loaded from your PrusaSlicer user folder (`~/Library/Application Support/PrusaSlicer/filament` on macOS, or `PRUSASLICER_DATADIR`). Only non-G-code filament keys are merged over the profile.
- **Safe overrides**: quick overrides and allowlisted advanced `key = value` tuning parameters are bounds-checked; custom G-code, nozzle/filament geometry, and bed shape stay locked.
- **Exact plate nesting**: slices with `--dont-arrange` to preserve Slotly's 2D nesting, centers the bed onto the profile's printable area, validates non-empty/in-bounds extrusion, and embeds a PNG thumbnail for Moonraker/Mainsail.

---

## Manufacturing (Klipper / Moonraker)

The **Print** tab connects directly from your browser to Moonraker (default `http://mainsailos.local`, editable and persisted) via JSON-RPC WebSocket with automatic reconnect and HTTP fallback. Allow Slotly's local origin in `moonraker.conf`:

```ini
[authorization]
cors_domains:
    http://localhost:*
    http://127.0.0.1:*
```

Run Slotly locally over HTTP (an HTTPS page cannot connect to an HTTP LAN printer due to browser mixed-content rules). Every physical action (start, pause, cancel, emergency stop, temperatures, raw G-code) requires confirmation.

### Try it without a physical printer

`tools/mock-moonraker.mjs` simulates a full Klipper/Moonraker printer (WebSocket JSON-RPC, REST endpoints, uploads, job queue, history, temperature curve, layer progress, emergency stop, and webcam stream):

```sh
npm run mock:printer                                   # http://127.0.0.1:7125
npm run mock:printer -- --port 7126 --speed 20 --print-seconds 60
```

Enter `http://127.0.0.1:7125` in the **Print** workspace to test the entire workflow end to end.

---

## Design Capabilities & Supported Printers

- **Supported printer presets**: Ender 3 Pro (default), Ender 3 V3 SE, Prusa MINI+, Prusa MK4S, Prusa CORE One, Prusa XL, Bambu Lab A1 mini, Bambu Lab A1 / P1S / X1C, Bambu Lab H2D, Voron 2.4 350, or any custom build volume (`≥ 50 mm` per axis).
- **Physical-only limits**: organizer height fits up to the printer's build height (and `1 mm` below inside drawer depth). Every module (including joint tabs) fits the bed minus a `5 mm` margin per side; rectangular beds orient long modules along the long bed axis automatically. Physical minimums: `0.8 mm` walls, `0.6 mm` base, `20 mm` modules, `2 mm` compartment openings (preview cap: 2,000 modules).
- **Exports**:
  - **Export → Whole organizer (ZIP)**: arranged `.3mf` per plate, alternate combined `.stl` per plate, top-view `.svg` bed maps drawn from the exact exported meshes, `plate-manifest.json`, `project.slotly.json` (v5; v1–v4 migrate cleanly), and `START-HERE.txt`.
  - **Export → Single tray**: individual binary `.stl` for the selected module.
- **No glue or baseplate required**: trays print base-down at `Z = 0` in millimeters and slide together vertically from the front-left corner.

---

## Verification & Geometry Guarantees

Run `npm test` to verify:
- Strictly watertight, closed 2-manifold meshes with consistent outward winding and positive signed volume across floored, bottomless, open-outer-wall, flared, edge-finished (`SHARP`, `MACHINED`, `STANDARD`, `SOFT`), dovetail/tongue, open-seam, multi-level rod socket, and joint fit test geometries.
- 2D shape nesting collision-freedom (verifying exact mesh-to-mesh clearance `≥ 6 mm` and strict bed bounds across `0° / 90° / 180° / 270°` rotations).
- 3MF / STL / SVG / ZIP export round-trips, project JSON v1–v5 migration, Undo/Redo history, PrusaSlicer bridge guards & config merging, and Moonraker WebSocket/REST client behavior against the mock printer.

---

## Architecture & Codebase Map (for Contributors & AI Agents)

- **Core geometry & nesting**:
  - `src/geometry.ts` — settings, validation, multi-level tile/zone builder (`buildLevels`, `resolveZones`), per-tile `bottomless` & `openWalls` (`tileSettings`, `tileHasSolid`), divider math (`withoutDivider`, `withDivider`), flare warp, `tileGeometry` dispatch, binary STL.
  - `src/connections.ts` — wall dovetail/tongue contour math, 45° FDM tip bevels (`maleJointPolygon`, `femaleJointPolygon`, `jointTipChamfer`), fit checks, footprints.
  - `src/finish.ts` — watertight contour-loft mesher for rounded corners, pocket/floor fillets, rim breaks, 45° foot chamfers, and per-compartment bottomless bottom-cap splitting.
  - `src/levels.ts` & `src/zstack.ts` — open-seam floor dovetails + stepped half-lap wall locks (supporting both floored and bottomless merged spaces), removed outer walls, multi-level rod sockets (45° conical blind roofs), flat-printed 45°-chord rods, and 2.5D harmonized watertight mesher (`zStackTrayGeometry`, plus right-edge tactile pips `testMarks`).
  - `src/jointTest.ts` & `src/JointTestModal.tsx` — Joint Fit Test coupon generator, tolerance sweep math (`sweepTolerances`), calibration legend, and one-click tolerance apply.
  - `src/printing.ts` — MaxRects plate packer + true 2D hollow-shape occupancy nester (`packPlatesNested`, `hollowFootprint`), 3MF/STL/SVG exporters, ZIP print pack.
  - `src/project.ts` — project JSON schema v1–v5 migration and validation (including `bottomless`, `openWalls`, and `excluded`).
- **3D Viewport, State, Slicing & Manufacturing**:
  - `src/viewportEngine.ts` & `src/Viewport.tsx` — Three.js stage, semi-transparent 3D Drawer shell (`showDrawer`), 3D plate badges (`showPlates`), handle drag, and 3D element picking/highlighting (`ElementSelection`: dividers, shared walls, outer walls, cell floors).
  - `src/appState.tsx` — shared React context for Design, Slice, Print, Undo/Redo (`src/history.ts`), and Joint Fit Test state.
  - `src/design/DesignView.tsx` & `src/design/FinishPanel.tsx` — Design workspace UI, `Delete`/`Backspace` element deletion, `Ctrl/⌘Z` capture-phase Undo/Redo, and technical section drawings (`src/drawings.tsx`).
  - `src/jobs.ts` — localStorage-backed slicing store (`jobs`, independent `testJob`, monotonic `versions` counter, deterministic `designHash` stale detection).
  - `server/profiles.ts` & `server/slicer-bridge.ts` — local Vite middleware wrapping PrusaSlicer CLI (`/api/slicer/*`), INI merging, override allowlist/bounds, versioned `gcodeFilename`, PNG thumbnail injection.
  - `src/slicing/*` — Slicing workspace (`SlicingView.tsx`), sequential client queue (`runner.ts`), Web Worker G-code parser & 3D toolpath preview.
  - `src/manufacturing/*` — direct Moonraker WebSocket/HTTP client (`moonraker.ts`), live webcam + job strip (`Stage.tsx`), plate/queue/files/history management (`JobsPanel.tsx`), version badge parser (`format.ts`), safety confirmation dialogs.

### Hardware Calibration Log (Ender-3 Pro Bowden + SKR Mini E3 V3.0 + Klipper)

Notes from physical test prints used to tune the bundled `ender3pro-klipper-fast-draft.ini` profile (helpful context if you fork or adapt the default profile):

- **Thermistor offset**: On a stock Creality thermistor (`EPCOS 100K B57560G104F`) configured as `ATC Semitec 104GT-2` in Klipper `printer.cfg`, displayed temperature reads ~12–15 °C high (`220 °C` displayed ≈ `~205 °C` real). Adjust `temperature` in the profile if your thermistor is calibrated true-to-spec.
- **Bowden Pressure Advance**: Direct-drive PA (`0.04`) caused corner dog-ears that blocked dovetails; `SET_PRESSURE_ADVANCE ADVANCE=0.35 SMOOTH_TIME=0.06` in `start_gcode` (with `0.45` in `printer.cfg`) kept corners crisp without extruder torque skips on `2000 mm/s²` infill reversals.
- **Validated fit clearance**: **`0.20 mm`** tested smooth and snug on chamfered-tip dovetails with `0.28 mm` layer height, `6 mm` retraction @ `45 mm/s`, `retract_lift = 0`, `avoid_crossing_perimeters = 1`, and `45 mm/s` outer perimeters.

---

## Reference & License

Inspired by [Catch-All Trays / Desk organizer by HribaDesign](https://www.printables.com/model/376225-catch-all-trays-desk-organizer). Slotly generates original tray, dovetail, tongue-and-slot, and half-lap geometry (not dimensionally compatible with that system's connectors).

Released under the [MIT License](LICENSE). Contributions welcome — see [CONTRIBUTING.md](CONTRIBUTING.md).
