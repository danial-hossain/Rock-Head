import { Suspense, lazy, useCallback, useEffect, useRef, useState } from 'react';
import { socket } from './net.js';
import { sfx } from './sound.js';
import { music } from './music.js';
import { AuthModal, DmPanel, FriendsDrawer, GoogleButton, Toasts, useSocial } from './social.jsx';
import { RankBadge, toBn } from './rank.jsx';

const HandsScene = lazy(() => import('./Hands.jsx'));
const Leaderboard = lazy(() => import('./Leaderboard.jsx'));
const ProfileModal = lazy(() => import('./ProfileModal.jsx'));
const ClanView = lazy(() => import('./ClanView.jsx'));

const CRICKET_FORMATS = [
  ['o1', '১ ওভার (৬ বল)'],
  ['o2', '২ ওভার (১২ বল)'],
  ['o5', '৫ ওভার (৩০ বল)'],
  ['unl', 'আনলিমিটেড বল'],
];
const RPS_FORMATS = [
  ['b3', 'বেস্ট অফ ৩'],
  ['b5', 'বেস্ট অফ ৫'],
];
const FORMATS = { cricket: CRICKET_FORMATS, rps: RPS_FORMATS };
const WICKETS = [1, 2, 3, 5];
const BN_DIGITS = '০১২৩৪৫৬৭৮৯';
const bn = (n) => String(n).replace(/\d/g, (d) => BN_DIGITS[d]);

// segmented picker: wickets per innings (hand cricket only)
function WicketPicker({ value, onChange, disabled }) {
  return (
    <div className="wk-field">
      <span>উইকেট</span>
      <div className="wk-seg" role="radiogroup" aria-label="প্রতি ইনিংসে উইকেট">
        {WICKETS.map((w) => (
          <button key={w} type="button" role="radio" aria-checked={value === w} disabled={disabled}
            className={value === w ? 'on' : ''} onClick={() => onChange(w)}>{bn(w)}</button>
        ))}
      </div>
    </div>
  );
}
const wicketText = (w) => `${bn(w ?? 1)} উইকেট`;
const MODE_NAMES = { cricket: 'হ্যান্ড ক্রিকেট (Head-Tail)', rps: 'রক পেপার সিজার' };
const RPS_ICON = { R: '✊', P: '✋', S: '✌️' };
const RPS_NAME = { R: 'রক', P: 'পেপার', S: 'সিজার' };

const saved = (k, d) => { try { return localStorage.getItem(k) ?? d; } catch { return d; } };
const save = (k, v) => { try { localStorage.setItem(k, v); } catch { /* ignore */ } };
const routeFromLocation = () => {
  const hash = window.location.hash.slice(1);
  const query = new URLSearchParams(window.location.search).get('page');
  const route = hash || query || 'play';
  return ['play', 'profile', 'friends', 'clan', 'leaderboard', 'settings'].includes(route) ? route : 'play';
};

const defaultFormat = (mode) => (mode === 'rps' ? 'b3' : 'o2');
const oversText = (balls) => `${Math.floor(balls / 6)}.${balls % 6}`;
const detectMobile = () => typeof window !== 'undefined' && (
  window.matchMedia?.('(pointer: coarse)')?.matches ||
  Math.min(window.innerWidth, window.innerHeight) < 768
);

function useCountdown(deadlineAt) {
  const [left, setLeft] = useState(0);
  useEffect(() => {
    if (!deadlineAt) { setLeft(0); return undefined; }
    let raf;
    const tick = () => {
      setLeft(Math.max(0, deadlineAt - Date.now()));
      raf = requestAnimationFrame(tick);
    };
    tick();
    return () => cancelAnimationFrame(raf);
  }, [deadlineAt]);
  return left;
}

export default function App() {
  const [screen, setScreen] = useState('home'); // home | search | lobby | game
  const [room, setRoom] = useState(null);
  const [side, setSide] = useState(0);
  const [msg, setMsg] = useState('');
  const [connected, setConnected] = useState(socket.connected);
  const [everConnected, setEverConnected] = useState(socket.connected);
  const [online, setOnline] = useState(0);
  const [g, setG] = useState(null);
  const [muted, setMuted] = useState(false);
  const [musicOn, setMusicOn] = useState(saved('rh_music', '0') === '1');
  const [graphics, setGraphics] = useState(saved('rh_graphics', 'auto'));
  const [authOpen, setAuthOpen] = useState(false);
  const [friendsOpen, setFriendsOpen] = useState(false);
  const [isMobile, setIsMobile] = useState(detectMobile);
  const [page, setPage] = useState(routeFromLocation);
  const [profileTarget, setProfileTarget] = useState(null);
  const [clanTarget, setClanTarget] = useState(null);
  const [dmTarget, setDmTarget] = useState(null);
  const soc = useSocial();

  const sideRef = useRef(0);
  const screenRef = useRef('home');
  screenRef.current = screen;
  const everConnectedRef = useRef(socket.connected);
  const animRef = useRef({ mode: 'idle' });
  const timers = useRef([]);
  const lastTick = useRef(0);

  const later = useCallback((ms, fn) => {
    const t = setTimeout(fn, ms);
    timers.current.push(t);
  }, []);

  useEffect(() => {
    const syncRoute = () => {
      setPage(routeFromLocation());
    };
    window.addEventListener('hashchange', syncRoute);
    window.addEventListener('popstate', syncRoute);
    if (!window.location.hash && !new URLSearchParams(window.location.search).has('page')) {
      window.history.replaceState(null, '', `${window.location.pathname}${window.location.search}#play`);
    }
    return () => {
      window.removeEventListener('hashchange', syncRoute);
      window.removeEventListener('popstate', syncRoute);
    };
  }, []);

  const navigate = useCallback((route) => {
    const next = `#${route}`;
    if (window.location.hash !== next) window.history.pushState(null, '', `${window.location.pathname}${window.location.search}${next}`);
    setPage(route);
  }, []);
  const clearLater = useCallback(() => { timers.current.forEach(clearTimeout); timers.current = []; }, []);

  const toHome = useCallback((text = '') => {
    clearLater();
    animRef.current = { mode: 'idle' };
    setG(null); setRoom(null); setScreen('home'); setMsg(text);
  }, [clearLater]);

  useEffect(() => {
    const onResize = () => setIsMobile(detectMobile());
    window.addEventListener('resize', onResize, { passive: true });
    return () => window.removeEventListener('resize', onResize);
  }, []);

  // Render free-plan cold-start wake-up ping when disconnected
  useEffect(() => {
    if (connected) return undefined;
    const ping = () => fetch('/healthz', { cache: 'no-store' }).catch(() => {});
    ping();
    const id = setInterval(ping, 4500);
    return () => clearInterval(id);
  }, [connected]);

  // Foreground recovery when returning from phone background
  useEffect(() => {
    const onVis = () => {
      if (!document.hidden && !socket.connected) socket.connect();
    };
    document.addEventListener('visibilitychange', onVis);
    return () => document.removeEventListener('visibilitychange', onVis);
  }, []);

  // ---------------- socket wiring ----------------
  useEffect(() => {
    const on = (ev, fn) => socket.on(ev, fn);
    const upd = (p) => setG((s) => (s ? { ...s, ...p } : s));

    on('connect', () => {
      const wasConnected = everConnectedRef.current;
      everConnectedRef.current = true;
      setEverConnected(true);
      setConnected(true);
      if (wasConnected) {
        soc.toast('আবার যুক্ত হয়েছে ✓', 'ok', { ms: 2500 });
        if (screenRef.current !== 'home') socket.emit('sync');
      }
    });
    on('match:result', (result) => upd({ matchResult: result }));
    on('synced', (d) => {
      if (!d?.inRoom && screenRef.current !== 'home') {
        toHome(screenRef.current === 'search' ? 'সংযোগ বিচ্ছিন্ন হয়েছিল, আবার চেষ্টা করো' : 'সংযোগ বিচ্ছিন্ন হওয়ায় রুম বন্ধ হয়েছে');
      } else if (d?.inRoom && d.room) {
        setRoom(d.room);
        setSide(d.side);
        sideRef.current = d.side;
      }
    });
    on('online', (n) => setOnline(Number(n) || 0));
    on('disconnect', () => setConnected(false));
    on('err', (t) => { setMsg(t); setScreen((s) => (s === 'search' ? 'home' : s)); });
    on('searching', () => setScreen('search'));
    on('joined', (d) => { setRoom(d); setSide(d.side); sideRef.current = d.side; setScreen('lobby'); });
    on('room', (d) => setRoom(d));
    on('started', (d) => {
      clearLater();
      animRef.current = { mode: 'idle', gmode: d.state?.mode };
      setRoom(d);
      setG({ shown: d.state, turn: null, locked: [false, false], myPick: null, banner: null, toss: null, over: null, rematch: [], matchResult: null });
      setScreen('game');
    });
    on('turn', (d) => {
      animRef.current = { mode: 'idle', gmode: d.state?.mode };
      setG((s) => s && ({
        ...s, shown: d.state, locked: [false, false], myPick: null, banner: null, toss: null, over: null,
        turn: { kind: d.kind, phase: d.phase, chooser: d.chooser, ms: d.ms, deadlineAt: Date.now() + d.ms },
      }));
    });
    on('locked', (d) => setG((s) => { if (!s) return s; const l = [...s.locked]; l[d.side] = true; return { ...s, locked: l }; }));
    on('called', (d) => {
      const iCalled = d.by === sideRef.current;
      const hostIsMe = sideRef.current === 0;
      const hostCall = d.state.hostCall;
      const mine = hostIsMe ? hostCall : hostCall === 'head' ? 'tail' : 'head';
      const nm = (c) => (c === 'head' ? 'HEAD' : 'TAIL');
      upd({ shown: d.state, turn: null, banner: { text: `${iCalled ? 'তুমি' : 'প্রতিপক্ষ'} ${nm(iCalled ? mine : mine === 'head' ? 'tail' : 'head')} নিয়েছে`, kind: 'info', callInfo: `তোমার: ${nm(mine)} · প্রতিপক্ষের: ${nm(mine === 'head' ? 'tail' : 'head')}` } });
    });
    on('chosen', (d) => {
      const who = d.side === sideRef.current ? 'তুমি' : 'প্রতিপক্ষ';
      upd({ shown: d.state, turn: null, banner: { text: `${who} ${d.what === 'bat' ? 'ব্যাট' : 'বল'} করবে`, kind: 'info' } });
    });
    on('reveal', (d) => {
      const { result, state } = d;
      animRef.current = { mode: 'reveal', start: performance.now(), picks: result.picks, me: sideRef.current, gmode: state.mode, impacted: false };
      upd({ turn: null });
      // after the clash + gesture snap, show the outcome
      later(1500, () => {
        if (result.type === 'toss') {
          let i = 0;
          const step = () => {
            i += 1;
            sfx.tick();
            upd({ toss: { n: i, sum: result.sum, done: false } });
            if (i < result.sum) later(330, step);
            else later(450, () => { upd({ toss: { n: i, sum: result.sum, done: true, result: result.result, winner: result.winner } }); sfx.runs(); });
          };
          step();
          later(0, () => upd({ shown: state }));
        } else if (result.type === 'ball') {
          let text; let kind = 'info';
          if (result.out) { text = 'OUT!'; kind = 'out'; sfx.wicket(); }
          else if (result.runs === 6) { text = 'SIX! +6'; kind = 'six'; sfx.six(); }
          else if (result.runs === 4) { text = 'FOUR! +4'; kind = 'four'; sfx.four(); }
          else if (result.runs === 0) { text = 'ডট বল'; sfx.click(); }
          else { text = `+${result.runs} রান`; sfx.runs(); }
          upd({ shown: state, banner: { text, kind, picks: result.picks, batter: result.batter } });
        } else {
          const mine = sideRef.current;
          let text;
          if (result.outcome === 'draw') text = 'ড্র — আবার খেলো';
          else text = result.outcome === mine ? 'এই রাউন্ড তুমি জিতলে!' : 'এই রাউন্ড প্রতিপক্ষ জিতল';
          upd({ shown: state, banner: { text, kind: result.outcome === 'draw' ? 'info' : result.outcome === mine ? 'six' : 'out', picks: result.picks } });
          sfx.runs();
        }
      });
    });
    on('over', (d) => {
      const w = d.winner;
      upd({ shown: d.state, over: { winner: w }, turn: null });
      if (w === 'tie') sfx.runs(); else if (w === sideRef.current) sfx.win(); else sfx.lose();
    });
    on('rematchVote', (d) => upd({ rematch: d.sides }));
    on('opponentLeft', () => toHome('প্রতিপক্ষ চলে গেছে'));
    return () => ['connect', 'synced', 'disconnect', 'err', 'searching', 'joined', 'room', 'started', 'turn', 'locked', 'called', 'chosen', 'reveal', 'over', 'rematchVote', 'opponentLeft', 'online']
      .forEach((e) => socket.off(e));
    socket.off('match:result');
  }, [later, clearLater, toHome, soc.toast]);

  // ---------------- actions ----------------
  const gRef = useRef(null);
  gRef.current = g;
  const pick = useCallback((v) => {
    const s = gRef.current;
    if (!s || s.turn?.kind !== 'pick' || s.myPick !== null) return;
    if (s.shown.mode === 'cricket' && s.shown.phase === 'toss' && v === 0) return;
    socket.emit('pick', v);
    sfx.click();
    setG((x) => (x ? { ...x, myPick: v } : x));
  }, []);

  useEffect(() => {
    if (screen !== 'game') return undefined;
    const onKey = (e) => {
      const k = e.key.toLowerCase();
      if (g?.shown?.mode === 'rps') { if ('rps'.includes(k) && k.length === 1) pick(k.toUpperCase()); }
      else if (/^[0-6]$/.test(k)) pick(Number(k));
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [screen, g?.shown?.mode, pick]);

  const left = useCountdown(g?.turn?.deadlineAt);
  const secs = Math.ceil(left / 1000);
  useEffect(() => {
    if (g?.turn?.kind === 'pick' && secs > 0 && secs !== lastTick.current && secs <= 3) { lastTick.current = secs; sfx.tick(); }
  }, [secs, g?.turn]);

  useEffect(() => { if (soc.user) setAuthOpen(false); }, [soc.user]);

  // music: starts on first tap (browser autoplay rules), quieter during a match
  useEffect(() => { if (musicOn) music.start(); else music.stop(); }, [musicOn]);
  useEffect(() => { music.duck(screen === 'game'); }, [screen]);
  const unlock = () => { sfx.unlock(); if (musicOn) music.start(); };
  const toggleMusic = () => { const v = !musicOn; setMusicOn(v); save('rh_music', v ? '1' : '0'); };

  const joinInvite = () => {
    const inv = soc.invite;
    if (!inv) return;
    soc.setInvite(null);
    socket.emit('join', { name: soc.user?.username ?? 'প্লেয়ার', code: inv.code });
  };

  const names = room?.players?.map((p) => p.name) ?? [];
  const me = names[side] ?? 'তুমি';
  const opp = names[1 - side] ?? 'প্রতিপক্ষ';

  const toggleMute = () => { const m = !muted; setMuted(m); sfx.setMuted(m); };
  const leave = () => { socket.emit('leave'); toHome(); };

  return (
    <div className="app" onPointerDown={unlock}>
      {!connected && (
        <div className="toast cold">
          <span className="mini-spin" aria-hidden="true" />
          <span>{everConnected ? 'সংযোগ বিচ্ছিন্ন হয়েছে — আবার যুক্ত হচ্ছে…' : 'সার্ভার জাগছে…'}</span>
        </div>
      )}
      {screen === 'game' && g && (
        <>
          <div className="scene">
            <Suspense fallback={<div className="scene-load"><div className="spinner" /><span>৩ডি হাত তৈরি হচ্ছে…</span></div>}>
              <HandsScene anim={animRef} onImpact={(kind) => (kind === 'pump' ? sfx.click() : sfx.thud())} paused={authOpen || friendsOpen} quality={graphics} />
            </Suspense>
          </div>
          <GameHud
            g={g} side={side} me={me} opp={opp} secs={secs} left={left}
            pick={pick} leave={leave} muted={muted} toggleMute={toggleMute}
          />
        </>
      )}
      <Toasts toasts={soc.toasts} />
      {soc.invite && screen !== 'game' && (
        <div className="invite">
          <div><b>{soc.invite.from.username}</b> তোমাকে {MODE_NAMES[soc.invite.mode]} খেলতে ডাকছে</div>
          <div className="grid2">
            <button className="btn small" onClick={joinInvite}>যোগ দাও</button>
            <button className="btn small ghost" onClick={() => soc.setInvite(null)}>পরে</button>
          </div>
        </div>
      )}
      {authOpen && <AuthModal onClose={() => setAuthOpen(false)} submit={soc.submit} google={soc.google} error={soc.authError} busy={soc.busy} />}
      {friendsOpen && soc.user && <FriendsDrawer social={soc.social} unread={soc.unread} onClose={() => setFriendsOpen(false)} canInvite={screen === 'lobby'} />}
      {screen !== 'game' && screen !== 'home' && (
        <TopBar
          user={soc.user} social={soc.social} muted={muted} toggleMute={toggleMute} musicOn={musicOn} toggleMusic={toggleMusic}
          openAuth={() => { soc.setAuthError(''); setAuthOpen(true); }} openFriends={() => setFriendsOpen(true)} logout={soc.logout}
        />
      )}
      {screen === 'home' && (
        <Home
          msg={msg} setMsg={setMsg} user={soc.user} social={soc.social} online={online} connected={connected}
          isMobile={isMobile}
          openAuth={() => { soc.setAuthError(''); setAuthOpen(true); }}
          google={soc.google} logout={soc.logout}
          musicOn={musicOn} toggleMusic={toggleMusic} muted={muted} toggleMute={toggleMute}
          page={page} navigate={navigate} unread={soc.unread} totalUnread={soc.totalUnread}
          profileTarget={profileTarget} setProfileTarget={setProfileTarget}
          clanTarget={clanTarget} setClanTarget={setClanTarget}
          dmTarget={dmTarget} setDmTarget={setDmTarget}
          blockedIds={soc.blockedIds}
          graphics={graphics} setGraphics={(value) => { setGraphics(value); save('rh_graphics', value); }}
        />
      )}
      {screen === 'search' && (
        <div className="panel center">
          <div className="spinner" />
          <h2>প্রতিপক্ষ খোঁজা হচ্ছে…</h2>
          <p className="muted">একই মোড ও ফরম্যাটের আরেকজন খেলোয়াড়ের জন্য অপেক্ষা</p>
          <button className="btn ghost" onClick={() => { socket.emit('cancelRandom'); setScreen('home'); }}>বাতিল</button>
        </div>
      )}
      {screen === 'lobby' && room && <Lobby room={room} side={side} leave={leave} />}
    </div>
  );
}

// ---------------------------------------------------------------------------
function ModeFormat({ mode, format, setMode, setFormat, wickets, setWickets }) {
  return (
    <>
      <div className="seg">
        {['cricket', 'rps'].map((m) => (
          <button key={m} className={mode === m ? 'on' : ''} onClick={() => setMode(m)}>
            {MODE_NAMES[m]}
          </button>
        ))}
      </div>
      <select value={format} onChange={(e) => setFormat(e.target.value)}>
        {FORMATS[mode].map(([k, label]) => <option key={k} value={k}>{label}</option>)}
      </select>
      {mode === 'cricket' && setWickets && <WicketPicker value={wickets ?? 1} onChange={setWickets} />}
    </>
  );
}

function statsLabel(user) {
  const cw = toBn(user.wins_cricket ?? 0);
  const cg = toBn(user.games_cricket ?? 0);
  const rw = toBn(user.wins_rps ?? 0);
  const rg = toBn(user.games_rps ?? 0);
  return `🏏 ${cw}/${cg} · ✊ ${rw}/${rg}`;
}

function statsTitle(user) {
  return `হ্যান্ড ক্রিকেট: ${user.wins_cricket ?? 0} জয় / ${user.games_cricket ?? 0} ম্যাচ · রক পেপার সিজার: ${user.wins_rps ?? 0} জয় / ${user.games_rps ?? 0} ম্যাচ`;
}

function TopBar({ user, social, muted, toggleMute, musicOn, toggleMusic, openAuth, openFriends, logout }) {
  const pending = social.incoming.length;
  return (
    <header className="topbar">
      <div className="brand">✊ <b>Rock-Head</b></div>
      <div className="tb-right">
        <button className={`icon ${musicOn ? 'lit' : ''}`} onClick={toggleMusic} title="মিউজিক">🎵</button>
        <button className="icon" onClick={toggleMute} title="সাউন্ড ইফেক্ট">{muted ? '🔇' : '🔊'}</button>
        {user ? (
          <>
            <button className="icon wide" onClick={openFriends}>
              👥 বন্ধু{pending > 0 && <i className="dot">{pending}</i>}
            </button>
            <div className="chip" title={statsTitle(user)}>
              <span className="av on">{user.username[0].toUpperCase()}</span>
              <span className="cn"><b>{user.username}</b><small>{statsLabel(user)}</small></span>
              <button className="x" onClick={logout} title="লগআউট">⎋</button>
            </div>
          </>
        ) : (
          <button className="btn small" onClick={openAuth}>লগইন / সাইন আপ</button>
        )}
      </div>
    </header>
  );
}

// home background: on desktop, live 3D hands play demo rounds behind the menu
function useDemoAnim(enabled) {
  const anim = useRef({ mode: 'idle', gmode: 'cricket' });
  useEffect(() => {
    if (!enabled) return undefined;
    let n = 0;
    const timers = [];
    const round = () => {
      const gmode = Math.floor(n / 2) % 2 ? 'rps' : 'cricket';
      n += 1;
      const r6 = () => 1 + Math.floor(Math.random() * 6);
      const rr = () => 'RPS'[Math.floor(Math.random() * 3)];
      anim.current = { mode: 'reveal', start: performance.now(), gmode, me: 0, picks: gmode === 'rps' ? [rr(), rr()] : [r6(), r6()], impacted: false, pumps: 0 };
      const next = Math.floor(n / 2) % 2 ? 'rps' : 'cricket';
      timers.push(setTimeout(() => { anim.current = { mode: 'idle', gmode: next }; }, 3000));
    };
    timers.push(setTimeout(round, 900));
    const id = setInterval(round, 4600);
    return () => { clearInterval(id); timers.forEach(clearTimeout); };
  }, [enabled]);
  return anim;
}

function GameIcon({ name }) {
  const paths = {
    play: <><path d="m9 6 10 6-10 6z" /><circle cx="12" cy="12" r="9" /></>,
    profile: <><circle cx="12" cy="8" r="3.5" /><path d="M4.5 20c.7-3.5 3.2-5.3 7.5-5.3s6.8 1.8 7.5 5.3" /></>,
    friends: <><circle cx="9" cy="8" r="3" /><circle cx="17" cy="9" r="2.5" /><path d="M3.5 20c.5-3.4 2.4-5 5.5-5s5 1.6 5.5 5M15 15c2.8-.2 4.5 1.3 5 4" /></>,
    clan: <><path d="M12 3 20 6v5c0 5-3.5 8.3-8 10-4.5-1.7-8-5-8-10V6z" /><path d="m8 12 2.5 2.5L16 9" /></>,
    leaderboard: <><path d="M4 20h16M6 17V9h3v8m3 0V4h3v13m3 0v-5h3v5" /></>,
    settings: <><circle cx="12" cy="12" r="3" /><path d="m19.4 15 .1.1 1.4 1.1-1.4 2.4-1.7-.7a8 8 0 0 1-1.6.9l-.3 1.8h-2.8l-.3-1.8a8 8 0 0 1-1.6-.9l-1.7.7-1.4-2.4 1.4-1.1a7 7 0 0 1 0-1.9l-1.4-1.1 1.4-2.4 1.7.7a8 8 0 0 1 1.6-.9l.3-1.8h2.8l.3 1.8a8 8 0 0 1 1.6.9l1.7-.7 1.4 2.4-1.4 1.1a7 7 0 0 1-.1 1.8z" /></>,
    cricket: <><path d="M6 20 18 4M4 18l4 4M16 2l4 4M8 16l4 4" /><path d="m7 5 12 14" /></>,
    rps: <><path d="M8 12V5a1.5 1.5 0 0 1 3 0v5-7a1.5 1.5 0 0 1 3 0v7-5a1.5 1.5 0 0 1 3 0v6-3a1.5 1.5 0 0 1 3 0v6c0 4-2.5 7-6.5 7h-1c-2.5 0-4-1.2-5.5-3l-3-3a1.6 1.6 0 0 1 2.3-2.2L8 15" /></>,
    music: <><path d="M9 18V5l12-2v13" /><circle cx="6" cy="18" r="3" /><circle cx="18" cy="16" r="3" /></>,
    sound: <><path d="M4 10v4h4l5 4V6l-5 4zM16 9a5 5 0 0 1 0 6m2-9a9 9 0 0 1 0 12" /></>,
    mute: <><path d="M4 10v4h4l5 4V6l-5 4zM17 9l5 6m0-6-5 6" /></>,
  };
  return <svg className="ui-icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">{paths[name] ?? paths.play}</svg>;
}

function SignInPrompt({ onSignIn, title }) {
  return (
    <section className="card sign-in-prompt">
      <div className="prompt-mark"><GameIcon name="profile" /></div>
      <p className="eyebrow">ACCOUNT REQUIRED</p>
      <h2>{title} ব্যবহার করতে সাইন ইন করো</h2>
      <p className="muted">তোমার প্রোফাইল, বন্ধু, সরাসরি মেসেজ এবং ক্ল্যান অ্যাকাউন্টের সাথে সিঙ্ক থাকবে।</p>
      <button className="btn" onClick={onSignIn}>সাইন ইন করো</button>
    </section>
  );
}

function SettingsPage({ musicOn, toggleMusic, muted, toggleMute, graphics, setGraphics }) {
  const [helpOpen, setHelpOpen] = useState(false);
  const chooseGraphics = (value) => {
    setGraphics(value);
  };
  return (
    <section className="page-section settings-page">
      <div className="setting-card"><div><b>ব্যাকগ্রাউন্ড মিউজিক</b><small>মেনু ও ম্যাচের মিউজিক</small></div><button className={`switch ${musicOn ? 'on' : ''}`} onClick={toggleMusic} aria-pressed={musicOn}>{musicOn ? 'চালু' : 'বন্ধ'}</button></div>
      <div className="setting-card"><div><b>সাউন্ড ইফেক্ট</b><small>ম্যাচের শব্দ</small></div><button className={`switch ${!muted ? 'on' : ''}`} onClick={toggleMute} aria-pressed={!muted}>{muted ? 'বন্ধ' : 'চালু'}</button></div>
      <div className="setting-card graphics-setting"><div><b>গ্রাফিক্স</b><small>ফোনে ভালো পারফরম্যান্সের জন্য Auto প্রস্তাবিত</small></div>
        <div className="seg"><button className={graphics === 'low' ? 'on' : ''} onClick={() => chooseGraphics('low')}>কম</button><button className={graphics === 'auto' ? 'on' : ''} onClick={() => chooseGraphics('auto')}>Auto</button><button className={graphics === 'high' ? 'on' : ''} onClick={() => chooseGraphics('high')}>উচ্চ</button></div>
      </div>
      <button className="setting-card setting-action" onClick={() => setHelpOpen((v) => !v)}><b>খেলার নিয়ম</b><span>{helpOpen ? 'বন্ধ করো' : 'দেখো'}</span></button>
      {helpOpen && <Help onClose={() => setHelpOpen(false)} />}
    </section>
  );
}

function Help({ onClose }) {
  return (
    <div className="modal" onClick={onClose}>
      <div className="card help" onClick={(e) => e.stopPropagation()}>
        <div className="drawer-head"><h3>কীভাবে খেলবে</h3><button className="icon" onClick={onClose}>✕</button></div>
        <h4>🏏 হ্যান্ড ক্রিকেট (Head-Tail)</h4>
        <p className="muted">টসে দুজনে ১–৬ এর একটা সংখ্যা দেখাও; যোগফল জোড় না বিজোড় তাতে টস। তারপর ব্যাটসম্যান যে সংখ্যা দেখাবে সেটাই রান — কিন্তু বোলারের সংখ্যার সাথে মিলে গেলে আউট! দ্বিতীয় ইনিংসে টার্গেট তাড়া করো।</p>
        <h4>✊ রক পেপার সিজার</h4>
        <p className="muted">মুঠো তালুতে তিনবার ঠুকে চাল দেখাও। রক সিজারকে, সিজার পেপারকে, পেপার রককে হারায়। যে আগে নির্দিষ্ট রাউন্ড জেতে, সে-ই চ্যাম্পিয়ন।</p>
        <h4>⌨️ কিবোর্ড</h4>
        <p className="muted">ক্রিকেটে 0–6, RPS-এ R / P / S চাপলেই চাল।</p>
      </div>
    </div>
  );
}

function HomeFallback() {
  return <div className="h-fallback" aria-hidden="true" />;
}

function Home({
  msg, setMsg, user, social, online, connected, isMobile, openAuth,
  google, logout, musicOn, toggleMusic, muted, toggleMute, page, navigate, unread, totalUnread, graphics, setGraphics,
  profileTarget, setProfileTarget, clanTarget, setClanTarget, dmTarget, setDmTarget, blockedIds,
}) {
  const [name, setName] = useState(saved('rh_name', ''));
  const [mode, setMode] = useState('cricket');
  const [format, setFormat] = useState('o2');
  const [wickets, setWicketsRaw] = useState(() => Number(saved('rh_wk', '1')) || 1);
  const setWickets = (w) => { setWicketsRaw(w); save('rh_wk', String(w)); };
  const [helpOpen, setHelpOpen] = useState(false);
  const urlCode = new URLSearchParams(window.location.search).get('room') ?? '';
  const [code, setCode] = useState(urlCode.toUpperCase());
  const demo = useDemoAnim(!isMobile);
  const shown = user?.username ?? name;
  const pending = social.incoming.length;
  const closeOverlay = () => {
    setProfileTarget(null);
    setClanTarget(null);
    setDmTarget(null);
    navigate('play');
  };

  const go = (ev, extra = {}) => {
    sfx.unlock();
    setMsg('');
    if (!user) save('rh_name', name);
    socket.emit(ev, { name: shown || 'প্লেয়ার', mode, format, wickets: mode === 'cricket' ? wickets : undefined, ...extra });
  };
  return (
    <div className="home2">
      {isMobile ? (
        <HomeFallback />
      ) : (
        <div className="h-scene" aria-hidden="true">
          <Suspense fallback={<HomeFallback />}>
            <HandsScene anim={demo} shift={-1.25} zoom={1.45} drift quality={graphics} />
          </Suspense>
        </div>
      )}
      <div className="h-shade" />
      <main className="h-left">
        <div className="home-heading">
          <p className="kick">হাতের খেলা · 3D মাল্টিপ্লেয়ার</p>
          <button className="home-logo-button" type="button" onClick={() => navigate('play')} aria-label="হোম">
            <h1 className="h-logo">রক<span>-</span>হেড</h1>
          </button>
          <span className="online"><i />{connected && online > 0 ? `${toBn(online)} জন অনলাইন (তুমি সহ)` : 'সার্ভার জাগছে…'}</span>
        </div>
        <div className="h-chips">
          {user ? (
            <div className="uchip">
              <span className="av on">{user.username[0].toUpperCase()}</span>
              <button className="user-chip-info" type="button" onClick={() => { setProfileTarget(null); navigate('profile'); }}>
                <span className="cn"><b>{user.username}</b><small>{statsLabel(user)}</small></span>
              </button>
              <button className="x" onClick={logout} title="লগআউট" aria-label="লগআউট">⎋</button>
            </div>
          ) : <button className="hchip g" onClick={openAuth}><span className="glogo">G</span> সাইন ইন</button>}
          <button className="hchip" onClick={() => navigate('friends')}>👥 বন্ধু <span className="chip-count">({toBn(social.friends.filter((friend) => friend.online).length)}/{toBn(social.friends.length)})</span>{(pending + totalUnread) > 0 && <i className="dot">{toBn(pending + totalUnread)}</i>}</button>
          <button className="hchip" onClick={() => { setClanTarget(null); navigate('clan'); }}>🛡 ক্লান</button>
          <button className="hchip" onClick={() => navigate('leaderboard')}>🏆 র‍্যাংক</button>
          {user && <button className="hchip" onClick={() => { setProfileTarget(null); navigate('profile'); }}>👤 প্রোফাইল</button>}
        </div>
        <section className="h-panel">
          {msg && <div className="alert">{msg}</div>}
          {!user ? (
            <label className="fld">
              <span>তোমার নাম</span>
              <input placeholder="তোমার নাম লেখো (২–১৬ অক্ষর)" maxLength={16} value={name} onChange={(e) => setName(e.target.value)} />
              <small>গেস্ট হিসেবে খেলছ · <button type="button" className="linkbtn inl" onClick={openAuth}>সাইন ইন করলে স্ট্যাটস সেভ হবে</button></small>
            </label>
          ) : <div className="who">খেলছ <b>{user.username}</b> হিসেবে · স্ট্যাটস সেভ হচ্ছে ✓</div>}
          <div className="modes">
            {['cricket', 'rps'].map((m) => (
              <button key={m} className={`mode ${mode === m ? 'on' : ''}`} onClick={() => { setMode(m); setFormat(defaultFormat(m)); }}>
                <span className="mi">{m === 'cricket' ? '🏏' : '✊'}</span>
                <b>{m === 'cricket' ? 'হ্যান্ড ক্রিকেট' : 'রক পেপার সিজার'}</b>
                <small>{m === 'cricket' ? 'Head-Tail · ব্যাট ও বল' : 'তালুতে ঠুকে রিভিল'}</small>
              </button>
            ))}
          </div>
          <label className="format-field"><span>ফরম্যাট</span><select value={format} onChange={(e) => setFormat(e.target.value)} aria-label="ফরম্যাট">
            {FORMATS[mode].map(([k, label]) => <option key={k} value={k}>{label}</option>)}
          </select></label>
          {mode === 'cricket' && <WicketPicker value={wickets} onChange={setWickets} />}
          <button className="cta" onClick={() => go('random')}>দ্রুত খেলো<small>অনলাইনের র‍্যান্ডম খেলোয়াড়ের সাথে · সাথে সাথে শুরু</small></button>
          <div className="divider"><span>অথবা</span></div>
          <div className="grid2">
            <button className="btn ghost2" onClick={() => go('create')}>👥 নতুন রুম বানাও</button>
            <button className="btn ghost2" onClick={() => go('bot')}>🤖 কম্পিউটারের সাথে</button>
          </div>
          <div className="join">
            <input placeholder="রুম কোড (যেমন AB12)" maxLength={4} value={code} onChange={(e) => setCode(e.target.value.toUpperCase())} />
            <button className="btn ghost2" disabled={code.length < 4} onClick={() => go('join', { code })}>যোগ দাও</button>
          </div>
          {!user && <div className="h-google"><GoogleButton onCredential={google} width={300} /></div>}
        </section>
      </main>
      <div className="h-tools">
        <button className={`icon ${musicOn ? 'lit' : ''}`} onClick={toggleMusic} title="মিউজিক" aria-label="মিউজিক"><GameIcon name="music" /></button>
        <button className="icon" onClick={toggleMute} title="সাউন্ড ইফেক্ট" aria-label="সাউন্ড ইফেক্ট"><GameIcon name={muted ? 'mute' : 'sound'} /></button>
        <button className="icon" onClick={() => navigate('settings')} title="সেটিংস" aria-label="সেটিংস"><GameIcon name="settings" /></button>
        <button className="icon" onClick={() => setHelpOpen(true)} title="সাহায্য" aria-label="সাহায্য">?</button>
      </div>
      <footer className="h-foot">© ২০২৬ Danial Hossain · হাতের 3D মডেল: WebXR generic-hand (MIT)</footer>
      {page === 'leaderboard' && <Suspense fallback={<div className="feature-loading"><div className="spinner" /><p>লিডারবোর্ড লোড হচ্ছে…</p></div>}>
        <Leaderboard overlay me={user} onClose={closeOverlay} onOpenProfile={(username) => { setProfileTarget(username); navigate('profile'); }} />
      </Suspense>}
      {page === 'profile' && (user ? (
        <Suspense fallback={<div className="modal"><div className="feature-loading"><div className="spinner" /><p>প্রোফাইল লোড হচ্ছে…</p></div></div>}>
          <ProfileModal username={profileTarget || user.username} me={user} social={social} blockedIds={blockedIds}
            onClose={closeOverlay}
            onOpenProfile={(username) => setProfileTarget(username)}
            onOpenClan={(id) => { setClanTarget(id); navigate('clan'); }}
            onOpenDm={(friend) => { setDmTarget(friend); navigate('friends'); }}
            onLogout={logout} />
        </Suspense>
      ) : <div className="modal" onClick={closeOverlay}><div onClick={(e) => e.stopPropagation()}><SignInPrompt onSignIn={openAuth} title="প্রোফাইল" /></div></div>)}
      {page === 'friends' && (user ? (
        <>
          <FriendsDrawer social={social} unread={unread} onClose={closeOverlay} canInvite={false}
            onOpenProfile={(username) => { setProfileTarget(username); navigate('profile'); }}
            onOpenDm={(friend) => setDmTarget(friend)} />
          {dmTarget && <div className="dm-overlay-wrap" onClick={() => setDmTarget(null)}>
            <div onClick={(e) => e.stopPropagation()}>
              <DmPanel friend={dmTarget} me={user} invite={null} onOpenProfile={(username) => { setProfileTarget(username); navigate('profile'); }} onClose={() => setDmTarget(null)} />
            </div>
          </div>}
        </>
      ) : <div className="modal" onClick={closeOverlay}><div onClick={(e) => e.stopPropagation()}><SignInPrompt onSignIn={openAuth} title="বন্ধুরা ও সরাসরি মেসেজ" /></div></div>)}
      {page === 'clan' && (user ? (
        <Suspense fallback={<div className="modal"><div className="feature-loading"><div className="spinner" /><p>ক্ল্যান লোড হচ্ছে…</p></div></div>}>
          <ClanView user={user} social={social} initialClanId={clanTarget} onClose={closeOverlay}
            onOpenAuth={openAuth} onOpenProfile={(username) => { setProfileTarget(username); navigate('profile'); }} />
        </Suspense>
      ) : <div className="modal" onClick={closeOverlay}><div onClick={(e) => e.stopPropagation()}><SignInPrompt onSignIn={openAuth} title="ক্ল্যান" /></div></div>)}
      {page === 'settings' && <div className="modal" onClick={closeOverlay}><section className="card settings-overlay" onClick={(e) => e.stopPropagation()}>
        <div className="drawer-head"><h3>সেটিংস</h3><button className="icon" onClick={closeOverlay} aria-label="বন্ধ">✕</button></div>
        <SettingsPage musicOn={musicOn} toggleMusic={toggleMusic} muted={muted} toggleMute={toggleMute} graphics={graphics} setGraphics={setGraphics} />
      </section></div>}
      {helpOpen && <Help onClose={() => setHelpOpen(false)} />}
    </div>
  );
}

function Lobby({ room, side, leave }) {
  const host = side === 0;
  const link = `${window.location.origin}/?room=${room.code}`;
  const [copied, setCopied] = useState(false);
  const copy = async () => {
    try { await navigator.clipboard.writeText(link); setCopied(true); setTimeout(() => setCopied(false), 1500); } catch { /* ignore */ }
  };
  const set = (p) => socket.emit('settings', { mode: room.mode, format: room.format, wickets: room.wickets, ...p });
  return (
    <div className="panel">
      <h2>রুম কোড</h2>
      <div className="code">{room.code}</div>
      <button className="btn ghost" onClick={copy}>{copied ? 'কপি হয়েছে ✓' : 'লিংক কপি করো'}</button>
      <div className="players">
        {[0, 1].map((i) => (
          <div key={i} className={`pl ${room.players[i] ? '' : 'empty'}`}>
            {room.players[i] ? `${room.players[i].name}${i === 0 ? ' (হোস্ট)' : ''}${i === side ? ' — তুমি' : ''}` : 'অপেক্ষা…'}
          </div>
        ))}
      </div>
      {host ? (
        <>
          <ModeFormat
            mode={room.mode} format={room.format}
            setMode={(m) => set({ mode: m, format: defaultFormat(m) })}
            setFormat={(f) => set({ format: f })}
            wickets={room.wickets} setWickets={(w) => set({ wickets: w })}
          />
          <button className="btn" disabled={room.players.length < 2} onClick={() => socket.emit('start')}>
            {room.players.length < 2 ? 'বন্ধুর জন্য অপেক্ষা…' : 'খেলা শুরু করো'}
          </button>
        </>
      ) : (
        <p className="muted">{MODE_NAMES[room.mode]} · {FORMATS[room.mode].find(([k]) => k === room.format)?.[1]}{room.mode === 'cricket' ? ` · ${wicketText(room.wickets)}` : ''}<br />হোস্ট শুরু করার অপেক্ষা…</p>
      )}
      <button className="btn ghost" onClick={leave}>বের হও</button>
    </div>
  );
}

// ---------------------------------------------------------------------------
function Scoreboard({ s, side, me, opp }) {
  if (s.mode === 'rps') {
    return (
      <div className="score">
        <div><b>{me}</b> {s.wins[side]}</div>
        <div className="mid">রাউন্ড {s.round} · {s.need} জিতলে ম্যাচ</div>
        <div>{s.wins[1 - side]} <b>{opp}</b></div>
      </div>
    );
  }
  const nameOf = (x) => (x === side ? me : opp);
  const batting = s.batter;
  return (
    <div className="score">
      <div>
        {s.batter === null ? (
          <b>টস</b>
        ) : (
          <>
            <b>{nameOf(batting)}</b> ব্যাট করছে<br />
            <span className="big">{s.runs}/{s.wickets}</span>{' '}
            <span className="muted">({oversText(s.balls)}{s.maxBalls ? `/${s.maxBalls / 6}` : ''} ওভার{(s.maxWickets ?? 1) > 1 ? ` · ${wicketText(s.maxWickets)}` : ''})</span>
          </>
        )}
      </div>
      <div className="mid">
        {s.batter === null ? 'কে ব্যাট করবে?' : s.innings === 1 ? 'ইনিংস ১' : (
          <>ইনিংস ২<br />টার্গেট {s.target}<br />
            {Math.max(0, s.target - s.runs)} রান লাগবে{s.maxBalls ? ` · ${s.maxBalls - s.balls} বল` : ''}{(s.maxWickets ?? 1) > 1 ? ` · ${(s.maxWickets ?? 1) - s.wickets} উইকেট বাকি` : ''}
          </>
        )}
      </div>
    </div>
  );
}

function GameHud({ g, side, me, opp, secs, left, pick, leave, muted, toggleMute }) {
  const s = g.shown;
  const turn = g.turn;
  const isRps = s.mode === 'rps';
  const picking = turn?.kind === 'pick';
  const calling = turn?.kind === 'call';
  const choosing = turn?.kind === 'choose';
  const iChoose = choosing && turn.chooser === side;
  const progress = turn ? Math.min(1, left / turn.ms) : 0;
  const isToss = s.mode === 'cricket' && s.batter === null;
  const buttons = isRps ? ['R', 'P', 'S'] : [0, 1, 2, 3, 4, 5, 6];

  return (
    <div className="hud">
      <div className="top">
        <button className="icon" onClick={leave} title="বের হও">✕</button>
        <Scoreboard s={s} side={side} me={me} opp={opp} />
        <button className="icon" onClick={toggleMute} title="সাউন্ড">{muted ? '🔇' : '🔊'}</button>
      </div>

      <div className="names">
        <span className={`tag me ${g.locked[side] ? 'ready' : ''}`}>{me}{g.locked[side] ? ' ✓' : ''}</span>
        <span className={`tag op ${g.locked[1 - side] ? 'ready' : ''}`}>{opp}{g.locked[1 - side] ? ' ✓' : ''}</span>
      </div>

      {picking && (
        <div className="timer">
          <div className="num">{secs || ''}</div>
          <div className="bar"><i style={{ width: `${progress * 100}%` }} /></div>
          <div className="hint">{g.myPick !== null ? 'বেছে নিয়েছ — অপেক্ষা…' : isToss ? 'টসের জন্য ১–৬ বেছে নাও (জোড় = Tail, বিজোড় = Head)' : isRps ? 'রক, পেপার বা সিজার বেছে নাও' : 'নাম্বার বেছে নাও'}</div>
        </div>
      )}

      {isToss && s.phase === 'toss' && !g.toss && !picking && !calling && !g.banner && <div className="banner info">টস…</div>}
      {isToss && g.toss && (
        <div className="banner info toss">
          {g.toss.done ? (
            <>যোগফল {g.toss.sum} → <b>{g.toss.result === 'head' ? 'HEAD' : 'TAIL'}</b><br />
              {g.toss.winner === side ? 'টস জিতেছ!' : `${opp} টস জিতেছে`}<br />
              <small>তোমার: {((side === 0) === ((s.hostCall ?? 'head') === 'head')) ? 'Head' : 'Tail'}</small></>
          ) : (
            <>{g.toss.n}: <b>{g.toss.n % 2 === 1 ? 'Head' : 'Tail'}</b></>
          )}
        </div>
      )}

      {calling && (
        <div className="banner choose">
          <div>টস: আগে যে বেছে নেবে সে পাবে, অন্যজন উল্টোটা</div>
          <div className="grid2">
            <button className="btn" onClick={() => socket.emit('call', 'head')}>🪙 Head</button>
            <button className="btn alt" onClick={() => socket.emit('call', 'tail')}>🪙 Tail</button>
          </div>
          <small>{secs}s</small>
        </div>
      )}

      {choosing && (
        <div className="banner choose">
          {iChoose ? (
            <>
              <div>টস জিতেছ! কী করবে?</div>
              <div className="grid2">
                <button className="btn" onClick={() => socket.emit('choose', 'bat')}>🏏 ব্যাট</button>
                <button className="btn alt" onClick={() => socket.emit('choose', 'bowl')}>⚾ বল</button>
              </div>
              <small>{secs}s</small>
            </>
          ) : <div>{opp} বেছে নিচ্ছে… ({secs}s)</div>}
        </div>
      )}

      {g.banner && !g.over && (
        <div className={`banner ${g.banner.kind}`}>
          {g.banner.text}
          {g.banner.callInfo && <small>{g.banner.callInfo}</small>}
          {g.banner.picks && (
            <small>
              {isRps
                ? ` ${RPS_ICON[g.banner.picks[side]]} ${RPS_NAME[g.banner.picks[side]]} বনাম ${RPS_ICON[g.banner.picks[1 - side]]} ${RPS_NAME[g.banner.picks[1 - side]]}`
                : ` (ব্যাটার ${g.banner.picks[g.banner.batter]} · বোলার ${g.banner.picks[1 - g.banner.batter]})`}
            </small>
          )}
        </div>
      )}

      {g.over && <Over g={g} side={side} me={me} opp={opp} leave={leave} />}

      {!g.over && (
        <div className={`pad ${isRps ? 'rps' : ''}`}>
          {buttons.map((b) => (
            <button
              key={b}
              className={`key ${g.myPick === b ? 'sel' : ''}`}
              disabled={!picking || g.myPick !== null || (!isRps && isToss && b === 0)}
              onClick={() => pick(b)}
            >
              {isRps ? <><span>{RPS_ICON[b]}</span><small>{RPS_NAME[b]}</small></> : b}
            </button>
          ))}
        </div>
      )}
    </div>
  );
}

function Over({ g, side, me, opp, leave }) {
  const w = g.over.winner;
  const title = w === 'tie' ? 'ম্যাচ ড্র!' : w === side ? '🏆 তুমি জিতেছ!' : `${opp} জিতেছে`;
  const voted = g.rematch.includes(side);
  const s = g.shown;
  return (
    <div className="modal">
      <div className="card">
        <h2>{title}</h2>
        {s.mode === 'cricket' ? (
          <p className="muted">ইনিংস ১: {s.scores[0]} · ইনিংস ২: {s.scores[1]}</p>
        ) : (
          <p className="muted">{me} {s.wins[side]} — {s.wins[1 - side]} {opp}</p>
        )}
        {g.matchResult && (
          <div className={`match-trophies ${g.matchResult.rankBefore?.id !== g.matchResult.rankAfter?.id ? 'rank-change' : ''}`}>
            <div className="match-trophy-top">
              <span className={`match-delta ${g.matchResult.delta > 0 ? 'positive' : g.matchResult.delta < 0 ? 'negative' : ''}`}>
                {g.matchResult.delta > 0 ? '+' : ''}{toBn(g.matchResult.delta)} 🏆
              </span>
              <span>মোট {toBn(g.matchResult.newTrophies)} 🏆</span>
            </div>
            <div className="match-ranks">
              {g.matchResult.rankBefore && <RankBadge tier={g.matchResult.rankBefore} trophies={g.matchResult.oldTrophies} size="md" showLabel bangla />}
              <span aria-hidden="true">→</span>
              {g.matchResult.rankAfter && <RankBadge tier={g.matchResult.rankAfter} trophies={g.matchResult.newTrophies} size="md" showLabel bangla />}
            </div>
            {g.matchResult.rankBefore?.id !== g.matchResult.rankAfter?.id && (
              <b className="rank-announcement">{g.matchResult.newTrophies > g.matchResult.oldTrophies ? 'র‍্যাংক আপ!' : 'র‍্যাংক ডাউন'}</b>
            )}
            {g.matchResult.breakdown?.length > 0 && (
              <div className="match-breakdown">
                {g.matchResult.breakdown.map((part, i) => <div key={`${part.label}-${i}`}><span>{part.label}</span><b>{part.value}</b></div>)}
              </div>
            )}
          </div>
        )}
        <button className="btn" disabled={voted} onClick={() => socket.emit('rematch')}>
          {voted ? 'প্রতিপক্ষের অপেক্ষা…' : '🔁 আবার খেলো'}
        </button>
        <button className="btn ghost" onClick={leave}>হোমে যাও</button>
      </div>
    </div>
  );
}
