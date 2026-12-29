# Run your own copy

[Back to the README](../README.md)

The website [slotly-app.pages.dev](https://slotly-app.pages.dev) needs none of this. Your own copy adds slicing with PrusaSlicer, direct printing over Klipper and Moonraker, and a library with every design, slice and print.

- [Prerequisites](#prerequisites)
- [Run Slotly locally](#1-run-slotly-locally-2-minutes)
- [Slicing with PrusaSlicer](#2-enable-in-browser-slicing-optional--local-prusaslicer-cli)
- [Connect a Klipper printer](#3-connect-your-klipper--moonraker-printer-optional)
- [Private online library](#private-online-library)
- [Public website](#public-website)
- [Updates](#updates)

![The Print page connected to a simulated printer](screenshots/print-workspace.png)

## Prerequisites

- **Node.js 22.13+** with built-in SQLite support and **npm**
- **PrusaSlicer 2.9+** *(optional — only needed if you want one-click in-browser slicing; Export to 3MF/STL/ZIP works without it)*
- **Klipper + Moonraker** *(optional — only needed for direct printer control; you can also test the Print tab using the bundled mock printer)*

## 1. Run Slotly Locally (2 Minutes)

```sh
git clone https://github.com/breadowners/slotly.git
cd slotly
npm install
npm run dev
```

Open **`http://localhost:5173`** in your browser.

> **Prefer a production build?** Run `npm start` to build and serve at **`http://localhost:4173`**.

Both `npm run dev` and `npm start` automatically start the local slicer bridge (`/api/slicer/*`), which only accepts loopback/same-origin requests from your computer. If you host the static build (`dist/`) on any web server, **Design** and the **3MF / STL / SVG download** continue to work 100% client-side in the browser.

## 2. Enable In-Browser Slicing (Optional — Local PrusaSlicer CLI)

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

## 3. Connect Your Klipper / Moonraker Printer (Optional)

Open the **Print** workspace and enter your printer's Moonraker URL (defaults to `http://mainsailos.local`, editable and saved locally). Slotly connects directly from your browser over JSON-RPC WebSocket with automatic reconnect and HTTP fallback.

### Reference Hardware Setup (Modified Ender-3 Pro)

> **Using a stock printer (Marlin, Prusa, Bambu Lab, etc.)?** No hardware modifications are required to use Slotly — **Design**, **Joint Fit Test**, **2D Nesting**, **3MF / STL download**, and **Local PrusaSlicer CLI Slicing** work with any 3D printer.

The wireless **Print** workspace and bundled default slicing profile were built and tested on a **modified Creality Ender-3 Pro** upgraded for Klipper over Wi-Fi:

| Component | Hardware / Software | Role |
| :--- | :--- | :--- |
| **3D Printer** | Creality **Ender-3 Pro** *(stock Bowden extruder, hotend & thermistor)* | Prints all trays flat at `Z = 0` without supports |
| **Upgraded Motherboard** | **BIGTREETECH SKR Mini E3 V3.0** *(32-bit, silent TMC2209 drivers)* | Replaces the stock Creality board to run **Klipper** firmware |
| **Host Computer** | **Raspberry Pi** running **MainsailOS** *(Klipper + Moonraker + webcam)* | Drives Klipper over USB and exposes the Moonraker WebSocket/REST API |
| **Network** | Connected to **home Wi-Fi** (`http://mainsailos.local`) | Enables completely wireless G-code upload, queueing, and live monitoring from your browser |

### Allow Slotly in `moonraker.conf`

Add your local Slotly origin under `[authorization]` in your printer's `moonraker.conf` and restart Moonraker:

```ini
[authorization]
cors_domains:
    http://localhost:*
    http://127.0.0.1:*
```

> **Important:** Run Slotly locally over **HTTP** (`http://localhost:5173`) when connecting to a LAN printer. Browsers block HTTPS pages from connecting to HTTP local-network printers (mixed-content security policy). Every physical command (start, pause, cancel, emergency stop, heater targets, raw G-code) requires explicit confirmation.

### Try the Print Workspace Without a Physical Printer

Slotly ships with a realistic local Moonraker/Klipper simulator (`tools/mock-moonraker.mjs`) featuring WebSocket JSON-RPC, REST uploads, job queue, history, temperature curves, layer progress, emergency stop, and a live webcam stream:

```sh
npm run mock:printer
# Starts at http://127.0.0.1:7125
# Optional faster run: npm run mock:printer -- --port 7126 --speed 20 --print-seconds 60
```

Paste `http://127.0.0.1:7125` into the **Print** tab to test uploading, slicing, queueing, and monitoring end to end.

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
- G-code from the site is checked for size and missing parts, but none of it has been printed yet: the [calibration](development.md#hardware-calibration-log-ender-3-pro-bowden--skr-mini-e3-v30--klipper) was done with PrusaSlicer. Watch the first layer closely, and compare the start code with your own slicer before a first print.

## Updates

GitHub `main` is the one source. Every push runs the tests and builds both versions (`.github/workflows/publish.yml`). Only if all of it passes:

- **The public website** is published to Cloudflare Pages. This needs two repository secrets: `CLOUDFLARE_API_TOKEN` (permission *Account → Cloudflare Pages → Edit*) and `CLOUDFLARE_ACCOUNT_ID`.
- **Home servers** follow. The branch `live` moves to the new version, and a server set up once with `sudo bash tools/home/install.sh` updates at once: `.githooks/pre-push` on the computer you push from waits for the tests and tells the server (switch it on as described in that file). A version it missed is picked up at start-up or at night. The server builds the version in its own folder, starts it on another port as a trial, and only then replaces the running one. It waits while a plate is being sliced, goes back by itself if the new version does not answer, and never touches the library, settings or printer. `journalctl -u slotly-sync` shows what it did.

To undo an update, revert it on `main`. The pictures in `docs/screenshots` are retaken with `npm run screenshots` (on a computer with PrusaSlicer).
