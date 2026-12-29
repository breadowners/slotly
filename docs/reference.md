# Reference

[Back to the README](../README.md)

- [Step by step](#step-by-step)
- [Features](#features)
- [Mouse and keyboard](#direct-3d-editing-shortcuts)
- [Printers and limits](#supported-printers--physical-limits)
- [What you download](#what-you-download)

The pictures show the version you run yourself, with **Slice**, **Print** and **Library**. On the website, slicing is on the **Print** page.

![The Design page of a drawer with six trays](screenshots/design-drawer-3d.png)

## Step by step

| Step | What you do | What Slotly handles automatically |
| :--- | :--- | :--- |
| **1. Measure** | Choose **In a drawer** or **On a shelf**, enter the size, and choose your **Printer** (or custom bed size). | Calculates the minimum tile grid that fits your bed with safe margins and automatically orients rectangular beds. |
| **2. Sculpt in 3D** | Drag dividers, click seams to **merge bays**, press **More options → Add a layer on top** for a stacked layer and drag its walls or outer edges to size it on its own. Click a module, or double-click for one wall, divider or bottom, then hit **`Delete`**. **`Ctrl/⌘ G`** groups modules. Trays that would not stay up turn red, with a one-click rod fix. | Keeps every geometry watertight with 45° FDM tip bevels, floor dovetails, stepped half-lap wall locks, and support-free rod sockets. |
| **3. Test the Fit** | Slice and print the **Fit test**, the first entry on the **Slice** page, and pick the socket that clicks in best. | Generates labeled tolerance coupons (`-0.05` / `0` / `+0.05 mm`) for only the joint types active in your design. |
| **4. Nest & Slice** | Press **Next: slice** and slice every plate, or choose **Use another slicer** there to download 3MF, STL and SVG files as a ZIP. | Packs solid trays with MaxRects and interlocks hollow bottomless frames inside each other's cavities (`0° / 90° / 180° / 270°`, ≥ 6 mm clearance). |
| **5. Print** | Open the **Print** workspace and send versioned plates (`v1`, `v2`, …) to Klipper / Moonraker. | Streams live temperatures, progress, webcam feed, and job queue with confirmation gates on every physical action. |
| **6. Save & revisit** | Give the drawer a name in the top bar and choose **Save**, then open **Library** to revisit a drawer or reprint a plate. | Keeps design revisions, sliced files and print runs together for each drawer. |

## Features

<table>
  <tr>
    <td width="50%" valign="top">
      <img src="screenshots/slice-workspace.png" alt="Slotly Slice workspace with 3D G-code toolpath preview and PrusaSlicer CLI profiles" />
      <br />
      <strong>02 · Slice — Local PrusaSlicer CLI &amp; 3D Toolpaths</strong><br />
      Slice every nested plate without leaving the browser. Inspect exact 3D extrusion toolpaths, layer counts, print time, and filament cost, tweak safe quick overrides (layer height, walls, infill, brim, temps), and automatically tag each slice with a monotonic version (<code>v1</code>, <code>v2</code>, …).
    </td>
    <td width="50%" valign="top">
      <img src="screenshots/print-workspace.png" alt="Slotly Print workspace connected to Klipper and Moonraker with live webcam and temperatures" />
      <br />
      <strong>03 · Print — Direct Klipper / Moonraker Control</strong><br />
      Upload versioned G-code over Wi-Fi, manage Moonraker's job queue, keep track of what is left on each spool and pause for a filament change, monitor live nozzle/bed temperature curves, toolhead XYZ, layer progress, and webcam feed — with built-in bed-clear confirmations and a press-and-hold <strong>E-STOP</strong>.
    </td>
  </tr>
  <tr>
    <td width="50%" valign="top">
      <img src="screenshots/bottomless-frame-3d.png" alt="Bottomless open-wall divider frame in 3D drawer view" />
      <br />
      <strong>Bottomless &amp; Open-Wall Material Saving</strong><br />
      Trays in a drawer start with <strong>No bottom</strong> and <strong>No outer walls</strong>: the drawer serves as both. A wall stays only where a tray would fall apart without it. Cuts filament by ~35–60% (here <code>473 cm³ → 187 cm³</code>) and shrinks a 6-plate drawer down to 2 plates — while keeping merged bays locked with full-height stepped half-lap wall joints.
    </td>
    <td width="50%" valign="top">
      <img src="screenshots/nested-plates-2d.png" alt="2D shape-nested print plates in the Slice workspace" />
      <br />
      <strong>True 2D Hollow-Shape Nesting</strong><br />
      Instead of wasting bed space on rectangular bounding boxes, Slotly computes the exact 2D wall silhouette of hollow L-shapes, U-shapes, and divider blades and nests them inside each other's open cavities across <code>0° / 90° / 180° / 270°</code> rotations — guaranteeing <strong>≥ 6 mm</strong> part clearance and <code>5 mm</code> bed margins.
    </td>
  </tr>
  <tr>
    <td width="50%" valign="top">
      <img src="screenshots/multilevel-stack-3d.png" alt="Two-layer stacked organizer with vertical support rods" />
      <br />
      <strong>Multi-Level Stacking &amp; Deep Drawers</strong><br />
      Deep drawers shouldn't waste vertical space. Add full or partial upper shelves (<code>+ L2</code>, <code>+ L3</code>) supported by corner or edge rods with 45° conical blind roofs (zero supports required). Print flat 45°-chord rods right alongside your trays or drop in standard store-bought dowels.
    </td>
    <td width="50%" valign="top">
      <img src="screenshots/joint-fit-test.png" alt="Fit test in three steps: print, try, pick" />
      <br />
      <strong>Built-In Joint Fit Test Calibration</strong><br />
      Every filament and printer holds tolerances slightly differently. Print a single ~14 mm test plate containing 3-step or 5-step clearance coupons for your active joints (wall dovetails, merged seams, rod sockets). Feel the tactile pips on the right edge (<code>•</code> tightest → <code>•••</code> loosest), and press <strong>This one fits</strong> beside the best one.
    </td>
  </tr>
</table>

## Direct 3D Editing Shortcuts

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

## Supported Printers & Physical Limits

- **Built-in printer presets:** Ender 3 Pro *(default)*, Ender 3 V3 SE, Prusa MINI+, Prusa MK4S, Prusa CORE One, Prusa XL, Bambu Lab A1 mini, Bambu Lab A1 / P1S / X1C, Bambu Lab H2D, Voron 2.4 350 — plus **Custom** for any bed `≥ 50 mm` per axis.
- **Physical-only guardrails:** organizer height scales up to your printer's Z height (and, in a drawer, `1 mm` below its inside height). Physical minimums: `0.8 mm` walls, `0.6 mm` base, `20 mm` modules, `2 mm` compartment openings.
- **Watertight edge finishes & flare:** contour-lofted outer corner radii, concentric pocket fillets, floor scoop fillets, top chamfers/fillets, 45° anti-elephant's-foot bottom chamfers, and `0–45°` outward wall flare (ideal for EDC entry trays).

## What You Download

- **Slice → Use another slicer (ZIP):** arranged `.3mf` per plate, alternate combined `.stl` per plate, top-view `.svg` bed maps rendered from the exact exported meshes, `plate-manifest.json`, `project.slotly.json` (schema v5; v1–v4 migrate automatically), and `START-HERE.txt`.
- **Design → More for this tray → Download as STL:** binary `.stl` for the selected tray.
- **Print orientation:** all modules print flat, base-down at `Z = 0` in millimeters — no supports, no rafts, no glue.
