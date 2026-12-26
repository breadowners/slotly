import { initializeSession } from './session';

// After an update the server no longer has the parts of the version this page was opened with. Reload once to get the new one;
// the design is saved in this browser. The plate being sliced keeps this text as its error, so it is still there after the reload.
addEventListener('vite:preloadError', e => {
 const error = (e as Event & { payload: Error }).payload;
 error.message = 'Part of Slotly did not load. Check your connection and try again.';
 try {
  if (!navigator.onLine || Date.now() - Number(sessionStorage.getItem('slotly-reloaded') ?? 0) < 60_000) return;
  sessionStorage.setItem('slotly-reloaded', String(Date.now()));
 } catch { return; /* no storage: it could reload forever */ }
 error.message = 'Slotly was updated while this page was open. Please try again.';
 location.reload();
});

// Load the stores only once their account is known. Several read localStorage at module load.
initializeSession().then(() => import('./main'), () => {
 document.getElementById('root')!.textContent = 'Could not verify your account. Connect through Tailscale Serve and reload Slotly.';
});
