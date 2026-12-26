# Printer macros

`slotly-filament.cfg` gives a Klipper printer a proper filament change: `M600`, `LOAD_FILAMENT`, `UNLOAD_FILAMENT`,
`PURGE_FILAMENT`, and a pause that can last all night (the nozzle goes cold after the idle time, the bed and the motors stay on).
It is written for an Ender-3 Pro with an SKR Mini E3 V3 and builds on the `mainsail.cfg` that MainsailOS installs.

```sh
npx tsx tools/install-printer-macros.ts               # show what would change
npx tsx tools/install-printer-macros.ts --install     # back up, install, restart Klipper, check
npx tsx tools/install-printer-macros.ts --undo slotly-backup-…
```

The installer only runs on an idle, cold printer. It turns older `PAUSE`, `RESUME` and `CANCEL_PRINT` macros in `macros.cfg`
into comments, because they replace the ones in `mainsail.cfg`, and puts the old files back if Klipper refuses the new ones.

First use: measure the white tube from extruder to nozzle and correct `variable_tube`, then try `UNLOAD_FILAMENT` and
`LOAD_FILAMENT` with no print running.

**Runout sensor.** Klipper only notices an empty spool with a sensor. A filament switch in front of the extruder goes into
`E0-STOP` (pin `PC15`). Then remove the `#` in front of the last four lines of `slotly-filament.cfg` and set `variable_runout_sensor`.

The macros were checked by running them in Klipper itself (batch mode, with this printer's configuration): change in a print,
change after the idle time, cold load and unload, cancel, and resume with and without filament at the sensor.
