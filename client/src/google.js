// Google Identity Services: loads the script once and renders the official "Sign in with Google" button.
let cfg = null;
let gis = null;
let onCred = () => {};

export function getConfig() {
  if (!cfg) cfg = fetch('/api/config').then((r) => r.json()).catch(() => ({ googleClientId: null }));
  return cfg;
}

function loadGis() {
  if (!gis) {
    gis = new Promise((resolve, reject) => {
      if (window.google?.accounts?.id) return resolve(window.google);
      const s = document.createElement('script');
      s.src = 'https://accounts.google.com/gsi/client';
      s.async = true;
      s.onload = () => resolve(window.google);
      s.onerror = () => { gis = null; reject(new Error('gis')); };
      document.head.appendChild(s);
    });
  }
  return gis;
}

let inited = false;
// returns true if the button was drawn
export async function renderGoogleButton(el, onCredential, opts = {}) {
  onCred = onCredential;
  const { googleClientId } = await getConfig();
  if (!googleClientId || !el) return false;
  const google = await loadGis();
  if (!inited) {
    google.accounts.id.initialize({
      client_id: googleClientId,
      callback: (r) => onCred(r.credential),
      ux_mode: 'popup',
      auto_select: false,
      cancel_on_tap_outside: true,
    });
    inited = true;
  }
  el.innerHTML = '';
  google.accounts.id.renderButton(el, {
    type: 'standard', theme: 'filled_black', size: 'large', shape: 'pill',
    text: 'signin_with', logo_alignment: 'left', locale: 'bn', width: opts.width ?? 280,
  });
  return true;
}

export function googleSignOut() {
  try { window.google?.accounts?.id?.disableAutoSelect(); } catch { /* ignore */ }
}
