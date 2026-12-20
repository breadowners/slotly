import test from 'node:test';
import assert from 'node:assert/strict';
import { createServer, request, type IncomingMessage } from 'node:http';
import { existsSync, mkdtempSync, mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { strFromU8, unzipSync } from 'fflate';
import { deflateSync } from 'node:zlib';
import { advancedValueError, encodePng, extentProblems, injectThumbnails, plateThumbnail, gcodeFilename, isAdvancedKey, mergePreset, missingParts, modelFootprints, placementErrors, parseBedShape, parseDuration, parseGcodeStats, parseIni, plateOffset, serializeIni, translateBuildItems, validateAdvanced, validateOverrides } from './profiles';
import { createAccess, hashPassword, loginId, SESSION_COOKIE, signSession, verifyPassword } from './access';
import { createSlicerBridge, findPrusaSlicer, guard, type SliceResponse, type SlicerStatus } from './slicer-bridge';
import { defaults, makeTiles } from '../src/geometry';
import { defaultConnection } from '../src/connections';
import { defaultPrinter } from '../src/printers';
import { bedFor, planPlates, plate3MF } from '../src/printing';

const PROFILE = fileURLToPath(new URL('../slicer/profiles/ender3pro-klipper-calibrated.ini', import.meta.url));
const base = parseIni(readFileSync(PROFILE, 'utf8'));

test('the bundled calibrated profile', () => {
 assert.equal(base.name, 'Ender-3 Pro Klipper · calibrated');
 assert.equal(base.values.get('printer_settings_id'), 'Ender-3 Pro Klipper 0.4 calibrated 2026-11-01');
 assert.equal(base.values.get('gcode_flavor'), 'klipper');
 assert.match(base.values.get('start_gcode')!, /START_PRINT BED=\{first_layer_bed_temperature\[0\]\} EXTRUDER=\{first_layer_temperature\[0\]\}/);
 assert.equal(base.values.get('binary_gcode'), '0');
 assert.ok(base.values.size > 360);
 assert.deepEqual(parseBedShape(base.values.get('bed_shape')), { x0: 3, y0: 3, x1: 228, y1: 228, width: 225, length: 225 });
 const round = parseIni(serializeIni(base.values));
 assert.deepEqual([...round.values], [...base.values], 'INI round trip keeps every value, including escaped G-code');
});

test('filament presets merge only known, non-G-code keys', () => {
 const preset = parseIni('inherits = 123-3D Jupiter PLA @CREALITY\ntemperature = 215\nfirst_layer_temperature = 225\nstart_filament_gcode = "M117 hi"\ncompatible_printers_condition = x\nfilament_settings_id = ""\nnot_a_key = 1\nfilament_cost = 19.5\n').values;
 const { merged, applied } = mergePreset(base.values, preset);
 assert.deepEqual(applied.sort(), ['first_layer_temperature', 'temperature']);
 assert.equal(merged.get('temperature'), '215'); assert.equal(merged.get('start_filament_gcode'), base.values.get('start_filament_gcode'));
 assert.ok(!merged.has('not_a_key')); assert.equal(base.values.get('temperature'), '220', 'Base untouched');
});

test('override validation', () => {
 assert.deepEqual(validateOverrides({ layer_height: 0.2, fill_density: 15, support_material: false, fill_pattern: 'gyroid', seam_position: 'rear', temperature: '215', brim_width: undefined }), { values: { layer_height: '0.2', fill_density: '15%', support_material: '0', fill_pattern: 'gyroid', seam_position: 'rear', temperature: '215' }, errors: [] });
 const bad = validateOverrides({ layer_height: 2, perimeters: 2.5, fill_pattern: 'zigzag; rm', start_gcode: 'G28', temperature: NaN });
 assert.equal(bad.errors.length, 5); assert.deepEqual(bad.values, {});
 assert.deepEqual(validateOverrides([1]).errors, ['Overrides must be an object.']);
 const adv = validateAdvanced([['infill_speed', '90'], ['perimeter_speed', '45'], ['start_gcode', 'G28'], ['end_gcode', 'x'], ['post_process', '/bin/sh'], ['output_filename_format', 'x'], ['bed_shape', '0x0'], ['gcode_substitutions', 'a'], ['made_up', '1'], ['Bad Key', '1'], ['notes', 'x'], ['infill_speed', 'a\\nb'], ['fill_density', '200%']], base.values);
 assert.deepEqual(adv.values, { infill_speed: '90', perimeter_speed: '45' });
 assert.equal(adv.errors.length, 11);
 assert.deepEqual(validateAdvanced({ skirt_distance: '4' }, base.values).values, { skirt_distance: '4' });
});

test('advanced overrides are an allowlist of tuning keys with bounds', () => {
 for (const k of ['infill_speed', 'perimeter_acceleration', 'max_fan_speed', 'fill_angle', 'support_material_angle', 'retract_length', 'filament_retract_lift', 'ironing', 'extrusion_multiplier', 'external_perimeter_extrusion_width']) assert.ok(isAdvancedKey(k), k);
 // Keys that change how moves or extrusion are encoded, offsets, geometry or sequencing are refused even though they exist in the profile.
 for (const k of ['extrusion_axis', 'extruder_offset', 'use_relative_e_distances', 'use_volumetric_e', 'use_firmware_retraction', 'nozzle_diameter', 'filament_diameter', 'colorprint_heights', 'custom_parameters_print', 'default_print_profile', 'machine_limits_usage', 'machine_max_feedrate_z', 'silent_mode', 'complete_objects', 'extruder_clearance_radius', 'thumbnails', 'z_offset', 'wipe_tower_x', 'arc_fitting', 'spiral_vase', 'support_material_extruder', 'gcode_resolution', 'start_gcode', 'layer_height']) {
  assert.ok(!isAdvancedKey(k), k);
  if (base.values.has(k) && k !== 'layer_height') assert.match(validateAdvanced([[k, 'Z']], base.values).errors[0], /cannot be overridden/, k);
 }
 assert.equal(advancedValueError('retract_length', '0.8'), null); assert.equal(advancedValueError('filament_retract_length', 'nil'), null);
 assert.match(advancedValueError('retract_length', '25')!, /between 0 and 10/); assert.match(advancedValueError('retract_lift', '-3')!, /between 0 and 5/);
 assert.match(advancedValueError('extrusion_multiplier', '3')!, /between/); assert.match(advancedValueError('infill_speed', '60;M112')!, /plain value/);
 assert.equal(advancedValueError('overhang_speed_0', '15%'), null);
});

test('plate footprints, placement and missing parts', () => {
 const model = '<model><resources><object id="1" type="model" name="Module 01"><mesh><vertices><vertex x="0" y="0" z="0"/><vertex x="40" y="30" z="45"/></vertices></mesh></object><object id="2" name="A &amp; B"><mesh><vertices><vertex x="0" y="0" z="0"/><vertex x="20" y="20" z="10"/></vertices></mesh></object></resources><build><item objectid="1" transform="1 0 0 0 1 0 0 0 1 10 10 0"/><item objectid="2" transform="0 1 0 -1 0 0 0 0 1 300 50 0"/></build></model>';
 const parts = modelFootprints(model);
 assert.deepEqual(parts, [{ name: 'Module 01', minX: 10, minY: 10, maxX: 50, maxY: 40, minZ: 0, maxZ: 45 }, { name: 'A & B', minX: 280, minY: 50, maxX: 300, maxY: 70, minZ: 0, maxZ: 10 }]);
 const bed = parseBedShape('3x3,228x3,228x228,3x228');
 assert.deepEqual(placementErrors(parts, bed, 40), ["A & B lies outside the profile's 225 × 225 mm bed.", "Module 01 is taller than the profile's 40 mm build height."]);
 assert.deepEqual(placementErrors(parts.slice(0, 1), bed, 250), []);
 const g = 'M83\n;TYPE:Skirt/Brim\nG1 X285 Y60 E1\n;TYPE:External perimeter\nG1 X12 Y12 E1\nG1 X48 Y38 E1\n';
 const { hits } = parseGcodeStats(g, parts);
 assert.deepEqual(hits, [2, 0], 'skirt/brim does not count for a part');
 assert.match(missingParts(parts, hits)[0], /no toolpaths for A & B \(1 of 2 parts\)/);
 assert.deepEqual(missingParts(parts, [3, 1]), []);
 const png = encodePng(32, 32, plateThumbnail(32, parts.slice(0, 1), bed), b => deflateSync(b));
 assert.deepEqual([...png.subarray(0, 8)], [137, 80, 78, 71, 13, 10, 26, 10]);
 const withThumb = injectThumbnails('; generated by PrusaSlicer 2.9.6\nG1 X1\n', [{ width: 32, height: 32, png }]);
 assert.match(withThumb, /^; generated by PrusaSlicer 2\.9\.6\n\n;\n; thumbnail begin 32x32 \d+\n; [A-Za-z0-9+/=]+/);
 assert.equal(injectThumbnails(withThumb, [{ width: 32, height: 32, png }]), withThumb, 'never added twice');
});

test('G-code statistics and extents', () => {
 assert.equal(parseDuration('3h 55m 5s'), 14105); assert.equal(parseDuration('1d 0h 1m 0s'), 86460); assert.equal(parseDuration('42s'), 42);
 const g = `; generated by PrusaSlicer 2.9.6\nG90\nM82\nG92 E0\n;LAYER_CHANGE\n;Z:0.24\nG1 Z.24\nG1 X5 Y5 F9000\nG1 X50 Y5 E2.5\nG1 X50 Y60 E1\nG1 X200 Y200\nG92 E0\n;LAYER_CHANGE\n;Z:0.52\nG1 X60 Y70 F9000\nG1 X60 Y71 E0.5 ; extrude\nG1 X61 Y71 E0.4\nM83\nG1 X70 Y80 E0.2\nG1 X300 Y300 E-1\n; filament used [mm] = 38363.47\n; filament used [cm3] = 92.27\n; filament used [g] = 114.42\n; total filament cost = 2.23\n; estimated printing time (normal mode) = 3h 55m 5s\n`;
 const { stats, extents } = parseGcodeStats(g);
 assert.deepEqual(stats, { printTimeSeconds: 14105, printTimeText: '3h 55m 5s', filamentGrams: 114.42, filamentMm: 38363.47, filamentCm3: 92.27, filamentCost: 2.23, layers: 2, maxZ: 0.52 });
 assert.deepEqual(extents, { minX: 5, minY: 5, maxX: 70, maxY: 80, maxZ: 0.24 }, 'Travel, retraction and backwards absolute E moves are not extrusion');
 const bed = parseBedShape('3x3,228x3,228x228,3x228')!;
 assert.deepEqual(extentProblems({ minX: 7, minY: 7, maxX: 200, maxY: 200, maxZ: 45 }, bed, 250), []);
 assert.equal(extentProblems({ minX: 1.7, minY: 7, maxX: 200, maxY: 200, maxZ: 260 }, bed, 250).length, 2);
 assert.match(extentProblems(undefined, bed, 250)[0], /no extrusion moves/, 'a G-code that extrudes nothing (e.g. a re-mapped extrusion axis) fails');
});

test('plates are centered on the profile bed', () => {
 const bed = parseBedShape('3x3,228x3,228x228,3x228');
 assert.deepEqual(plateOffset(bed, { width: 220, length: 220 }), { x: 5.5, y: 5.5, fits: true });
 assert.deepEqual(plateOffset(bed, { width: 225, length: 225 }), { x: 3, y: 3, fits: true });
 assert.deepEqual(plateOffset(bed, { width: 250, length: 210 }), { x: 3, y: 3, fits: false });
 assert.deepEqual(plateOffset(undefined, { width: 220, length: 220 }), { x: 0, y: 0, fits: true });
 assert.equal(translateBuildItems('<build><item objectid="1"/><item objectid="2" transform="0 1 0 -1 0 0 0 0 1 10 20 0"/></build>', 5.5, 5.5), '<build><item objectid="1" transform="1 0 0 0 1 0 0 0 1 5.5 5.5 0"/><item objectid="2" transform="0 1 0 -1 0 0 0 0 1 15.5 25.5 0"/></build>');
 assert.equal(gcodeFilename(0, base.values), 'slotly-plate-01_0.28mm_PLA_ENDER3PRO.gcode');
 assert.equal(gcodeFilename(11, new Map([['layer_height', '0.2'], ['filament_type', 'PETG;PLA'], ['printer_model', 'MK4S']]), 'My Drawer!'), 'my-drawer-plate-12_0.2mm_PETG_MK4S.gcode');
});

test('request guard: loopback peers, local Host and same-origin only', () => {
 const req = (remote: string, headers: Record<string, string> = {}, method = 'GET') => ({ socket: { remoteAddress: remote }, headers: { host: 'localhost:5199', ...headers }, method }) as unknown as IncomingMessage;
 assert.doesNotThrow(() => guard(req('127.0.0.1')));
 assert.doesNotThrow(() => guard(req('::1', { origin: 'http://localhost:5199' })));
 assert.doesNotThrow(() => guard(req('::ffff:127.0.0.1', { host: '127.0.0.1:4173', origin: 'http://127.0.0.1:4173', 'content-type': 'application/json' }, 'POST')));
 assert.throws(() => guard(req('192.168.1.20')), /only accepts requests from this computer/);
 assert.throws(() => guard(req('127.0.0.1', { host: 'evil.example' })), /localhost/);
 assert.doesNotThrow(() => guard(req('127.0.0.1', { host: 'mac.example.ts.net:8443', origin: 'https://mac.example.ts.net:8443' })), 'tailscale serve keeps the tailnet name as Host');
 assert.throws(() => guard(req('127.0.0.1', { host: 'evil.ts.net.example' })), /localhost/);
 assert.throws(() => guard(req('100.64.0.2', { host: 'mac.example.ts.net' })), /this computer/, 'tailnet peers only via the loopback proxy');
 assert.throws(() => guard(req('127.0.0.1', { origin: 'https://evil.example' })), /Cross-origin/);
 assert.throws(() => guard(req('127.0.0.1', { origin: 'http://localhost:3000' }, 'POST')), /Cross-origin/, 'another local server is a different origin');
 assert.throws(() => guard(req('127.0.0.1', { origin: 'null' })), /Cross-origin/);
 assert.throws(() => guard(req('127.0.0.1', { 'sec-fetch-site': 'same-site' })), /Cross-site/);
 assert.throws(() => guard(req('127.0.0.1', { 'content-type': 'text/plain' }, 'POST')), /JSON/);
});

test('trusted local reverse proxy requires allowed host, loopback peer, same-origin and exact secret', t => {
 const prevHosts = process.env.SLOTLY_ALLOWED_HOSTS, prevSecret = process.env.SLOTLY_PROXY_SECRET;
 t.after(() => {
  if (prevHosts === undefined) delete process.env.SLOTLY_ALLOWED_HOSTS; else process.env.SLOTLY_ALLOWED_HOSTS = prevHosts;
  if (prevSecret === undefined) delete process.env.SLOTLY_PROXY_SECRET; else process.env.SLOTLY_PROXY_SECRET = prevSecret;
 });
 const secret = '0123456789abcdef0123456789abcdef';
 process.env.SLOTLY_ALLOWED_HOSTS = 'homesrv.fritz.box, 192.168.178.53';
 process.env.SLOTLY_PROXY_SECRET = secret;
 const access = createAccess(join(tmpdir(), 'slotly-no-owner-' + crypto.randomUUID()));
 const req = (remote: string, headers: Record<string, string>) => ({ socket: { remoteAddress: remote }, headers, method: 'GET' }) as unknown as IncomingMessage;
 assert.equal(access(req('127.0.0.1', { host: 'homesrv.fritz.box', origin: 'https://homesrv.fritz.box', 'x-forwarded-for': '192.168.178.22', 'x-slotly-proxy-secret': secret })), 'owner');
 assert.equal(access(req('::1', { host: '192.168.178.53:443', origin: 'https://192.168.178.53:443', 'x-slotly-proxy-secret': secret })), 'owner');
 assert.throws(() => access(req('127.0.0.1', { host: 'homesrv.fritz.box' })), /reverse proxy/);
 assert.throws(() => access(req('127.0.0.1', { host: 'homesrv.fritz.box', 'x-slotly-proxy-secret': 'wrong-secret-0123456789abcdef012' })), /reverse proxy/);
 assert.throws(() => access(req('192.168.178.22', { host: 'homesrv.fritz.box', 'x-slotly-proxy-secret': secret })), /this computer/);
 assert.throws(() => access(req('127.0.0.1', { host: 'other.fritz.box', 'x-slotly-proxy-secret': secret })), /localhost/);
 assert.throws(() => access(req('127.0.0.1', { host: 'homesrv.fritz.box', origin: 'https://evil.example', 'x-slotly-proxy-secret': secret })), /Cross-origin/);
 process.env.SLOTLY_PROXY_SECRET = 'too-short';
 assert.throws(() => access(req('127.0.0.1', { host: 'homesrv.fritz.box', 'x-slotly-proxy-secret': 'too-short' })), /localhost/);
});

test('cookie session auth requires valid signed cookie alongside proxy secret and verifies scrypt passwords', t => {
 const prev = {
  hosts: process.env.SLOTLY_ALLOWED_HOSTS, secret: process.env.SLOTLY_PROXY_SECRET,
  user: process.env.SLOTLY_AUTH_USER, hash: process.env.SLOTLY_AUTH_HASH, sess: process.env.SLOTLY_SESSION_SECRET,
 };
 t.after(() => {
  for (const [k, v] of [['SLOTLY_ALLOWED_HOSTS', prev.hosts], ['SLOTLY_PROXY_SECRET', prev.secret], ['SLOTLY_AUTH_USER', prev.user], ['SLOTLY_AUTH_HASH', prev.hash], ['SLOTLY_SESSION_SECRET', prev.sess]] as const) {
   if (v === undefined) delete process.env[k]; else process.env[k] = v;
  }
 });
 const hash = hashPassword('correct horse battery staple');
 assert.equal(verifyPassword('correct horse battery staple', hash), true);
 assert.equal(verifyPassword('wrong password', hash), false);
 const proxySecret = 'a'.repeat(32), sessSecret = 'b'.repeat(32);
 process.env.SLOTLY_ALLOWED_HOSTS = 'slotly.local';
 process.env.SLOTLY_PROXY_SECRET = proxySecret;
 process.env.SLOTLY_AUTH_USER = 'slotly';
 process.env.SLOTLY_AUTH_HASH = hash;
 process.env.SLOTLY_SESSION_SECRET = sessSecret;
 const access = createAccess(join(tmpdir(), 'slotly-cookie-' + crypto.randomUUID()));
 const req = (headers: Record<string, string>) => ({ socket: { remoteAddress: '127.0.0.1' }, headers, method: 'GET' }) as unknown as IncomingMessage;
 assert.throws(() => access(req({ host: 'slotly.local', 'x-slotly-proxy-secret': proxySecret })), /Sign in to use Slotly/);
 const good = signSession('slotly', sessSecret);
 assert.equal(access(req({ host: 'slotly.local', 'x-slotly-proxy-secret': proxySecret, cookie: `${SESSION_COOKIE}=${good}` })), 'owner');
 assert.throws(() => access(req({ host: 'slotly.local', 'x-slotly-proxy-secret': proxySecret, cookie: `${SESSION_COOKIE}=${good}x` })), /Sign in to use Slotly/);
 const expired = signSession('slotly', sessSecret, -10);
 assert.throws(() => access(req({ host: 'slotly.local', 'x-slotly-proxy-secret': proxySecret, cookie: `${SESSION_COOKIE}=${expired}` })), /Sign in to use Slotly/);
 assert.equal(access(req({ host: 'localhost:5199' })), 'owner', 'Direct localhost keeps owner access');
});

test('bridge config: profile + filament preset + overrides', async () => {
 const dir = mkdtempSync(join(tmpdir(), 'slotly-presets-'));
 mkdirSync(join(dir, 'filament'));
 writeFileSync(join(dir, 'filament', 'Hot PLA.ini'), 'inherits = Generic PLA\ntemperature = 230\nbed_temperature = 65\nend_filament_gcode = "M84"\n');
 const bridge = createSlicerBridge({ userPresetDir: dir, binary: '/nonexistent/prusa-slicer', workDir: join(dir, 'work') });
 try {
  const status = await bridge.status();
  assert.equal(status.available, false); assert.match(status.error || '', /did not start/);
  assert.deepEqual(status.filaments.map(f => [f.id, f.type, f.defaults.temperature]), [['Hot PLA', undefined, '230']]);
  assert.equal(status.profiles[0].id, 'ender3pro-klipper-fast-draft'); assert.equal(status.profiles[0].defaults.layer_height, '0.28');
  assert.equal(status.profiles[0].defaults.skirts, '1'); assert.equal(status.profiles[0].defaults.support_material, '0');
  assert.ok(status.profiles.some(p => p.id === 'ender3pro-klipper-calibrated'), 'Calibrated baseline profile remains available');
  const allowed = status.profiles[0].settings;
  assert.equal(allowed.infill_speed, '120'); assert.equal(allowed.retract_length, '6'); assert.equal(allowed.retract_lift, '0'); assert.equal(allowed.avoid_crossing_perimeters, '1'); assert.ok(Object.keys(allowed).length > 100, String(Object.keys(allowed).length)); assert.ok(!('extrusion_axis' in allowed) && !('extruder_offset' in allowed));
  for (const k of ['start_gcode', 'end_gcode', 'post_process', 'layer_height', 'bed_shape', 'output_filename_format', 'printhost_apikey']) assert.ok(!(k in allowed), `${k} is not offered as an advanced setting`);
  const { values, notes } = await bridge.buildConfig({ filamentId: 'Hot PLA', overrides: { temperature: 225, fill_density: 20 }, advanced: [['infill_speed', '70']] });
  assert.equal(values.get('temperature'), '225', 'Overrides win over the filament preset');
  assert.equal(values.get('bed_temperature'), '65'); assert.equal(values.get('fill_density'), '20%'); assert.equal(values.get('infill_speed'), '70');
  assert.equal(values.get('end_filament_gcode'), base.values.get('end_filament_gcode'));
  assert.equal(values.get('filament_settings_id'), '"Hot PLA"'); assert.match(notes[0], /applied 2 settings/);
  await assert.rejects(bridge.buildConfig({ filamentId: '../../etc/passwd' }), /Unknown filament/);
  await assert.rejects(bridge.buildConfig({ profileId: 'nope' }), /Unknown slicer profile/);
  await assert.rejects(bridge.buildConfig({ advanced: [['start_gcode', 'G28']] }), /cannot be overridden/);
 } finally { bridge.cleanup(); rmSync(dir, { recursive: true, force: true }); }
});

test('real PrusaSlicer slice over HTTP (skipped without PrusaSlicer)', async t => {
 const binary = await findPrusaSlicer();
 if (!binary) return t.skip('PrusaSlicer not installed');
 const bridge = createSlicerBridge({ userPresetDir: null, workDir: mkdtempSync(join(tmpdir(), 'slotly-work-')) });
 const server = createServer((req, res) => void bridge.handle(req, res, () => { res.statusCode = 404; res.end(); }));
 await new Promise<void>(ok => server.listen(0, '127.0.0.1', ok));
 const url = `http://127.0.0.1:${(server.address() as { port: number }).port}`;
 t.after(() => { server.close(); bridge.cleanup(); });
 const status = await (await fetch(`${url}/api/slicer/status`)).json() as SlicerStatus;
 assert.equal(status.available, true, status.error ?? ''); assert.match(status.version || '', /^\d+\.\d+/);
 const plates = planPlates(makeTiles(defaults), defaults, defaultConnection), plate = plates[0], printer = defaultPrinter;
 const body = { plate: Buffer.from(plate3MF(plate, defaults, defaultConnection, printer)).toString('base64'), plateIndex: 0, overrides: { layer_height: 0.28 }, bed: bedFor(printer) };
 const res = await fetch(`${url}/api/slicer/slice`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
 const result = await res.json() as SliceResponse;
 assert.equal(res.status, 200, JSON.stringify(result).slice(0, 400));
 assert.equal(result.filename, 'slotly-plate-01_0.28mm_PLA_ENDER3PRO.gcode');
 assert.ok(result.stats.printTimeSeconds > 600 && result.stats.filamentGrams > 10 && result.stats.layers > 100, JSON.stringify(result.stats));
 assert.ok(Math.abs(result.stats.maxZ - defaults.height) < 0.3, `maxZ ${result.stats.maxZ} ≈ organizer height`);
 assert.deepEqual(result.offset, { x: 5.5, y: 5.5 }); assert.deepEqual(result.warnings, []);
 // Extrusion matches the Slotly layout moved by the offset (external perimeter sits half a line width inside the part).
 const part = plate.parts[0], e = result.extents!;
 assert.ok(Math.abs(e.minX - (part.x + 5.5)) < 4 && Math.abs(e.minY - (part.y + 5.5)) < 4, `skirt near the part: ${JSON.stringify(e)}`);
 assert.ok(e.minX >= 3 && e.minY >= 3 && e.maxX <= 228 && e.maxY <= 228, 'inside the profile bed');
 const gcode = await fetch(`${url}/api/slicer/gcode/${result.jobId}`);
 assert.equal(gcode.headers.get('content-disposition'), 'attachment; filename="slotly-plate-01_0.28mm_PLA_ENDER3PRO.gcode"');
 const text = await gcode.text();
 assert.match(text, /^; generated by PrusaSlicer/); assert.match(text, /START_PRINT BED=60 EXTRUDER=220/);
 const thumb = text.match(/^; thumbnail begin 300x300 (\d+)\n([\s\S]*?)\n; thumbnail end$/m);
 assert.ok(thumb, 'a plate preview is embedded for Moonraker/Mainsail');
 assert.equal(thumb![2].split('\n').map(l => l.slice(2)).join('').length, Number(thumb![1]), 'the length Moonraker checks matches');
 const external = parseGcodeStats(text.split('\n').reduce((acc, line) => { if (line.startsWith(';TYPE:')) acc.type = line.slice(6); else if (acc.type === 'External perimeter' || !line.startsWith('G1') || !/ E\.?\d/.test(line)) acc.out.push(line); return acc; }, { type: '', out: [] as string[] }).out.join('\n')).extents!;
 assert.ok(Math.abs(external.minX - (part.x + 5.5)) < 0.5 && Math.abs(external.maxX - (part.x + part.placedWidth + 5.5)) < 0.5, `perimeter X ${external.minX}..${external.maxX}`);
 assert.ok(Math.abs(external.minY - (part.y + 5.5)) < 0.5 && Math.abs(external.maxY - (part.y + part.placedLength + 5.5)) < 0.5, `perimeter Y ${external.minY}..${external.maxY}`);
 assert.equal((await fetch(`${url}/api/slicer/gcode/00000000-0000-0000-0000-000000000000`)).status, 404);
 const bad = await fetch(`${url}/api/slicer/slice`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ ...body, advanced: [['post_process', '/bin/sh']] }) });
 assert.equal(bad.status, 400);
 const embedded = unzipSync(Buffer.from(body.plate, 'base64')); assert.ok(strFromU8(embedded['3D/3dmodel.model']).includes('<item objectid="1"/>'), 'Client 3MF stays untranslated; the bridge applies the offset');
});

/** A stand-in PrusaSlicer: answers --help, logs each run, takes `delay` seconds, writes a tiny G-code to --output. */
function fakeSlicer(dir: string, delay = 0) {
 const log = join(dir, 'runs.log'), bin = join(dir, 'fake prusa-slicer');
 writeFileSync(bin, `#!/bin/sh\nif [ "$1" = "--help" ]; then echo "PrusaSlicer-2.9.6+fake"; exit 0; fi\nout=""; prev=""; for a in "$@"; do [ "$prev" = "--output" ] && out="$a"; prev="$a"; done\necho "start $*" >> "${log}"\nsleep ${delay}\n[ -n "$out" ] && { printf '; generated by PrusaSlicer\\n;LAYER_CHANGE\\n;Z:0.2\\nM83\\nG1 X6 Y6\\n'; awk 'BEGIN { for (x = 6; x <= 222; x += 4) for (y = 6; y <= 222; y += 4) printf "G1 X%d Y%d E0.1\\n", x, y }'; printf '; estimated printing time (normal mode) = 1m 2s\\n'; } > "$out"\necho "done" >> "${log}"\n`, { mode: 0o755 });
 return { bin, runs: () => { try { return readFileSync(log, 'utf8').trim().split('\n'); } catch { return []; } } };
}
const plateBody = () => { const plates = planPlates(makeTiles(defaults), defaults, defaultConnection); return { plate: Buffer.from(plate3MF(plates[0], defaults, defaultConnection, defaultPrinter)).toString('base64'), plateIndex: 0, bed: bedFor(defaultPrinter) }; };
async function serve(bridge: ReturnType<typeof createSlicerBridge>) {
 const server = createServer((req, res) => void bridge.handle(req, res, () => { res.statusCode = 404; res.end(); }));
 await new Promise<void>(ok => server.listen(0, '127.0.0.1', ok));
 return { url: `http://127.0.0.1:${(server.address() as { port: number }).port}`, close: () => new Promise<void>(ok => { server.closeAllConnections(); server.close(() => ok()); }) };
}
const post = (url: string, body: unknown, signal?: AbortSignal) => fetch(`${url}/api/slicer/slice`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body), signal });
const until = async (check: () => boolean | Promise<boolean>, ms = 5000) => { const end = Date.now() + ms; while (!await check()) { if (Date.now() > end) throw new Error('timed out'); await new Promise(r => setTimeout(r, 25)); } };

test('results survive a bridge restart; incomplete or foreign folders are dropped', async () => {
 const dir = mkdtempSync(join(tmpdir(), 'slotly-persist-')), fake = fakeSlicer(dir);
 const work = join(dir, 'work');
 try {
  const first = createSlicerBridge({ userPresetDir: null, binary: fake.bin, workDir: work });
  const r = await first.slice(plateBody());
  assert.equal(r.filename, 'slotly-plate-01_0.28mm_PLA_ENDER3PRO.gcode'); assert.equal(r.stats.printTimeSeconds, 62);
  mkdirSync(join(work, '00000000-0000-0000-0000-000000000000')); // unfinished: no job.json
  mkdirSync(join(work, 'not-a-job'));
  const second = createSlicerBridge({ userPresetDir: null, binary: fake.bin, workDir: work, keepJobs: 5 });
  assert.deepEqual([...second.jobs.keys()], [r.jobId]);
  assert.equal((await second.status()).jobs, 1);
  const { url, close } = await serve(second);
  try {
   const head = await fetch(`${url}/api/slicer/gcode/${r.jobId}`, { method: 'HEAD' });
   assert.equal(head.status, 200); assert.equal(head.headers.get('x-slotly-filename'), r.filename);
   assert.match(await (await fetch(`${url}/api/slicer/gcode/${r.jobId}?inline=1`)).text(), /^; generated by PrusaSlicer/);
   assert.equal((await fetch(`${url}/api/slicer/gcode/11111111-1111-1111-1111-111111111111`, { method: 'HEAD' })).status, 404);
  } finally { await close(); }
  assert.ok(!existsSync(join(work, '00000000-0000-0000-0000-000000000000')));
  assert.ok(existsSync(join(work, 'not-a-job')), 'only job-shaped folders are touched');
  const files = readdirSync(join(work, r.jobId)).sort();
  assert.deepEqual(files, ['job.json', 'plate.gcode'], 'the input 3MF and merged profile are not kept');
  // Keep limit: the oldest results go first.
  const third = createSlicerBridge({ userPresetDir: null, binary: fake.bin, workDir: work, keepJobs: 2 });
  const r2 = await third.slice(plateBody()), r3 = await third.slice(plateBody());
  assert.deepEqual([...third.jobs.keys()], [r2.jobId, r3.jobId]); assert.ok(!existsSync(join(work, r.jobId)));
 } finally { rmSync(dir, { recursive: true, force: true }); }
});

test('cancelled requests: a queued slice never starts, a running one is stopped', async () => {
 const dir = mkdtempSync(join(tmpdir(), 'slotly-abort-')), fake = fakeSlicer(dir, 2);
 const bridge = createSlicerBridge({ userPresetDir: null, binary: fake.bin, workDir: join(dir, 'work') });
 const { url, close } = await serve(bridge);
 try {
  const body = plateBody();
  const first = post(url, body);
  await until(() => fake.runs().length === 1);
  const queued = new AbortController(), second = post(url, body, queued.signal).catch(e => e as Error);
  await until(async () => (await bridge.status()).queued === 1); // the second waits behind the first
  queued.abort();
  assert.equal(((await second) as Error).name, 'AbortError');
  const done = await first; assert.equal(done.status, 200);
  await new Promise(r => setTimeout(r, 200));
  assert.deepEqual(fake.runs().filter(l => l.startsWith('start')).length, 1, 'the cancelled queued slice never ran');
  const running = new AbortController(), third = post(url, body, running.signal).catch(e => e as Error);
  await until(() => fake.runs().filter(l => l.startsWith('start')).length === 2);
  const t0 = Date.now(); running.abort(); await third;
  await until(async () => !(await bridge.status()).busy, 3000);
  const status = await bridge.status();
  assert.equal(status.busy, false); assert.ok(Date.now() - t0 < 1500, 'PrusaSlicer was stopped, not waited for');
  assert.equal(bridge.jobs.size, 1, 'no result from the cancelled run');
  // Requests keep working after a cancellation.
  assert.equal((await post(url, body)).status, 200);
 } finally { await close(); bridge.cleanup(); rmSync(dir, { recursive: true, force: true }); }
});

test('request shape checks and the open-in-desktop endpoint', async () => {
 const dir = mkdtempSync(join(tmpdir(), 'slotly-open-')), fake = fakeSlicer(dir);
 const bridge = createSlicerBridge({ userPresetDir: null, binary: fake.bin, workDir: join(dir, 'work'), maxQueue: 1 });
 const { url, close } = await serve(bridge);
 try {
  const body = plateBody();
  for (const bad of [{ ...body, plateIndex: -1 }, { ...body, plateIndex: 1.5 }, { ...body, name: 'x'.repeat(81) }, { ...body, bed: { width: -1, length: 220 } }, { ...body, bed: 'big' }, { ...body, profileId: 7 }, { ...body, plate: '' }]) {
   const res = await post(url, bad); assert.equal(res.status, 400, JSON.stringify(Object.keys(bad)));
  }
  const res = await fetch(`${url}/api/slicer/open`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
  const opened = await res.json() as { ok: boolean; file: string };
  assert.equal(res.status, 200); assert.ok(opened.ok);
  await until(() => fake.runs().some(l => l.includes(opened.file)));
  const model = strFromU8(unzipSync(readFileSync(opened.file))['3D/3dmodel.model']);
  assert.match(model, /<item objectid="1" transform="1 0 0 0 1 0 0 0 1 5.5 5.5 0"\/>/, 'opened plates are centered on the profile bed too');
  const again = await fetch(`${url}/api/slicer/open`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
  assert.equal(again.status, 429, 'desktop launches are rate-limited');
  const preflight = await fetch(`${url}/api/slicer/slice`, { method: 'OPTIONS', headers: { Origin: 'http://localhost:3000', 'Access-Control-Request-Method': 'POST' } });
  assert.equal(preflight.status, 403); assert.equal(preflight.headers.get('access-control-allow-origin'), null);
  // A Design printer bigger than the profile bed is refused before PrusaSlicer runs (it would silently drop off-bed parts).
  const runs = fake.runs().length;
  const big = await post(url, { ...body, bed: { width: 360, length: 360, height: 360 } });
  assert.equal(big.status, 422); assert.match((await big.json() as { error: string }).error, /larger than this profile/);
  assert.equal(fake.runs().length, runs, 'PrusaSlicer did not run');
 } finally { await close(); bridge.cleanup(); rmSync(dir, { recursive: true, force: true }); }
});

test('private library persists revisions, slice inputs and exact G-code across cache eviction', async () => {
 const dir = mkdtempSync(join(tmpdir(), 'slotly-library-')), fake = fakeSlicer(dir);
 const options = { workDir: join(dir, 'cache'), libraryDir: join(dir, 'archive'), binary: fake.bin, keepJobs: 1 };
 const bridge = createSlicerBridge(options);
 const { url, close } = await serve(bridge);
 const base = url + '/api/slicer/library';
 const project = { version: 5, settings: defaults, layouts: {}, connection: defaultConnection, printer: defaultPrinter };
 const snapshot = { drawerId: crypto.randomUUID(), name: 'Desk', project };
 const save = (data: unknown) => fetch(base + '/design', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(data) });
 try {
  assert.equal((await fetch(base, { headers: { Origin: 'https://other.example' } })).status, 403);
  assert.equal((await save({ ...snapshot, project: { version: 999 } })).status, 400);
  const a = await (await save({ ...snapshot, note: 'Original' })).json();
  const first = await bridge.slice({ ...plateBody(), snapshot, version: 1 });
  const original = await (await fetch(url + '/api/slicer/gcode/' + first.jobId)).arrayBuffer();
  const second = await bridge.slice({ ...plateBody(), snapshot, version: 1 });
  assert.equal(second.version, 2);
  assert.equal(bridge.jobs.has(first.jobId), false);
  assert.deepEqual(await (await fetch(base + '/' + first.jobId + '/gcode')).arrayBuffer(), original);
  const model = await (await fetch(base + '/' + first.jobId + '/3mf')).arrayBuffer();
  assert.ok(unzipSync(new Uint8Array(model))['3D/3dmodel.model']);
  await save({ ...snapshot, project: { ...project, color: '#000000' } });
  const library = await (await fetch(base)).json();
  assert.equal(library.designs.length, 2);
  assert.equal(library.designs[0].revision, 2);
  assert.equal(library.designs[1].note, 'Original');
  assert.equal(library.slices[0].designId, a.id);
  assert.equal(library.slices[1].designId, a.id);
  bridge.cleanup();
  const restored = createSlicerBridge(options);
  const server = await serve(restored);
  try {
   assert.equal(restored.jobs.size, 0);
   assert.deepEqual(await (await fetch(server.url + '/api/slicer/library')).json(), library);
  } finally { await server.close(); restored.cleanup(); }
 } finally { await close(); rmSync(dir, { recursive: true, force: true }); }
});

test('private libraries isolate revisions, print history, plate files and cache across logins and restarts', async t => {
 const configured = process.env.SLOTLY_OWNER_LOGIN;
 delete process.env.SLOTLY_OWNER_LOGIN;
 t.after(() => { if (configured !== undefined) process.env.SLOTLY_OWNER_LOGIN = configured; });
 const dir = mkdtempSync(join(tmpdir(), 'slotly-accounts-'));
 const options = { libraryDir: dir, workDir: join(dir, 'cache'), binary: fakeSlicer(dir).bin };
 const owner = 'owner@example.test', guest = 'guest@example.test', other = 'other@example.test';
 const host = 'slotly.example.ts.net';
 const empty = { designs: [], slices: [], prints: [] };
 let bridge = createSlicerBridge(options), server = await serve(bridge);
 function call(login: string | null, route: string, data?: unknown, method = data ? 'POST' : 'GET') {
  const headers: Record<string, string> = { host, origin: 'https://' + host, 'content-type': 'application/json' };
  if (login) headers['tailscale-user-login'] = login;
  return new Promise<Response>((resolve, reject) => {
   const req = request(server.url + '/api/slicer/' + route, { headers, method }, res => {
    const chunks: Buffer[] = [];
    res.on('data', chunk => chunks.push(chunk));
    res.on('end', () => resolve(new Response(Buffer.concat(chunks), { status: res.statusCode })));
   });
   req.on('error', reject);
   req.end(JSON.stringify(data));
  });
 }
 async function restart() {
  await server.close(); bridge.close();
  bridge = createSlicerBridge(options); server = await serve(bridge);
 }
 try {
  const snapshot = { drawerId: crypto.randomUUID(), name: 'Desk', project: { version: 5 as const, settings: defaults, layouts: {}, connection: defaultConnection, printer: defaultPrinter } };
  const slice = { ...plateBody(), snapshot, version: 1 };
  const original = await bridge.slice(slice);
  assert.deepEqual(await (await call(owner, 'library')).json(), empty, 'no first visitor ownership');
  assert.equal((await call(null, 'library')).status, 403);
  assert.equal((await fetch(server.url + '/api/slicer/library', { headers: { 'x-forwarded-for': '10.0.0.1' } })).status, 403);
  writeFileSync(join(dir, 'owner.sha256'), loginId(owner));
  await restart();
  assert.equal((await call(owner, 'library/history', [{ printer: 'p', job: '1', path: 'private.gcode', status: 'completed', started: 1, seconds: 2 }])).status, 200);
  const local = await (await fetch(server.url + '/api/slicer/library')).json();
  assert.equal(local.prints.length, 1);
  assert.deepEqual(await (await call(owner.toUpperCase(), 'library')).json(), local);
  assert.deepEqual(await (await call(guest, 'library?account=owner')).json(), empty);
  assert.equal((await call(guest, 'open', slice)).status, 403);
  for (const route of ['gcode/' + original.jobId, 'library/' + original.jobId + '/3mf', 'library/' + original.jobId + '/gcode']) {
   assert.equal((await call(guest, route)).status, 404);
   assert.equal((await call(owner, route)).status, 200);
  }
  assert.equal((await call(guest, 'gcode/' + original.jobId, undefined, 'HEAD')).status, 404);
  const saved = await (await call(guest, 'slice', { ...slice, account: 'owner' })).json();
  assert.equal(saved.version, 1);
  assert.notEqual(saved.jobId, original.jobId);
  await restart();
  const catalog = await (await call(guest, 'library')).json();
  assert.equal(catalog.designs.length, 1);
  assert.equal(catalog.designs[0].revision, 1);
  assert.deepEqual(catalog.slices.map((s: { id: string }) => s.id), [saved.jobId]);
  assert.equal((await call(guest, 'gcode/' + saved.jobId)).status, 200);
  assert.equal((await call(owner, 'library/' + saved.jobId + '/gcode')).status, 404);
  assert.deepEqual(await (await call(owner, 'library')).json(), local);
  assert.deepEqual(await (await call(other, 'library')).json(), empty);
 } finally {
  await server.close(); bridge.close(); rmSync(dir, { recursive: true, force: true });
 }
});
