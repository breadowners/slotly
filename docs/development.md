# Development

[Back to the README](../README.md)

How to contribute is in [CONTRIBUTING.md](../CONTRIBUTING.md).

## Scripts and checks

```sh
npm run dev           # Start Vite dev server + local slicer bridge (http://localhost:5173)
npm start             # Build + serve production app + local slicer bridge (http://localhost:4173)
npm run private       # Build and serve on localhost:5199 for private access
npm run build         # TypeScript type-check + production Vite bundle
npm test              # Full test suite including geometry, library, slicer bridge and mock printer
npm run mock:printer  # Simulated Moonraker/Klipper server at http://127.0.0.1:7125
```

`npm test` continuously verifies:
- **Watertight 2-manifold geometry** (closed edges, consistent outward winding, positive signed volume) across floored, bottomless, open-outer-wall, flared, edge-finished (`SHARP`, `MACHINED`, `STANDARD`, `SOFT`), dovetail/tongue, open-seam, multi-level rod socket, and joint fit test meshes.
- **Collision-free 2D shape nesting** (exact mesh-to-mesh clearance `≥ 6 mm` and strict bed bounds across `0° / 90° / 180° / 270°` rotations).
- **Library history and privacy** including separate accounts, per-drawer revisions, versioned plate files, and reprints against a simulated printer.
- **End-to-end reliability:** 3MF / STL / SVG / ZIP export round-trips, project JSON v1–v5 migration, Undo/Redo history, PrusaSlicer bridge security & INI merging, and Moonraker WebSocket/REST client behavior.

## Codebase map

### Core Geometry, Joints & Nesting

- `src/geometry.ts` — settings, validation, multi-level tile/zone builder (`buildLevels`, `resolveZones`), per-tile `bottomless` & `openWalls` (`tileSettings`, `tileHasSolid`), trays without walls along the drawer (`openSides`, `openDrawerSides`), divider math (`withoutDivider`, `withDivider`), flare warp, `tileGeometry` dispatch, binary STL.
- `src/connections.ts` — wall dovetail/tongue contour math, 45° FDM tip bevels (`maleJointPolygon`, `femaleJointPolygon`, `jointTipChamfer`), fit checks, footprints.
- `src/finish.ts` — watertight contour-loft mesher for rounded corners, pocket/floor fillets, rim breaks, 45° foot chamfers, and per-compartment bottomless bottom-cap splitting.
- `src/levels.ts` & `src/zstack.ts` — open-seam floor dovetails + stepped half-lap wall locks (supporting both floored and bottomless merged spaces), removed outer walls, multi-level rod sockets (45° conical blind roofs), flat-printed 45°-chord rods, and 2.5D harmonized watertight mesher (`zStackTrayGeometry`, plus right-edge tactile pips `testMarks`).
- `src/stack.ts` — whole-stack edits (pure): per-layer size and grid, deleting modules with whatever they held up, module groups, and group → module → part selection.
- `src/structure.ts` — basic structural check of stacked layers: trays that would drop or tip (joints carry no weight, only rods do), estimated load per layer (rod buckling, floor sag), and the rod placement that fixes it. A design's first stacked layer starts with that placement.
- `src/jointTest.ts` & `src/JointTestModal.tsx` — Joint Fit Test coupon generator, tolerance sweep math (`sweepTolerances`), calibration legend, and one-click tolerance apply.
- `src/printing.ts` — MaxRects plate packer + true 2D hollow-shape occupancy nester (`packPlatesNested`, `hollowFootprint`), 3MF/STL/SVG exporters, ZIP print pack.
- `src/project.ts` — project JSON schema v1–v6 migration and validation (including `place`, `bottomless`, `openSides`, `openWalls`, and `excluded`). v6 (per-layer `grid`, `groups`) is written only when a design uses it.

### 3D Viewport, State, Slicing & Manufacturing

- `src/viewportEngine.ts` & `src/Viewport.tsx` — Three.js stage, semi-transparent 3D Drawer shell (`showDrawer`), 3D plate badges (`showPlates`), handle drag, and 3D element picking/highlighting (`ElementSelection`: dividers, shared walls, outer walls, cell floors).
- `src/appState.tsx` — shared React context for Design, Slice, Print, Library, Undo/Redo (`src/history.ts`), and Joint Fit Test state.
- `src/design/DesignView.tsx` & `src/design/FinishPanel.tsx` — Design workspace UI, `Delete`/`Backspace` element deletion, `Ctrl/⌘Z` capture-phase Undo/Redo, and technical section drawings (`src/drawings.tsx`).
- `src/styles.css` — the "Shop drawing" look: one sheet, three line weights, square corners. Black means pressed or active, cyan marks what is being edited and its sizes, crimson marks what would fail or must stop. The 3D view reads its colours from here, so the colour tokens must stay `#rrggbb`.
- `src/rulers.ts` — graduated rulers along the Top view and the tick spacing used by the sliders. Top view is a plan: a very long lens keeps every layer at the same scale.
- `src/fonts/` — Routed Gothic (SIL OFL, see `OFL.md`) for figures and codes, bundled so nothing loads from outside; `slotly-one*.ttf` only adds a clearer digit 1 and is drawn by `tools/make-digit-one.py`.
- `src/jobs.ts` — `localStorage`-backed slicing store (`jobs`, independent `testJob`, monotonic `versions` counter, deterministic `designHash` stale detection).
- `server/profiles.ts` & `server/slicer-bridge.ts` — local Vite middleware wrapping PrusaSlicer CLI (`/api/slicer/*`), INI merging, override allowlist/bounds, versioned `gcodeFilename`, PNG thumbnail injection.
- `src/slicing/*` — Slicing workspace (`SlicingView.tsx`), sequential client queue (`runner.ts`), Web Worker G-code parser & 3D toolpath preview.
- `src/library/*`, `server/library.ts` and `server/access.ts` — Library workspace, SQLite archive and account isolation.
- `src/manufacturing/*` — direct Moonraker WebSocket/HTTP client (`moonraker.ts`), live webcam + job strip (`Stage.tsx`), plate/queue/files/history management (`JobsPanel.tsx`), version badge parser (`format.ts`), safety confirmation dialogs.

## Hardware Calibration Log (Ender-3 Pro Bowden + SKR Mini E3 V3.0 + Klipper)

Notes from physical test prints used to tune the bundled `ender3pro-klipper-fast-draft.ini` profile (helpful context when adapting the profile to another printer):

- **Thermistor offset:** On a stock Creality thermistor (`EPCOS 100K B57560G104F`) configured as `ATC Semitec 104GT-2` in Klipper `printer.cfg`, displayed temperature reads ~12–15 °C high (`220 °C` displayed ≈ `~205 °C` real). Lower `temperature` in your profile if your thermistor is calibrated true-to-spec.
- **Bowden Pressure Advance:** Direct-drive PA (`0.04`) caused corner dog-ears that blocked dovetails; `SET_PRESSURE_ADVANCE ADVANCE=0.35 SMOOTH_TIME=0.06` in `start_gcode` (with `0.45` in `printer.cfg`) kept corners crisp without extruder torque skips on `2000 mm/s²` infill reversals.
- **Validated fit clearance:** **`0.20 mm`** tested smooth and snug on chamfered-tip dovetails with `0.28 mm` layer height, `6 mm` retraction @ `45 mm/s`, `retract_lift = 0`, `avoid_crossing_perimeters = 1`, and `45 mm/s` outer perimeters.
