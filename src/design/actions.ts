/** What can be done with a whole design, from any tab: start a new one, open a file, save it as a file. */
import { newDrawerId, useAppState } from '../appState';
import { startConnection } from '../connections';
import { designs, fileName } from '../designs/store';
import { download } from '../download';
import { startSettings } from '../geometry';
import { defaultOpenJoint, defaultRodConfig } from '../levels';
import { maxTileFor, printerErrors } from '../printers';
import { printPack, printPackName } from '../printing';
import { parseProject } from '../project';
import { PUBLIC } from '../site';

export function useDesignActions() {
 const a = useAppState(), { drawerId, projectName, project, printer, notify } = a;
 return {
  /** Slotly's starting drawer, for the same printer. The drawer that was open stays in My designs, and Undo opens it again. */
  startFresh(reset = false) {
   a.setDrawerId(newDrawerId()); a.setRevisionId(undefined); a.setProjectName(PUBLIC ? designs.nextName() : 'Untitled');
   a.setSettings(printerErrors(printer).length ? startSettings : { ...startSettings, maxTile: maxTileFor(printer) });
   a.setLayouts({}); a.setConnection(startConnection);
   a.setOpenSeams([]); a.setExcluded([]); a.setGroups([]); a.setOpenJoint(defaultOpenJoint);
   a.setUpperLevels([]); a.setRodConfig(defaultRodConfig); a.setActiveLevel(0);
   const kept = PUBLIC && designs.has(drawerId) ? ` “${projectName}” is in My designs.` : '';
   notify(reset ? `Reset.${kept || ' Undo brings your drawer back.'}` : `New design.${kept}`);
  },
  /** Opens a design file as a new drawer. */
  async openFile(file: File): Promise<boolean> {
   try { a.loadProject(parseProject(JSON.parse(await file.text())), { drawerId: newDrawerId(), name: file.name.replace(/(\.slotly)?\.json$/i, '').slice(0, 40) || 'Untitled' }); notify('Design opened.'); return true; }
   catch { notify('Could not open this file. Choose a design that was saved from Slotly.', 'error'); return false; }
  },
  saveFile() { download(JSON.stringify(project, null, 2), fileName(projectName), 'application/json'); notify('File downloaded.'); },
  /** The arranged plates for a slicer of the user's own. */
  savePack() {
   download(printPack(a.plates, a.tiles, a.settings, a.connection, project, printer, a.openJoint, a.rods, a.rodConfig), printPackName(printer), 'application/zip');
   notify(`${a.plates.length} ${a.plates.length === 1 ? 'plate' : 'plates'} downloaded, as 3MF and STL.`);
  },
 };
}
