/**
 * Joint Fit Test modal: configure, preview, slice, export, and calibrate tolerances for
 * wall joints, merged-seam floor dovetails + wall laps, and multi-level stacking rod sockets.
 */
import { useEffect, useMemo, useState } from 'react';
import { useAppState } from './appState';
import { useShell } from './shell';
import { configHash, effectiveStatus, useJobs } from './jobs';
import { PLATE_DARK, PLATE_LIGHT, plate3MF, plateSTL, plateSVG } from './printing';
import { tileVolume } from './geometry';
import { pipDots, type JointFamily, type SweepMode } from './jointTest';
import { PUBLIC } from './site';
import { engineStore, gcodeUrl, openInPrusaSlicer, slicerStatus } from './slicing/api';
import { sliceRunner, useSliceRunner } from './slicing/runner';
import { formatDuration, formatGrams } from './slicing/settings';
import { NumField, fmt } from './ui';
import { download } from './download';

const MODES: { id: SweepMode; label: string }[] = [
  { id: 'single', label: 'Only 1' },
  { id: 'sweep3', label: '3 sockets' },
  { id: 'sweep5', label: '5 sockets' },
];

const STEPS = [0.05, 0.1];

export default function JointTestModal() {
  const {
    jointTestOpen, setJointTestOpen, jointTestConfig, setJointTestConfig, jointTest, applyTestTolerance, setSliceTarget,
    settings, connection, openJoint, rodConfig, printer, tiles, design, theme, notify, invalid,
  } = useAppState();
  const { tab, setTab } = useShell();
  const jobs = useJobs();
  const run = useSliceRunner();
  const [bridgeReady, setBridgeReady] = useState(() => engineStore.getState().state === 'ready');
  const [opening, setOpening] = useState(false);

  useEffect(() => {
    if (!jointTestOpen) return;
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') setJointTestOpen(false); };
    window.addEventListener('keydown', onKey);
    if (engineStore.getState().state === 'unknown') {
      void slicerStatus().then(s => setBridgeReady(s.available), () => setBridgeReady(false));
    } else {
      setBridgeReady(engineStore.getState().state === 'ready');
    }
    return () => window.removeEventListener('keydown', onKey);
  }, [jointTestOpen, setJointTestOpen]);

  const fullVolumeCm3 = useMemo(() => {
    if (!jointTestOpen || invalid || !tiles.length) return 0;
    return tiles.reduce((n, t) => n + tileVolume(t, settings, connection, openJoint), 0) / 1000;
  }, [jointTestOpen, invalid, tiles, settings, connection, openJoint]);

  const svgPreview = useMemo(() => {
    if (!jointTestOpen || !jointTest.plate) return null;
    const palette = theme === 'graphite' ? PLATE_DARK : PLATE_LIGHT;
    const raw = plateSVG(jointTest.plate, settings, connection, false, printer, palette, false, openJoint);
    // The pieces are small on a big bed: show the corner they lie in.
    const parts = jointTest.plate.parts, bed = printer.length, m = 5;
    const x0 = Math.min(...parts.map(p => p.x)) - m, x1 = Math.max(...parts.map(p => p.x + p.placedWidth)) + m, y0 = Math.min(...parts.map(p => bed - p.y - p.placedLength)) - m, y1 = Math.max(...parts.map(p => bed - p.y)) + m;
    return `data:image/svg+xml;charset=utf-8,${encodeURIComponent(raw.replace(/viewBox="[^"]*"/, `viewBox="${x0} ${y0} ${x1 - x0} ${y1 - y0}"`).replace(/>\d:(\.\d+)</g, '>0$1<'))}`;
  }, [jointTestOpen, jointTest.plate, settings, connection, printer, theme, openJoint]);

  if (!jointTestOpen) return null;

  const cfgHash = configHash(jobs.config);
  const testJob = jobs.testJob;
  const testStatus = jointTest.plate ? effectiveStatus(testJob, jointTest.hash, cfgHash) : 'idle';
  const isBusy = testStatus === 'slicing' || testStatus === 'queued' || run.currentIsTest;
  const canBuild = !!jointTest.plate && jointTest.errors.length === 0;
  const savedPct = fullVolumeCm3 > 0 && jointTest.volumeCm3 > 0
    ? Math.max(0, Math.min(99, Math.round((1 - jointTest.volumeCm3 / fullVolumeCm3) * 100)))
    : null;

  const toggleFamily = (family: JointFamily, checked: boolean) => {
    setJointTestConfig(c => ({ ...c, include: { ...c.include, [family]: checked } }));
  };

  const handleDownload3MF = () => {
    if (!jointTest.plate) return;
    download(plate3MF(jointTest.plate, settings, connection, printer, openJoint), 'slotly-joint-fit-test.3mf', 'model/3mf');
    notify('Fit test downloaded as 3MF.');
  };

  const handleDownloadSTL = () => {
    if (!jointTest.plate) return;
    download(plateSTL(jointTest.plate, settings, connection, openJoint), 'slotly-joint-fit-test.stl', 'model/stl');
    notify('Fit test downloaded as STL.');
  };

  const handleOpenPrusa = async () => {
    if (!jointTest.plate) return;
    setOpening(true);
    try {
      await openInPrusaSlicer(jointTest.plate, design, jobs.config.profileId);
      notify('Fit test opened in PrusaSlicer.');
    } catch (e) {
      notify((e as Error).message, 'error');
    } finally {
      setOpening(false);
    }
  };

  const handleSlice = () => {
    if (!jointTest.plate || !canBuild) return;
    sliceRunner.startTest({ plate: jointTest.plate, designHash: jointTest.hash }, design, jobs.config);
  };

  const handleViewGcode = () => {
    setJointTestOpen(false);
    setSliceTarget('test');
    setTab('slicing');
  };

  const handleSendToPrint = () => {
    setJointTestOpen(false);
    setTab('manufacturing');
    notify('Fit test ready at the top of Plates.');
  };

  const minHeight = Math.min(settings.height, Math.max(6, Math.ceil(settings.base + 4)));
  const familyRows: { id: JointFamily; label: string; meta: string; active: boolean }[] = [
    {
      id: 'wall',
      label: connection.type === 'tongue' ? 'Tongue between trays' : 'Dovetail between trays',
      meta: `${connection.width}×${connection.depth} mm · ±${connection.tolerance.toFixed(2)}`,
      active: jointTest.active.wall,
    },
    {
      id: 'open',
      label: 'Joint inside a joined tray',
      meta: `${openJoint.floorWidth}×${openJoint.floorDepth} mm${openJoint.wallLock ? ' + wall lap' : ''} · ±${openJoint.tolerance.toFixed(2)}`,
      active: jointTest.active.open,
    },
    {
      id: 'rod',
      label: 'Rod between layers',
      meta: `Ø${rodConfig.diameter} mm · ±${rodConfig.tolerance.toFixed(2)}`,
      active: jointTest.active.rod,
    },
  ];
  const anyActiveInDesign = jointTest.active.wall || jointTest.active.open || jointTest.active.rod;

  return (
    <div className="modal-backdrop" onClick={() => setJointTestOpen(false)}>
      <section className="modal jt-modal" role="dialog" aria-modal="true" aria-labelledby="jt-title" onClick={e => e.stopPropagation()}>
        <header className="modal-head">
          <h2 id="jt-title">Fit test</h2>
          <button className="icon-btn" aria-label="Close fit test" onClick={() => setJointTestOpen(false)}>×</button>
        </header>

        <div className="modal-body jt-body">
          {/* ── Left: what to do; the settings are folded away ── */}
          <div className="jt-col">
            <p className="jt-intro">A small print that shows how loose the joints must be on your printer. Print it once, before the trays.</p>
            <ol className="steps jt-steps">
              <li>
                <span className="step-no" aria-hidden="true">1</span>
                <div>
                  <strong>Print these pieces</strong>
                  <p>{testStatus === 'done' && testJob?.stats
                    ? `${formatDuration(testJob.stats.printTimeSeconds)}, ${formatGrams(testJob.stats.filamentGrams)} of filament.`
                    : testStatus === 'slicing' ? 'Slicing…' : testStatus === 'queued' ? 'Waiting to be sliced…'
                    : `They need about ${jointTest.volumeCm3.toFixed(0)} cm³ of filament${savedPct ? `, ${savedPct}% less than the trays` : ''}.`}</p>
                </div>
              </li>
              <li>
                <span className="step-no" aria-hidden="true">2</span>
                <div>
                  <strong>Push the key into every socket</strong>
                  <p>{jointTestConfig.mode === 'single' ? 'It should click in and hold.' : <>Small dots on the right side tell the sockets apart: <span className="mono jt-pips">●</span> is the tightest, <span className="mono jt-pips">{pipDots(jointTestConfig.mode === 'sweep5' ? 5 : 3)}</span> the loosest.</>}</p>
                </div>
              </li>
              <li>
                <span className="step-no" aria-hidden="true">3</span>
                <div>
                  <strong>Pick the one that clicks in best</strong>
                  <p>Slotly then uses this gap for all your trays.</p>
                  {jointTest.groups.length > 0 && (
                      <div className="jt-groups">
                        {jointTest.groups.map(g => (
                          <div key={g.family} className="jt-group">
                            {jointTest.groups.length > 1 && <div className="jt-group-head">
                              <strong>{familyRows.find(r => r.id === g.family)?.label}</strong>
                            </div>}
                            {g.family === 'rod' && <p className="jt-note">Each block has a hole on both sides. Try the rod in the top and in the underside, and pick the block where both fit.</p>}
                            <ul className="jt-coupons">
                              {g.coupons.map(cp => {
                                const isDesignVal = Math.abs(cp.tolerance - g.currentTolerance) < 1e-6 && (g.family !== 'wall' || connection.type !== 'none');
                                return (
                                  <li key={cp.partId} className="jt-coupon-row" data-current={isDesignVal || undefined}>
                                    <span className="jt-pips mono" title={cp.marks ? `${cp.marks} tactile ${cp.marks === 1 ? 'pip' : 'pips'} on the right outer edge` : 'Single test receiver'}>
                                      {cp.marks > 0 ? pipDots(cp.marks) : '—'}
                                    </span>
                                    <span className="jt-tol mono"><b>{cp.tolerance.toFixed(2)}</b><i className="u">mm gap</i></span>
                                    <button
                                      type="button"
                                      className={`btn ${isDesignVal ? 'ghost' : 'secondary'} small jt-apply`}
                                      disabled={isDesignVal}
                                      onClick={() => applyTestTolerance(g.family, cp.tolerance)}
                                    >
                                      {isDesignVal ? 'In use' : 'This one fits'}
                                    </button>
                                  </li>
                                );
                              })}
                            </ul>
                          </div>
                        ))}
                      </div>
                  )}
                </div>
              </li>
            </ol>
            <details className="mini-details">
              <summary><span>Change the test</span></summary>
              <div className="mini-details-body jt-more">
              <div className="jt-section">
                <span className="micro">Joints to test</span>
                {!anyActiveInDesign && (
                  <p className="jt-note">Your current design has no joints turned on yet. Turn one on to try it on your printer.</p>
                )}
                <div className="jt-families">
                  {familyRows.map(row => {
                    const checked = jointTest.selected[row.id];
                    return (
                      <div key={row.id} className="jt-family-row" data-checked={checked || undefined}>
                        <label className="jt-check">
                          <input type="checkbox" checked={checked} onChange={e => toggleFamily(row.id, e.target.checked)} />
                          <span className="jt-family-text">
                            <span>{row.label}</span>
                            <small className="mono dim">{row.meta}</small>
                          </span>
                        </label>
                        {row.active && <span className="jt-pill">In design</span>}
                      </div>
                    );
                  })}
                </div>
                {jointTest.selected.wall && connection.type === 'none' && (
                  <div className="field">
                    <span className="field-label static">Wall joint style</span>
                    <div className="seg-control" role="group" aria-label="Test wall joint style">
                      <button type="button" aria-pressed={jointTestConfig.fallbackWallType === 'dovetail'} onClick={() => setJointTestConfig(c => ({ ...c, fallbackWallType: 'dovetail' }))}>Dovetail</button>
                      <button type="button" aria-pressed={jointTestConfig.fallbackWallType === 'tongue'} onClick={() => setJointTestConfig(c => ({ ...c, fallbackWallType: 'tongue' }))}>Tongue</button>
                    </div>
                  </div>
                )}
              </div>

              <div className="jt-section">
                <span className="micro">Sockets to try</span>
                <div className="seg-control full" role="group" aria-label="Sweep mode">
                  {MODES.map(m => (
                    <button key={m.id} type="button" aria-pressed={jointTestConfig.mode === m.id} onClick={() => setJointTestConfig(c => ({ ...c, mode: m.id }))}>
                      {m.label}
                    </button>
                  ))}
                </div>
                <div className="jt-params">
                  {jointTestConfig.mode !== 'single' && (
                    <div className="field">
                      <span className="field-label static">Difference between them</span>
                      <div className="seg-control" role="group" aria-label="Tolerance step">
                        {STEPS.map(st => (
                          <button key={st} type="button" className="mono" aria-pressed={Math.abs(jointTestConfig.step - st) < 1e-6} onClick={() => setJointTestConfig(c => ({ ...c, step: st }))}>
                            ±{st.toFixed(2)}
                          </button>
                        ))}
                      </div>
                    </div>
                  )}
                  <div className="jt-height-row">
                    <NumField
                      label="Height of the pieces"
                      value={jointTestConfig.fullHeight ? settings.height : jointTest.effectiveHeight}
                      min={minHeight}
                      max={settings.height}
                      step={1}
                      onChange={n => setJointTestConfig(c => ({ ...c, fullHeight: false, height: Math.max(minHeight, Math.min(settings.height, n)) }))}
                    />
                    <label className="check-row jt-full-h">
                      <input type="checkbox" checked={jointTestConfig.fullHeight} onChange={e => setJointTestConfig(c => ({ ...c, fullHeight: e.target.checked }))} />
                      <span>Full ({fmt(settings.height)} mm)</span>
                    </label>
                  </div>
                </div>
              </div>
              </div>
            </details>
          </div>

          {/* ── Right: the pieces on the bed ── */}
          <div className="jt-col jt-preview-col">
            {svgPreview ? (
              <figure className="jt-plate-figure">
                <img src={svgPreview} alt="The test pieces on the print bed" />
              </figure>
            ) : (
              <div className="jt-empty-preview">
                <span>Choose a joint under “Change the test”.</span>
              </div>
            )}

            {jointTest.plate && <p className="jt-tip">{jointTest.plate.parts.length} pieces, {fmt(jointTest.footprint.width)} × {fmt(jointTest.footprint.length)} mm, on the bed of your {printer.name}</p>}

            {jointTest.errors.length > 0 && (
              <div className="info-line error" role="alert">
                <span className="tag">Err</span>
                <span>{jointTest.errors[0]}</span>
              </div>
            )}

            {testStatus === 'error' && testJob?.error && (
              <div className="info-line error" role="alert">
                <span className="tag">Err</span>
                <span>{testJob.error}</span>
              </div>
            )}
          </div>
        </div>

        <footer className="modal-foot jt-foot">
          <div className="jt-foot-left">
            <button type="button" className={`btn ${bridgeReady ? 'ghost' : 'primary'} small`} disabled={!canBuild} onClick={handleDownload3MF}>3MF ↓</button>
            <button type="button" className="btn ghost small" disabled={!canBuild} onClick={handleDownloadSTL}>STL ↓</button>
            {bridgeReady && !PUBLIC && (
              <button type="button" className="btn ghost small" disabled={!canBuild || opening} onClick={handleOpenPrusa}>
                {opening && <i className="busy" />}PrusaSlicer ↗
              </button>
            )}
            {testStatus === 'done' && testJob?.jobId && !PUBLIC && (
              <a className="btn ghost small" href={gcodeUrl(testJob.jobId)} download={testJob.filename}>G-code ↓</a>
            )}
          </div>
          <div className="jt-foot-right">
            {PUBLIC && tab === 'slicing' ? <button type="button" className="btn primary small" onClick={() => setJointTestOpen(false)}>Got it</button> : bridgeReady && (
              <button
                type="button"
                className={`btn ${testStatus === 'done' ? 'secondary' : 'primary'} small`}
                disabled={!canBuild || isBusy}
                onClick={PUBLIC ? handleViewGcode : handleSlice}
              >
                {isBusy && <i className="busy" />}
                {PUBLIC ? 'Go to Print' : isBusy ? 'Slicing…' : testStatus === 'done' || testStatus === 'stale' ? 'Slice again' : 'Slice the fit test'}
              </button>
            )}
            {testStatus === 'done' && testJob?.jobId && !PUBLIC && (
              <>
                <button type="button" className="btn secondary small" onClick={handleViewGcode}>Toolpaths</button>
                <button type="button" className="btn primary small" onClick={handleSendToPrint}>Print test →</button>
              </>
            )}
          </div>
        </footer>
      </section>
    </div>
  );
}
