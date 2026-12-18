import { initializeSession } from './session';

// Load the stores only once their account is known. Several read localStorage at module load.
initializeSession().then(() => import('./main'), () => {
 document.getElementById('root')!.textContent = 'Could not verify your account. Connect through Tailscale Serve and reload Slotly.';
});
