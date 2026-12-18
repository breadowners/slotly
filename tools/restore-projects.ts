/** Rebuild exported Slotly projects in an isolated slicer. Attach a rebuilt plate only if the
 * archived file has exactly the same ordered movement commands (including extrusion and feed). */
import { mkdtempSync, readFileSync, statSync } from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { join, basename } from 'node:path';
import { createHash } from 'node:crypto';
import { createSlicerBridge } from '../server/slicer-bridge';
import { openLibrary } from '../server/library';
import { parseProject } from '../src/project';
import { buildLevels } from '../src/geometry';
import { plate3MF, planPlates, bedFor } from '../src/printing';

const [name, ...paths] = process.argv.slice(2);
if (!name || !paths.length) throw new Error('Usage: npm run restore:projects -- "Project name" file.slotly.json [...]');
function moves(bytes: Uint8Array) {
 const commands = Buffer.from(bytes).toString().split(/\r?\n/).filter(l => /^G(?:[0123]|90|91|92) |^M8[23]\b/.test(l));
 if (!commands.length) throw new Error('Missing toolpaths.');
 return createHash('sha256').update(commands.join('\n')).digest('hex');
}
const library = openLibrary(process.env.SLOTLY_LIBRARY_DIR || join(homedir(), '.slotly', 'library'));
const bridge = createSlicerBridge({ workDir: mkdtempSync(join(tmpdir(), 'slotly-recovery-')) });
try {
 const old = library.catalog().slices.filter(s => s.source === 'cache' && !s.designId && /^slotly-plate-/.test(s.filename));
 const hashes = new Map(old.map(s => [s.id, moves(library.file(s.id).bytes)]));
 for (const path of paths.sort((a, b) => statSync(a).mtimeMs - statSync(b).mtimeMs)) {
  const project = parseProject(JSON.parse(readFileSync(path, 'utf8')));
  const { settings, layouts, connection, printer, openSeams, openJoint, upperLevels, rodConfig, excluded } = project;
  const built = buildLevels(settings, layouts, connection, printer, openSeams, openJoint, upperLevels, rodConfig, excluded);
  const plates = planPlates(built.allTiles, settings, connection, printer, openJoint, built.rods, rodConfig?.printRods);
  const matches = new Map<string, Uint8Array>();
  for (const plate of plates) {
   const model = plate3MF(plate, settings, connection, printer, openJoint);
   const r = await bridge.slice({ plate: Buffer.from(model).toString('base64'), plateIndex: plate.index, bed: bedFor(printer) });
   const hash = moves(readFileSync(bridge.jobs.get(r.jobId)!.gcode));
   for (const s of old) if (Number(s.filename.match(/plate-(\d+)/)?.[1]) === plate.index + 1 && hashes.get(s.id) === hash) matches.set(s.id, model);
  }
  library.restoreDesign({ name, project, note: 'Recovered from ' + basename(path) }, Math.round(statSync(path).mtimeMs), matches);
  console.log(basename(path), plates.length, 'plates,', matches.size, 'matching slices');
 }
} finally { bridge.cleanup(); library.close(); }
