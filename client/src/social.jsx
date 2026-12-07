import { useCallback, useEffect, useRef, useState } from 'react';
import { socket } from './net.js';
import { renderGoogleButton, googleSignOut } from './google.js';

const TOKEN_KEY = 'rh_token';
const rd = () => { try { return localStorage.getItem(TOKEN_KEY); } catch { return null; } };
const wr = (v) => { try { if (v) localStorage.setItem(TOKEN_KEY, v); else localStorage.removeItem(TOKEN_KEY); } catch { /* ignore */ } };

const EMPTY = { friends: [], incoming: [], outgoing: [] };

// Account + friends state, driven entirely by socket events.
export function useSocial() {
  const [user, setUser] = useState(null);
  const [authError, setAuthError] = useState('');
  const [busy, setBusy] = useState(false);
  const [social, setSocial] = useState(EMPTY);
  const [toasts, setToasts] = useState([]);
  const [invite, setInvite] = useState(null);
  const id = useRef(0);
  const userRef = useRef(null);
  userRef.current = user;

  const toast = useCallback((text, kind = 'info', extra = {}) => {
    id.current += 1;
    const t = { id: id.current, text, kind, ...extra };
    setToasts((a) => [...a.slice(-3), t]);
    setTimeout(() => setToasts((a) => a.filter((x) => x.id !== t.id)), extra.ms ?? 4500);
  }, []);

  useEffect(() => {
    const resume = () => { const t = rd(); if (t) socket.emit('auth:resume', { token: t }); };
    const onOk = ({ user: u, token }) => { wr(token); setUser(u); setAuthError(''); setBusy(false); };
    const onErr = (t) => { setAuthError(t); setBusy(false); };
    const onExpired = () => { wr(null); setUser(null); };
    const onOut = () => { wr(null); setUser(null); setSocial(EMPTY); };
    const onFriends = (p) => setSocial(p);
    const onMe = (u) => setUser((x) => (x ? { ...x, ...u } : x));
    const onNotice = (n) => toast(n.text, n.kind);
    const onInvite = (d) => { setInvite(d); setTimeout(() => setInvite((x) => (x === d ? null : x)), 20000); };
    const onVis = () => {
      if (!document.hidden && socket.connected && !userRef.current) resume();
    };
    if (socket.connected) resume();
    socket.on('connect', resume);
    socket.on('auth:ok', onOk);
    socket.on('auth:error', onErr);
    socket.on('auth:expired', onExpired);
    socket.on('auth:loggedout', onOut);
    socket.on('friends', onFriends);
    socket.on('me', onMe);
    socket.on('notice', onNotice);
    socket.on('invite', onInvite);
    document.addEventListener('visibilitychange', onVis);
    return () => {
      socket.off('connect', resume); socket.off('auth:ok', onOk); socket.off('auth:error', onErr);
      socket.off('auth:expired', onExpired); socket.off('auth:loggedout', onOut); socket.off('friends', onFriends);
      socket.off('me', onMe); socket.off('notice', onNotice); socket.off('invite', onInvite);
      document.removeEventListener('visibilitychange', onVis);
    };
  }, [toast]);

  const submit = (kind, username, password) => {
    setBusy(true); setAuthError('');
    socket.emit(kind === 'register' ? 'auth:register' : 'auth:login', { username, password });
  };
  const google = useCallback((credential) => { setBusy(true); setAuthError(''); socket.emit('auth:google', { credential }); }, []);
  const logout = () => { googleSignOut(); socket.emit('auth:logout'); };
  return { user, authError, setAuthError, busy, social, toasts, toast, invite, setInvite, submit, google, logout };
}

// The official Google button; renders nothing when Google sign-in is not configured on the server
export function GoogleButton({ onCredential, width = 280 }) {
  const el = useRef(null);
  const [state, setState] = useState('loading');
  useEffect(() => {
    let live = true;
    renderGoogleButton(el.current, onCredential, { width })
      .then((ok) => live && setState(ok ? 'ok' : 'off'))
      .catch(() => live && setState('fail'));
    return () => { live = false; };
  }, [onCredential, width]);
  if (state === 'off') return null;
  return (
    <div className="gwrap">
      <div ref={el} className="gbtn" />
      {state === 'fail' && <div className="muted">Google লোড হয়নি — ইন্টারনেট দেখে আবার চেষ্টা করো</div>}
    </div>
  );
}

export function Toasts({ toasts }) {
  return (
    <div className="toasts">
      {toasts.map((t) => <div key={t.id} className={`tst ${t.kind}`}>{t.text}</div>)}
    </div>
  );
}

export function AuthModal({ onClose, submit, google, error, busy }) {
  const [tab, setTab] = useState('login');
  const [u, setU] = useState('');
  const [p, setP] = useState('');
  const go = (e) => { e.preventDefault(); submit(tab, u.trim(), p); };
  return (
    <div className="modal" onClick={onClose}>
      <form className="card auth" onClick={(e) => e.stopPropagation()} onSubmit={go}>
        <h3 className="auth-h">রক-হেডে সাইন ইন</h3>
        <GoogleButton onCredential={google} />
        <div className="or"><span>অথবা ইউজারনেম দিয়ে</span></div>
        <div className="seg">
          <button type="button" className={tab === 'login' ? 'on' : ''} onClick={() => setTab('login')}>লগইন</button>
          <button type="button" className={tab === 'register' ? 'on' : ''} onClick={() => setTab('register')}>নতুন অ্যাকাউন্ট</button>
        </div>
        <input placeholder="ইউজারনেম (a-z, 0-9, _)" autoCapitalize="none" autoComplete="username" maxLength={16} value={u} onChange={(e) => setU(e.target.value)} />
        <input type="password" placeholder="পাসওয়ার্ড (কমপক্ষে ৬ অক্ষর)" autoComplete={tab === 'login' ? 'current-password' : 'new-password'} maxLength={64} value={p} onChange={(e) => setP(e.target.value)} />
        {error && <div className="alert">{error}</div>}
        <button className="btn" disabled={busy || u.length < 3 || p.length < 6}>{busy ? '…' : tab === 'login' ? 'লগইন করো' : 'অ্যাকাউন্ট খোলো'}</button>
        <p className="muted">অ্যাকাউন্ট থাকলে বন্ধু যোগ করা, স্ট্যাটস ও সরাসরি ইনভাইট পাওয়া যায়। গেস্ট হিসেবেও খেলা যায়।</p>
      </form>
    </div>
  );
}

export function FriendsDrawer({ social, onClose, canInvite }) {
  const [name, setName] = useState('');
  const add = (e) => {
    e.preventDefault();
    if (!name.trim()) return;
    socket.emit('friend:request', { username: name.trim() });
    setName('');
  };
  const { friends, incoming, outgoing } = social;
  const sorted = [...friends].sort((a, b) => Number(b.online) - Number(a.online) || a.username.localeCompare(b.username));
  return (
    <div className="drawer-wrap" onClick={onClose}>
      <aside className="drawer" onClick={(e) => e.stopPropagation()}>
        <div className="drawer-head">
          <h3>বন্ধুরা</h3>
          <button className="icon" onClick={onClose}>✕</button>
        </div>
        <form className="join" onSubmit={add}>
          <input placeholder="ইউজারনেম দিয়ে বন্ধু যোগ করো" autoCapitalize="none" maxLength={16} value={name} onChange={(e) => setName(e.target.value)} />
          <button className="btn small">যোগ</button>
        </form>

        {incoming.length > 0 && (
          <section>
            <h4>অনুরোধ ({incoming.length})</h4>
            {incoming.map((r) => (
              <div className="frow" key={r.id}>
                <span className="av">{r.username[0].toUpperCase()}</span>
                <b>{r.username}</b>
                <button className="btn small alt" onClick={() => socket.emit('friend:accept', { id: r.id })}>নাও</button>
                <button className="btn small ghost" onClick={() => socket.emit('friend:decline', { id: r.id })}>না</button>
              </div>
            ))}
          </section>
        )}

        <section>
          <h4>বন্ধু ({friends.length})</h4>
          {sorted.length === 0 && <p className="muted">এখনও কোনো বন্ধু নেই। ইউজারনেম দিয়ে যোগ করো।</p>}
          {sorted.map((f) => (
            <div className="frow" key={f.id}>
              <span className={`av ${f.online ? 'on' : ''}`}>{f.username[0].toUpperCase()}</span>
              <div className="fi">
                <b>{f.username}</b>
                <small>{f.busy ? 'খেলছে' : f.online ? 'অনলাইন' : 'অফলাইন'}{f.games != null ? ` · ${f.wins ?? 0}/${f.games} জয়` : ''}</small>
              </div>
              <button
                className="btn small"
                disabled={!f.online || f.busy || !canInvite}
                title={canInvite ? '' : 'আগে একটি রুম খোলো'}
                onClick={() => socket.emit('friend:invite', { id: f.id })}
              >ডাকো</button>
              <button className="icon sm" title="মুছে ফেলো" onClick={() => { if (window.confirm(`${f.username}-কে বন্ধুতালিকা থেকে সরাবে?`)) socket.emit('friend:remove', { id: f.id }); }}>🗑</button>
            </div>
          ))}
        </section>

        {outgoing.length > 0 && (
          <section>
            <h4>পাঠানো অনুরোধ</h4>
            {outgoing.map((r) => (
              <div className="frow" key={r.id}><span className="av">{r.username[0].toUpperCase()}</span><b>{r.username}</b><small className="muted">অপেক্ষায়</small></div>
            ))}
          </section>
        )}
        {!canInvite && <p className="muted">বন্ধুকে ডাকতে আগে "বন্ধুর সাথে (রুম)" দিয়ে রুম খোলো।</p>}
      </aside>
    </div>
  );
}
