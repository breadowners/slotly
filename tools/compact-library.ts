/** Gzip-compress existing uncompressed G-code blobs and VACUUM the library. Run with npm run compact:library. */
import { statSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { openLibrary } from '../server/library';

const dir = process.env.SLOTLY_LIBRARY_DIR || join(homedir(), '.slotly', 'library');
const file = join(dir, 'library.sqlite');
const before = statSync(file).size;
const library = openLibrary(dir);
try {
 const result = library.compact();
 console.log({ ...result, fileBeforeMB: +(before / 1048576).toFixed(1), fileAfterMB: +(statSync(file).size / 1048576).toFixed(1) });
} finally { library.close(); }
