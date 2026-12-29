# Slotly

**Turn the measurements of a drawer or a shelf into interlocking, zero-glue 3D-printed organizers — designed, calibrated, nested, sliced, and printed from one browser workspace.**

[![License: MIT](https://img.shields.io/badge/License-MIT-blue.svg)](LICENSE)
![React + TypeScript + Three.js](https://img.shields.io/badge/Stack-React%20%7C%20TypeScript%20%7C%20Three.js-18181b)
![PrusaSlicer + Klipper](https://img.shields.io/badge/Manufacturing-PrusaSlicer%20CLI%20%7C%20Klipper%2FMoonraker-2563eb)

<br />

![Slotly 3D drawer organizer configurator with semi-transparent drawer shell and plate badges](docs/screenshots/design-drawer-3d.png)

---

## Why Slotly?

Store-bought drawer trays never match real furniture dimensions. Grid systems eat vertical space with baseplates and force you to assemble dozens of separate CAD files by hand. Static STL generators stop the moment you hit download — leaving you to figure out fit tolerances, bed layout, slicing, and print revisions on your own.

**Slotly closes the entire loop from tape measure to finished drawer:**

- **Exact millimeter fit, no baseplate, no glue.** Enter the inside width, length and height of your drawer, or the space on your shelf. If the organizer is larger than your print bed, Slotly splits it into slide-fit interlocking modules (dovetail or tongue-and-slot) that lock tightly from the front-left corner.
- **In a drawer or on a shelf.** In a drawer the trays have no bottom and no outer walls, because the drawer already has both: less filament and shorter prints. On a shelf they have both, so you can lift one out with everything in it. Change it for all trays, or for one.
- **Direct 3D CAD editing — built for non-CAD users.** Drag walls and dividers directly in 3D, merge bays across module boundaries, stack layers that each have their own size, columns and rows, group modules, or delete a group, a module or a single wall, divider or bottom with one keypress to save up to 60% filament.
- **Zero-guesswork fit calibration.** Before printing a whole drawer, print a 15-minute tolerance sweep coupon (`±0.05 mm` steps with tactile pips), test the slide fit in your hand, and click **Apply** to propagate that exact clearance to every joint.
- **Smart 2D nesting + local slicing + direct printing.** Export print-ready 3MF/STL/ZIP files for any slicer — or stay inside Slotly to pack hollow pieces onto fewer plates, slice via local PrusaSlicer CLI with automatic version numbers (`v1`, `v2`, …), and send jobs straight to Klipper / Moonraker.

---

## How It Works (5-Minute Walkthrough)

| Step | What you do | What Slotly handles automatically |
| :--- | :--- | :--- |
| **1. Measure** | Choose **In a drawer** or **On a shelf**, enter the size, and choose your **Printer** (or custom bed size). | Calculates the minimum tile grid that fits your bed with safe margins and automatically orients rectangular beds. |
| **2. Sculpt in 3D** | Drag dividers, click seams to **merge bays**, press **More options → Add a layer on top** for a stacked layer and drag its walls or outer edges to size it on its own. Click a module, or double-click for one wall, divider or bottom, then hit **`Delete`**. **`Ctrl/⌘ G`** groups modules. Trays that would not stay up turn red, with a one-click rod fix. | Keeps every geometry watertight with 45° FDM tip bevels, floor dovetails, stepped half-lap wall locks, and support-free rod sockets. |
| **3. Test the Fit** | Slice and print the **Fit test**, the first entry on the **Slice** page, and pick the socket that clicks in best. | Generates labeled tolerance coupons (`-0.05` / `0` / `+0.05 mm`) for only the joint types active in your design. |
| **4. Nest & Slice** | Press **Next: slice** and slice every plate, or choose **Use another slicer** there to download 3MF, STL and SVG files as a ZIP. | Packs solid trays with MaxRects and interlocks hollow bottomless frames inside each other's cavities (`0° / 90° / 180° / 270°`, ≥ 6 mm clearance). |
| **5. Print** | Open the **Print** workspace and send versioned plates (`v1`, `v2`, …) to Klipper / Moonraker. | Streams live temperatures, progress, webcam feed, and job queue with confirmation gates on every physical action. |
| **6. Save & revisit** | Give the drawer a name in the top bar and choose **Save**, then open **Library** to revisit a drawer or reprint a plate. | Keeps design revisions, sliced files and print runs together for each drawer. |

---

## Feature Showcase

<table>
  <tr>
    <td width="50%" valign="top">
      <img src="docs/screenshots/slice-workspace.png" alt="Slotly Slice workspace with 3D G-code toolpath preview and PrusaSlicer CLI profiles" />
      <br />
      <strong>02 · Slice — Local PrusaSlicer CLI &amp; 3D Toolpaths</strong><br />
      Slice every nested plate without leaving the browser. Inspect exact 3D extrusion toolpaths, layer counts, print time, and filament cost, tweak safe quick overrides (layer height, walls, infill, brim, temps), and automatically tag each slice with a monotonic version (<code>v1</code>, <code>v2</code>, …).
    </td>
    <td width="50%" valign="top">
      <img src="docs/screenshots/print-workspace.png" alt="Slotly Print workspace connected to Klipper and Moonraker with live webcam and temperatures" />
      <br />
      <strong>03 · Print — Direct Klipper / Moonraker Control</strong><br />
      Upload versioned G-code over Wi-Fi, manage Moonraker's job queue, keep track of what is left on each spool and pause for a filament change, monitor live nozzle/bed temperature curves, toolhead XYZ, layer progress, and webcam feed — with built-in bed-clear confirmations and a press-and-hold <strong>E-STOP</strong>.
    </td>
  </tr>
  <tr>
    <td width="50%" valign="top">
      <img src="docs/screenshots/bottomless-frame-3d.png" alt="Bottomless open-wall divider frame in 3D drawer view" />
      <br />
      <strong>Bottomless &amp; Open-Wall Material Saving</strong><br />
      Trays in a drawer start with <strong>No bottom</strong> and <strong>No outer walls</strong>: the drawer serves as both. A wall stays only where a tray would fall apart without it. Cuts filament by ~35–60% (here <code>473 cm³ → 187 cm³</code>) and shrinks a 6-plate drawer down to 2 plates — while keeping merged bays locked with full-height stepped half-lap wall joints.
    </td>
    <td width="50%" valign="top">
      <img src="docs/screenshots/nested-plates-2d.png" alt="2D shape-nested print plates in the Slice workspace" />
      <br />
      <strong>True 2D Hollow-Shape Nesting</strong><br />
      Instead of wasting bed space on rectangular bounding boxes, Slotly computes the exact 2D wall silhouette of hollow L-shapes, U-shapes, and divider blades and nests them inside each other's open cavities across <code>0° / 90° / 180° / 270°</code> rotations — guaranteeing <strong>≥ 6 mm</strong> part clearance and <code>5 mm</code> bed margins.
    </td>
  </tr>
  <tr>
    <td width="50%" valign="top">
      <img src="docs/screenshots/multilevel-stack-3d.png" alt="Two-layer stacked organizer with vertical support rods" />
      <br />
      <strong>Multi-Level Stacking &amp; Deep Drawers</strong><br />
      Deep drawers shouldn't waste vertical space. Add full or partial upper shelves (<code>+ L2</code>, <code>+ L3</code>) supported by corner or edge rods with 45° conical blind roofs (zero supports required). Print flat 45°-chord rods right alongside your trays or drop in standard store-bought dowels.
    </td>
    <td width="50%" valign="top">
      <img src="docs/screenshots/joint-fit-test.png" alt="Fit test in three steps: print, try, pick" />
      <br />
      <strong>Built-In Joint Fit Test Calibration</strong><br />
      Every filament and printer holds tolerances slightly differently. Print a single ~14 mm test plate containing 3-step or 5-step clearance coupons for your active joints (wall dovetails, merged seams, rod sockets). Feel the tactile pips on the right edge (<code>•</code> tightest → <code>•••</code> loosest), and press <strong>This one fits</strong> beside the best one.
    </td>
  </tr>
</table>

---

## Getting Started

### Prerequisites

- **Node.js 22.13+** with built-in SQLite support and **npm**
- **PrusaSlicer 2.9+** *(optional — only needed if you want one-click in-browser slicing; Export to 3MF/STL/ZIP works without it)*
- **Klipper + Moonraker** *(optional — only needed for direct printer control; you can also test the Print tab using the bundled mock printer)*

### 1. Run Slotly Locally (2 Minutes)

```sh
git clone https://github.com/breadowners/slotly.git
cd slotly
npm install
npm run dev
```

Open **`http://localhost:5173`** in your browser.

> **Prefer a production build?** Run `npm start` to build and serve at **`http://localhost:4173`**.

Both `npm run dev` and `npm start` automatically start the local slicer bridge (`/api/slicer/*`), which only accepts loopback/same-origin requests from your computer. If you host the static build (`dist/`) on any web server, **Design** and the **3MF / STL / SVG download** continue to work 100% client-side in the browser.

---

### 2. Enable In-Browser Slicing (Optional — Local PrusaSlicer CLI)

When you switch to the **Slice** workspace, Slotly invokes your local PrusaSlicer CLI (and provides an **Open in PrusaSlicer** button whenever you want to inspect or tweak a plate in the desktop GUI).

Slotly automatically looks for PrusaSlicer in the following order:
1. `PRUSASLICER_PATH` environment variable
2. `/Applications/Original Prusa Drivers/PrusaSlicer.app` and `/Applications/PrusaSlicer.app` (macOS)
3. Any `PrusaSlicer*.app` in `/Applications` or `~/Applications`, or Spotlight (`com.prusa3d.slic3r`)
4. `prusa-slicer` on your system `PATH` (Linux / Windows / Homebrew)

If PrusaSlicer is installed in a custom location, point Slotly to it on startup:

```sh
PRUSASLICER_PATH="/Applications/Original Prusa Drivers/PrusaSlicer.app" npm run dev
```

**What the slicer bridge does automatically:**
- **Preserves your exact 2D plate nesting** (`--dont-arrange`), centers each plate on the profile's printable area, validates non-empty/in-bounds extrusion, and embeds a PNG thumbnail for Moonraker / Mainsail.
- **Bundled profiles (`slicer/profiles/*.ini`, or `SLOTLY_PROFILES_DIR`):**
  - `ender3pro-klipper-fast-draft.ini` *(default)* — tuned on real Ender-3 Pro Bowden Klipper prints (0.28 mm draft, 220 °C PLA, Pressure Advance, crisp 45 mm/s outer perimeters, 6 mm retraction, zero supports, 1 skirt loop).
  - `ender3pro-klipper-calibrated.ini` — conservative calibrated baseline selectable in the profile dropdown.
- **Auto-loads your filament presets** from PrusaSlicer's user folder (`~/Library/Application Support/PrusaSlicer/filament` on macOS, or `PRUSASLICER_DATADIR`), merging only non-G-code filament keys safely over the active profile.
- **Automatic print versioning (`v1`, `v2`, …):** every re-slice increments a per-plate version embedded in the G-code filename so new uploads never overwrite earlier prints on your printer.
- **Safe parameter guardrails:** quick overrides and allowlisted `key = value` advanced overrides are bounds-checked; custom G-code, nozzle/filament geometry, and bed bounds remain protected.

---

### 3. Connect Your Klipper / Moonraker Printer (Optional)

Open the **Print** workspace and enter your printer's Moonraker URL (defaults to `http://mainsailos.local`, editable and saved locally). Slotly connects directly from your browser over JSON-RPC WebSocket with automatic reconnect and HTTP fallback.

#### Reference Hardware Setup (Modified Ender-3 Pro)

> **Using a stock printer (Marlin, Prusa, Bambu Lab, etc.)?** No hardware modifications are required to use Slotly — **Design**, **Joint Fit Test**, **2D Nesting**, **3MF / STL download**, and **Local PrusaSlicer CLI Slicing** work with any 3D printer.

The wireless **Print** workspace and bundled default slicing profile were built and tested on a **modified Creality Ender-3 Pro** upgraded for Klipper over Wi-Fi:

| Component | Hardware / Software | Role |
| :--- | :--- | :--- |
| **3D Printer** | Creality **Ender-3 Pro** *(stock Bowden extruder, hotend & thermistor)* | Prints all trays flat at `Z = 0` without supports |
| **Upgraded Motherboard** | **BIGTREETECH SKR Mini E3 V3.0** *(32-bit, silent TMC2209 drivers)* | Replaces the stock Creality board to run **Klipper** firmware |
| **Host Computer** | **Raspberry Pi** running **MainsailOS** *(Klipper + Moonraker + webcam)* | Drives Klipper over USB and exposes the Moonraker WebSocket/REST API |
| **Network** | Connected to **home Wi-Fi** (`http://mainsailos.local`) | Enables completely wireless G-code upload, queueing, and live monitoring from your browser |

#### Allow Slotly in `moonraker.conf`

Add your local Slotly origin under `[authorization]` in your printer's `moonraker.conf` and restart Moonraker:

```ini
[authorization]
cors_domains:
    http://localhost:*
    http://127.0.0.1:*
```

> **Important:** Run Slotly locally over **HTTP** (`http://localhost:5173`) when connecting to a LAN printer. Browsers block HTTPS pages from connecting to HTTP local-network printers (mixed-content security policy). Every physical command (start, pause, cancel, emergency stop, heater targets, raw G-code) requires explicit confirmation.

#### Try the Print Workspace Without a Physical Printer

Slotly ships with a realistic local Moonraker/Klipper simulator (`tools/mock-moonraker.mjs`) featuring WebSocket JSON-RPC, REST uploads, job queue, history, temperature curves, layer progress, emergency stop, and a live webcam stream:

```sh
npm run mock:printer
# Starts at http://127.0.0.1:7125
# Optional faster run: npm run mock:printer -- --port 7126 --speed 20 --print-seconds 60
```

Paste `http://127.0.0.1:7125` into the **Print** tab to test uploading, slicing, queueing, and monitoring end to end.

---

## Public website

Live at **[slotly-app.pages.dev](https://slotly-app.pages.dev)**. `npm run site:build` makes this version for everyone in `dist-public/`: **Design**, **Print** and **My designs**, as static files. It has no server, no library and no printer connection, so it can be hosted anywhere. Visitors choose their printer from OrcaSlicer's list (399 models), slice in their own browser and download the G-code, or open a plate in PrusaSlicer or EasyPrint. **My designs** keeps every drawer they make in that browser (`src/designs/`), and any of them can be saved as a file. Nothing is uploaded, except a plate the visitor opens in PrusaSlicer or EasyPrint: it goes through [Prusa's import service](https://slicer.printables.com/developers/import).

```bash
npm run site:build     # downloads the pinned slicing engine once (checked against its SHA-256), then builds
npm run site:preview   # http://localhost:4180
npm run site:printers  # after a new engine version: rebuilds the printer list and test-slices a full bed on every printer
```

- GitHub publishes it after every push to `main`: see [Updates](#updates).
- The slicing engine is the unmodified [Muon3D Slicer Engine](https://github.com/Muon-3D/muon3d-slicer-engine) (OrcaSlicer's slicer as WebAssembly, AGPL-3.0). It is not part of this repository; the site serves it with its licence, authors and source links, and the Slice page links to them.
- `site/_headers` holds the response headers for Cloudflare Pages. With the two cross-origin isolation headers slicing uses several cores; on hosts without them it uses one and is slower.
- Visits are counted with Cloudflare Web Analytics, without cookies or personal data. Cloudflare Pages adds the counter when it publishes (Workers & Pages → slotly-app → Metrics), and `site/_headers` allows it. It is not in the code, so your own copy counts nothing.
- G-code from the site is checked for size and missing parts, but none of it has been printed yet: the calibration below was done with PrusaSlicer. Watch the first layer closely, and compare the start code with your own slicer before a first print.

## Updates

GitHub `main` is the one source. Every push runs the tests and builds both versions (`.github/workflows/publish.yml`). Only if all of it passes:

- **The public website** is published to Cloudflare Pages. This needs two repository secrets: `CLOUDFLARE_API_TOKEN` (permission *Account → Cloudflare Pages → Edit*) and `CLOUDFLARE_ACCOUNT_ID`.
- **Home servers** follow. The branch `live` moves to the new version, and a server set up once with `sudo bash tools/home/install.sh` updates at once: `.githooks/pre-push` on the computer you push from waits for the tests and tells the server (switch it on as described in that file). A version it missed is picked up at start-up or at night. The server builds the version in its own folder, starts it on another port as a trial, and only then replaces the running one. It waits while a plate is being sliced, goes back by itself if the new version does not answer, and never touches the library, settings or printer. `journalctl -u slotly-sync` shows what it did.

To undo an update, revert it on `main`. The pictures in this README are retaken with `npm run screenshots` (on a computer with PrusaSlicer).

## Private online library

In **Design → Save**, choose **New drawer** for a separate history or select an existing drawer to add a version. Each drawer has its own ID, so names can repeat. Opening a library version keeps its drawer selected. Opening a local file or resetting the design starts a new drawer. **Download JSON** still works on static hosting. The working draft stays in this browser.

In **Library**, select a saved design for a read-only 3D preview. **Open in Design** loads a working copy. You can also import older Slotly JSON files, Slotly print-pack ZIPs and text G-code up to 70 MB. Every successful slice archives its project snapshot when available, the centered plate 3MF and the exact G-code. **Saved plates** shows each plate once, in numerical order, with the latest slice for that design version. Choose a plate and use **Slice version** to inspect or download an earlier file. New slice numbers start at 1 for each plate in each design version. Existing G-code keeps its original filename and version.

**Slices** and **Prints** group plates by drawer. Choose a design version within a drawer, then choose a plate. Use **Print run** to review individual attempts. The preview, downloads and reprint action follow the selected record. Unlinked files and printer jobs stay in separate groups. A repeated filename alone cannot establish which drawer a file came from.

**Prints** syncs Moonraker history when you open Library with a connected printer. **Print → History → View** opens an individual job. Older slices may have only G-code, which you can still inspect layer by layer. For jobs without an archived file, use **Save printer file** while connected to the original printer. A missing file or ambiguous match leaves a history record. Filename-based matches are labeled. Always verify the preview and machine compatibility.

**Reprint** checks the archived file's SHA-256 digest and asks you to confirm the printer, material and clear bed. It uploads under a unique name and starts the original G-code on the same idle printer. To change the print settings or target machine, open the design and slice again.

### Access and storage

A fresh installation starts with an empty library. The repository and client build contain no saved projects, print history or account configuration. Each installation uses its own storage on the host. A static site supports design and export only. Run the server to save online.

**On your computer** run `npm run private` and open [Library](http://localhost:5199/#library). Localhost has owner access, so use a trusted computer and a separate browser profile for each person. Printer connections are opt-in. In **Print**, check the Moonraker address and select **Connect** once to enable automatic reconnection.

**On your other devices** use [Tailscale Serve](https://tailscale.com/docs/features/tailscale-serve) with the server running. To link your local library and printer to your own Tailscale login, set the server-side environment variable before starting Slotly. Substitute your login in this example.

```sh
SLOTLY_OWNER_LOGIN=you@example.com npm run private
# In another terminal, if you have no existing Serve route
tailscale serve --https=8443 http://localhost:5199
```

Open the private HTTPS address Serve prints and select **Library**. Keep the computer awake. A persistent alternative to the environment variable is an `owner.sha256` file in the library directory containing the lowercase hexadecimal SHA-256 digest of the trimmed, lowercased login. The environment variable takes priority. Restart after changing either setting.

- Other authenticated logins get separate libraries, print histories, slice caches and browser drafts. They can save, preview, slice with bundled profiles and connect their own browser-accessible HTTPS Moonraker server. Only the owner can use the host printer proxy, personal presets and desktop slicer.
- Without an owner binding, every remote login gets a separate library. Remote requests with no identity are denied. Changing a login changes its library association. The server administrator has access to the data on disk.
- Keep the service on loopback behind Serve and restrict access to trusted tailnet members. This setup relies on Serve to verify identities and remove spoofed headers. Avoid public hosting, Funnel and generic forwarding proxies. Anyone with direct access to localhost has owner access.

**Storage and backups** use `~/.slotly/library/library.sqlite` for the owner and `accounts/<login hash>/library.sqlite` under that directory for other logins. The same paths apply to `npm run dev`, `npm start` and `npm run private`. To back up, stop Slotly and copy the library directory. Keep data outside the checkout and the web root. The archive grows as you save and slice. Each library recovers its own rolling cache of up to 48 previous slices. Setting `SLOTLY_LIBRARY_DIR` creates an independent storage location with its own cache unless you explicitly set `SLOTLY_SLICER_DIR`. Use a separate cache for each installation.

### Recover older prints

Open Library once to import the cache, then run these optional commands on the host.

```sh
npm run import:history
npm run restore:projects -- "Drawer 01" first.slotly.json second.slotly.json
```

These commands write to the local owner’s library. The first command reads Moonraker at `SLOTLY_PRINTER` (default `http://mainsailos.local`), saves job records and copies surviving G-code when size and modification time match. The second imports each project export as a separate drawer in file modification order and uses the default local PrusaSlicer profile in a temporary directory. Rebuilt 3MFs are attached only when the plate number and movement commands match a cached slice. Original G-code stays unchanged. Neither command starts a print.

---

## Controls & Design Reference

### Direct 3D Editing Shortcuts

| Action | How |
| :--- | :--- |
| **Select a tile / zone** | Click any tray in the 3D view or in the plan on the right |
| **Resize the drawer, shelf or trays** | Drag a side of the drawer, or the number of a size, in 3D or Top view (`1 mm` / `5 mm` with Shift / free with Alt). Click a number to type it |
| **Resize compartments** | Drag divider handles in 3D or Top view (`0.5 mm` / `5 mm` / free snap) |
| **Trays with or without a bottom or outer walls** | **No bottom / With bottom** and **No outer walls / With outer walls** under the tray height, or **More for this tray** for a single one |
| **Delete a single wall, divider, or bottom** | Double-click it in 3D, then press **`Delete`** or **`Backspace`** |
| **Undo / Redo** | **`Ctrl+Z` / `⌘Z`** and **`Ctrl+Shift+Z` / `⌘Shift+Z`** (or toolbar buttons) |
| **Inspect inside the drawer** | **Show → Drawer** above the 3D view, on from the start |
| **See which plate a tray is on** | **Show → Plate numbers** |
| **Check clearance & height** | **Show → Pull apart**, **Sizes** or **Printer bed** |

### Supported Printers & Physical Limits

- **Built-in printer presets:** Ender 3 Pro *(default)*, Ender 3 V3 SE, Prusa MINI+, Prusa MK4S, Prusa CORE One, Prusa XL, Bambu Lab A1 mini, Bambu Lab A1 / P1S / X1C, Bambu Lab H2D, Voron 2.4 350 — plus **Custom** for any bed `≥ 50 mm` per axis.
- **Physical-only guardrails:** organizer height scales up to your printer's Z height (and, in a drawer, `1 mm` below its inside height). Physical minimums: `0.8 mm` walls, `0.6 mm` base, `20 mm` modules, `2 mm` compartment openings.
- **Watertight edge finishes & flare:** contour-lofted outer corner radii, concentric pocket fillets, floor scoop fillets, top chamfers/fillets, 45° anti-elephant's-foot bottom chamfers, and `0–45°` outward wall flare (ideal for EDC entry trays).

### What You Download

- **Slice → Use another slicer (ZIP):** arranged `.3mf` per plate, alternate combined `.stl` per plate, top-view `.svg` bed maps rendered from the exact exported meshes, `plate-manifest.json`, `project.slotly.json` (schema v5; v1–v4 migrate automatically), and `START-HERE.txt`.
- **Design → More for this tray → Download as STL:** binary `.stl` for the selected tray.
- **Print orientation:** all modules print flat, base-down at `Z = 0` in millimeters — no supports, no rafts, no glue.

---

## Available Scripts & Verification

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

---

## Architecture & Developer Guide (for Contributors & AI Agents)

<details>
<summary><strong>Codebase Map &amp; Hardware Calibration Log</strong> (click to expand)</summary>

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

### Hardware Calibration Log (Ender-3 Pro Bowden + SKR Mini E3 V3.0 + Klipper)

Notes from physical test prints used to tune the bundled `ender3pro-klipper-fast-draft.ini` profile (helpful context when adapting the profile to another printer):

- **Thermistor offset:** On a stock Creality thermistor (`EPCOS 100K B57560G104F`) configured as `ATC Semitec 104GT-2` in Klipper `printer.cfg`, displayed temperature reads ~12–15 °C high (`220 °C` displayed ≈ `~205 °C` real). Lower `temperature` in your profile if your thermistor is calibrated true-to-spec.
- **Bowden Pressure Advance:** Direct-drive PA (`0.04`) caused corner dog-ears that blocked dovetails; `SET_PRESSURE_ADVANCE ADVANCE=0.35 SMOOTH_TIME=0.06` in `start_gcode` (with `0.45` in `printer.cfg`) kept corners crisp without extruder torque skips on `2000 mm/s²` infill reversals.
- **Validated fit clearance:** **`0.20 mm`** tested smooth and snug on chamfered-tip dovetails with `0.28 mm` layer height, `6 mm` retraction @ `45 mm/s`, `retract_lift = 0`, `avoid_crossing_perimeters = 1`, and `45 mm/s` outer perimeters.

</details>

---

## Contributing, Reference & License

Contributions, bug reports, new printer presets, and slicing profiles are warmly welcome — see [CONTRIBUTING.md](CONTRIBUTING.md) to get started.

Slotly is free. If it is useful to you, you can [buy me a coffee](https://ko-fi.com/mengxihe).

Released under the [MIT License](LICENSE).
