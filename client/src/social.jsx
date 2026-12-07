import { useCallback, useEffect, useRef, useState } from 'react';
import { socket } from './net.js';
import { renderGoogleButton, googleSignOut } from './google.js';
import ChatPanel from './components/ChatPanel.jsx';
import { toBn } from './rank.jsx';

const TOKEN_KEY = 'rh_token';
const rd = () => { try { return localStorage.getItem(TOKEN_KEY); } catch { return null; } };
const wr = (v) => { try { if (v) localStorage.setItem(TOKEN_KEY, v); else localStorage.removeItem(TOKEN_KEY); } catch { /* ignore */ } };

const EMPTY = { friends: [], incoming: [], outgoing: [] };

// Account + friends + DMs + clan invites state, driven by socket events.
export function useSocial() {
  const [user, setUser] = useState(null);
  const [authError, setAuthError] = useState('');
  const [busy, setBusy] = useState(false);
  const [social, setSocial] = useState(EMPTY);
  const [toasts, setToasts] = useState([]);
  const [invite, setInvite] = useState(null);
  const [clanInvite, setClanInvite] = useState(null);
  const [unread, setUnread] = useState({});
  const [blockedIds, setBlockedIds] = useState([]);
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
    const onOut = () => { wr(null); setUser(null); setSocial(EMPTY); setUnread({}); setBlockedIds([]); };
    const onFriends = (p) => setSocial(p);
    const onMe = (u) => setUser((x) => (x ? { ...x, ...u } : x));
    const onNotice = (n) => toast(n.text, n.kind);
    const onInvite = (d) => { setInvite(d); setTimeout(() => setInvite((x) => (x === d ? null : x)), 20000); };
    const onClanInv = (d) => { setClanInvite(d); setTimeout(() => setClanInvite((x) => (x === d ? null : x)), 25000); };
    const onUnread = (d) => setUnread(d?.counts ?? {});
    const onBlocks = (d) => setBlockedIds(d?.ids ?? []);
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
    socket.on('clan:invited', onClanInv);
    socket.on('dm:unread', onUnread);
    socket.on('blocks', onBlocks);
    document.addEventListener('visibilitychange', onVis);
    return () => {
      socket.off('connect', resume); socket.off('auth:ok', onOk); socket.off('auth:error', onErr);
      socket.off('auth:expired', onExpired); socket.off('auth:loggedout', onOut); socket.off('friends', onFriends);
      socket.off('me', onMe); socket.off('notice', onNotice); socket.off('invite', onInvite);
      socket.off('clan:invited', onClanInv); socket.off('dm:unread', onUnread); socket.off('blocks', onBlocks);
      document.removeEventListener('visibilitychange', onVis);
    };
  }, [toast]);

  const submit = (kind, username, password) => {
    setBusy(true); setAuthError('');
    socket.emit(kind === 'register' ? 'auth:register' : 'auth:login', { username, password });
  };
  const google = useCallback((credential) => { setBusy(true); setAuthError(''); socket.emit('auth:google', { credential }); }, []);
  const logout = () => { googleSignOut(); socket.emit('auth:logout'); };
  const totalUnread = Object.values(unread).reduce((a, b) => a + (Number(b) || 0), 0);
  return {
    user, authError, setAuthError, busy, social, toasts, toast,
    invite, setInvite, clanInvite, setClanInvite,
    unread, totalUnread, blockedIds,
    submit, google, logout,
  };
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

export function DmPanel({
  friend,
  me,
  page = false,
  invite,
  onAcceptInvite,
  onDismissInvite,
  onOpenProfile,
  onClose,
}) {
  const [messages, setMessages] = useState([]);
  const [hasMore, setHasMore] = useState(false);
  const [loadingMore, setLoadingMore] = useState(false);
  const [typing, setTyping] = useState(false);

  useEffect(() => {
    if (!friend) return undefined;
    setMessages([]);
    setHasMore(false);
    setTyping(false);

    const onHist = (d) => {
      if (Number(d.withId) !== Number(friend.id)) return;
      setLoadingMore(false);
      setHasMore(Boolean(d.hasMore));
      setMessages((prev) => {
        if (!prev.length) return d.messages ?? [];
        const existing = new Set(prev.map((x) => x.id));
        const older = (d.messages ?? []).filter((x) => !existing.has(x.id));
        return [...older, ...prev];
      });
    };
    const onMsg = (m) => {
      const relevant =
        (Number(m.from) === Number(friend.id) && Number(m.to) === Number(me.id)) ||
        (Number(m.from) === Number(me.id) && Number(m.to) === Number(friend.id));
      if (!relevant) return;
      setMessages((prev) => (prev.some((x) => x.id === m.id) ? prev : [...prev, m]));
      if (Number(m.from) === Number(friend.id)) socket.emit('dm:read', { withId: friend.id });
    };
    const onTyp = (d) => {
      if (Number(d.from) === Number(friend.id)) setTyping(Boolean(d.typing));
    };

    socket.on('dm:history', onHist);
    socket.on('dm:message', onMsg);
    socket.on('dm:typing', onTyp);
    socket.emit('dm:history', { withId: friend.id });
    socket.emit('dm:read', { withId: friend.id });

    return () => {
      socket.off('dm:history', onHist);
      socket.off('dm:message', onMsg);
      socket.off('dm:typing', onTyp);
    };
  }, [friend?.id, me?.id]);

  if (!friend) return null;

  const loadMore = () => {
    if (!messages.length || loadingMore) return;
    setLoadingMore(true);
    socket.emit('dm:history', { withId: friend.id, before: messages[0].id });
  };

  const myInvite = invite && Number(invite.from?.id) === Number(friend.id) ? invite : null;

  return (
    <div className={`dm-dock ${page ? 'page-dm' : ''}`} onClick={(e) => e.stopPropagation()}>
      <ChatPanel
        title={friend.username}
        subtitle={friend.busy ? 'খেলছে' : friend.online ? 'অনলাইন' : 'অফলাইন'}
        messages={messages}
        myId={me.id}
        hasMore={hasMore}
        loadingMore={loadingMore}
        onLoadMore={loadMore}
        typingText={typing ? `${friend.username} লিখছে…` : ''}
        onTyping={(t) => socket.emit('dm:typing', { toId: friend.id, typing: t })}
        onSend={(txt) => socket.emit('dm:send', { toId: friend.id, text: txt })}
        onReport={(m) => socket.emit('user:report', { targetId: friend.id, messageId: m.id, reason: 'dm_chat' })}
        inviteCard={myInvite}
        onAcceptInvite={onAcceptInvite}
        onDismissInvite={onDismissInvite}
        headerExtra={(
          <>
            <button type="button" className="btn small ghost" onClick={() => onOpenProfile?.(friend.username)}>প্রোফাইল</button>
            <button
              type="button"
              className="btn small ghost"
              onClick={() => { if (window.confirm(`${friend.username}-কে ব্লক করবে?`)) { socket.emit('user:block', { targetId: friend.id }); onClose(); } }}
            >
              ব্লক
            </button>
          </>
        )}
        onClose={onClose}
      />
    </div>
  );
}

export function FriendsDrawer({
  social,
  unread = {},
  page = false,
  onClose,
  canInvite,
  onOpenProfile,
  onOpenDm,
}) {
  const [name, setName] = useState('');
  const add = (e) => {
    e.preventDefault();
    if (!name.trim()) return;
    socket.emit('friend:request', { username: name.trim() });
    setName('');
  };
  const { friends, incoming, outgoing } = social;
  const sorted = [...friends].sort((a, b) => (unread[b.id] || 0) - (unread[a.id] || 0) || Number(b.online) - Number(a.online) || a.username.localeCompare(b.username));
  return (
    <div className={`drawer-wrap ${page ? 'friends-page-wrap' : ''}`} onClick={page ? undefined : onClose}>
      <aside className={`drawer ${page ? 'friends-page-drawer' : ''}`} onClick={(e) => e.stopPropagation()}>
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
            <h4>অনুরোধ ({toBn(incoming.length)})</h4>
            {incoming.map((r) => (
              <div className="frow" key={r.id}>
                <span className="av">{r.username[0].toUpperCase()}</span>
                <button type="button" className="name-btn" style={{ flex: 1, textAlign: 'left' }} onClick={() => { onClose(); onOpenProfile?.(r.username); }}>
                  <b>{r.username}</b>
                </button>
                <button className="btn small alt" onClick={() => socket.emit('friend:accept', { id: r.id })}>নাও</button>
                <button className="btn small ghost" onClick={() => socket.emit('friend:decline', { id: r.id })}>না</button>
              </div>
            ))}
          </section>
        )}

        <section>
          <h4>বন্ধু ({toBn(friends.length)})</h4>
          {sorted.length === 0 && <p className="muted">এখনও কোনো বন্ধু নেই। ইউজারনেম দিয়ে যোগ করো।</p>}
          {sorted.map((f) => {
            const uCnt = unread[f.id] || 0;
            return (
              <div className="frow" key={f.id}>
                <span className={`av ${f.online ? 'on' : ''}`}>{f.username[0].toUpperCase()}</span>
                <div className="fi">
                  <button type="button" className="name-btn" onClick={() => { onClose(); onOpenProfile?.(f.username); }}>
                    <b>{f.username}</b>
                  </button>
                  <small>{f.busy ? 'খেলছে' : f.online ? 'অনলাইন' : 'অফলাইন'}</small>
                </div>
                <button
                  type="button"
                  className="icon sm chat-btn"
                  title="মেসেজ"
                  onClick={() => onOpenDm?.(f)}
                >
                  💬{uCnt > 0 && <i className="dot">{toBn(uCnt)}</i>}
                </button>
                <button
                  className="btn small"
                  disabled={!f.online || f.busy || !canInvite}
                  title={canInvite ? '' : 'আগে একটি রুম খোলো'}
                  onClick={() => socket.emit('friend:invite', { id: f.id })}
                >ডাকো</button>
                <button className="icon sm" title="মুছে ফেলো" onClick={() => { if (window.confirm(`${f.username}-কে বন্ধুতালিকা থেকে সরাবে?`)) socket.emit('friend:remove', { id: f.id }); }}>🗑</button>
              </div>
            );
          })}
        </section>

        {outgoing.length > 0 && (
          <section>
            <h4>পাঠানো অনুরোধ</h4>
            {outgoing.map((r) => (
              <div className="frow" key={r.id}><span className="av">{r.username[0].toUpperCase()}</span><b>{r.username}</b><small className="muted">অপেক্ষায়</small></div>
            ))}
          </section>
        )}
        {!canInvite && <p className="muted">বন্ধুকে ডাকতে আগে "নতুন রুম বানাও" দিয়ে রুম খোলো।</p>}
      </aside>
    </div>
  );
}
