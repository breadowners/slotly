# Contributing to Slotly

Thanks for your interest in contributing to Slotly! Whether you are adding a printer profile, tuning a slicer preset, improving geometry/nesting, or reporting a bug, contributions are welcome.

## Development Setup

```sh
git clone https://github.com/breadowners/slotly.git
cd slotly
npm install
npm run dev
```

Open `http://localhost:5173`. The Vite dev server includes the local PrusaSlicer bridge (`/api/slicer/*`).

### Testing without a physical 3D printer

You can exercise the full **Design → Slice → Print** workflow locally using the included mock Klipper/Moonraker printer:

```sh
npm run mock:printer                                   # http://127.0.0.1:7125
npm run mock:printer -- --port 7126 --speed 20 --print-seconds 60
```

Enter `http://127.0.0.1:7125` in the **Print** workspace.

## Running Checks

Before opening a pull request, make sure the TypeScript build and test suite pass:

```sh
npm run build
npm test
```

All generated 3D meshes (`trayGeometry`, `zStackTrayGeometry`, `rodGeometry`, and joint fit test coupons) must remain **strictly watertight, manifold 2-manifolds with consistent outward winding and positive volume**. Geometry changes should include manifold assertions in the corresponding `*.test.ts` file.

## Adding a Printer or Slicer Profile

- **Printer build volumes**: add a preset to `PRINTERS` in `src/printers.ts`.
- **PrusaSlicer profiles**: drop a full `.ini` config into `slicer/profiles/` (see `ender3pro-klipper-fast-draft.ini` as a reference).
- **Joint & geometry changes**: keep project file compatibility across versions 1–5 in `src/project.ts`.

## Pull Requests

1. Fork the repo and create a focused branch.
2. Keep commits clean and describe the change (include a screenshot or print photo for UI or geometry changes).
3. Verify `npm run build` and `npm test` pass.
