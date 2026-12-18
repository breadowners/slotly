// The server authorizes every request independently. This namespace only separates browser drafts
// and preferences when switching Tailscale accounts in the same browser profile.
let account = 'owner';
export const isOwner = () => account === 'owner';
export const storageKey = (key: string) => isOwner() ? key : `${key}:${account}`;

export async function initializeSession() {
 if (!location.hostname.endsWith('.ts.net')) return;
 const res = await fetch('/api/slicer/session', { cache: 'no-store' });
 const session = res.ok && await res.json();
 if (!session || typeof session.account !== 'string' || !/^(owner|[a-f0-9]{64})$/.test(session.account)) throw new Error('Missing account');
 account = session.account;
}
