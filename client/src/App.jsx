import { useCallback, useEffect, useRef, useState } from 'react';
import HandsScene from './Hands.jsx';
import { socket } from './net.js';
import { sfx } from './sound.js';
import { music } from './music.js';
import { AuthModal, FriendsDrawer, Toasts, useSocial } from './social.jsx';

const CRICKET_FORMATS = [
  ['o1', '১ ওভার (৬ বল)'],
  ['o2', '২ ওভার (১২ বল)'],
  ['o5', '৫ ওভার (৩০ বল)'],
  ['unl', 'আনলিমিটেড (১ উইকেট)'],
];
const RPS_FORMATS = [
  ['b3', 'বেস্ট অফ ৩'],
  ['b5', 'বেস্ট অফ ৫'],
];
const FORMATS = { cricket: CRICKET_FORMATS, rps: RPS_FORMATS };
const MODE_NAMES = { cricket: 'হ্যান্ড ক্রিকেট (Head-Tail)', rps: 'রক পেপার সিজার' };
const RPS_ICON = { R: '✊', P: '✋', S: '✌️' };
const RPS_NAME = { R: 'রক', P: 'পেপার', S: 'সিজার' };

const saved = (k, d) => { try { return localStorage.getItem(k) ?? d; } catch { return d; } };
const save = (k, v) => { try { localStorage.setItem(k, v); } catch { /* ignore */ } };

const defaultFormat = (mode) => (mode === 'rps' ? 'b3' : 'o2');
const oversText = (balls) => `${Math.floor(balls / 6)}.${balls % 6}`;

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
  const [g, setG] = useState(null);
  const [muted, setMuted] = useState(false);
  const [musicOn, setMusicOn] = useState(saved('rh_music', '1') === '1');
  const [authOpen, setAuthOpen] = useState(false);
  const [friendsOpen, setFriendsOpen] = useState(false);
  const soc = useSocial();

  const sideRef = useRef(0);
  const animRef = useRef({ mode: 'idle' });
  const timers = useRef([]);
  const lastTick = useRef(0);

  const later = useCallback((ms, fn) => {
    const t = setTimeout(fn, ms);
    timers.current.push(t);
  }, []);
  const clearLater = useCallback(() => { timers.current.forEach(clearTimeout); timers.current = []; }, []);

  const toHome = useCallback((text = '') => {
    clearLater();
    animRef.current = { mode: 'idle' };
    setG(null); setRoom(null); setScreen('home'); setMsg(text);
  }, [clearLater]);

  // ---------------- socket wiring ----------------
  useEffect(() => {
    const on = (ev, fn) => socket.on(ev, fn);
    const upd = (p) => setG((s) => (s ? { ...s, ...p } : s));

    on('connect', () => setConnected(true));
    on('disconnect', () => setConnected(false));
    on('err', (t) => { setMsg(t); setScreen((s) => (s === 'search' ? 'home' : s)); });
    on('searching', () => setScreen('search'));
    on('joined', (d) => { setRoom(d); setSide(d.side); sideRef.current = d.side; setScreen('lobby'); });
    on('room', (d) => setRoom(d));
    on('started', (d) => {
      clearLater();
      animRef.current = { mode: 'idle', gmode: d.state?.mode };
      setRoom(d);
      setG({ shown: d.state, turn: null, locked: [false, false], myPick: null, banner: null, toss: null, over: null, rematch: [] });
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
    return () => ['connect', 'disconnect', 'err', 'searching', 'joined', 'room', 'started', 'turn', 'locked', 'chosen', 'reveal', 'over', 'rematchVote', 'opponentLeft']
      .forEach((e) => socket.off(e));
  }, [later, clearLater, toHome]);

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
      {!connected && <div className="toast">সার্ভারের সাথে সংযোগ হচ্ছে…</div>}
      {screen === 'game' && g && (
        <>
          <div className="scene">
            <HandsScene anim={animRef} onImpact={(kind) => (kind === 'pump' ? sfx.click() : sfx.thud())} />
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
      {authOpen && <AuthModal onClose={() => setAuthOpen(false)} submit={soc.submit} error={soc.authError} busy={soc.busy} />}
      {friendsOpen && soc.user && <FriendsDrawer social={soc.social} onClose={() => setFriendsOpen(false)} canInvite={screen === 'lobby'} />}
      {screen !== 'game' && (
        <TopBar
          user={soc.user} social={soc.social} muted={muted} toggleMute={toggleMute} musicOn={musicOn} toggleMusic={toggleMusic}
          openAuth={() => { soc.setAuthError(''); setAuthOpen(true); }} openFriends={() => setFriendsOpen(true)} logout={soc.logout}
        />
      )}
      {screen === 'home' && <Home msg={msg} setMsg={setMsg} user={soc.user} openAuth={() => setAuthOpen(true)} />}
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
function ModeFormat({ mode, format, setMode, setFormat }) {
  return (
    <>
      <div className="seg">
        {['cricket', 'rps'].map((m) => (
          <button key={m} className={mode === m ? 'on' : ''} onClick={() => { setMode(m); setFormat(defaultFormat(m)); }}>
            {MODE_NAMES[m]}
          </button>
        ))}
      </div>
      <select value={format} onChange={(e) => setFormat(e.target.value)}>
        {FORMATS[mode].map(([k, label]) => <option key={k} value={k}>{label}</option>)}
      </select>
    </>
  );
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
            <div className="chip" title={`${user.wins ?? 0} জয় / ${user.games ?? 0} ম্যাচ`}>
              <span className="av on">{user.username[0].toUpperCase()}</span>
              <span className="cn"><b>{user.username}</b><small>{user.wins ?? 0} জয় · {user.games ?? 0} ম্যাচ</small></span>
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

const FLOATERS = ['✊', '✋', '✌️', '🏏', '🪙', '✊', '✋', '✌️'];

function Home({ msg, setMsg, user, openAuth }) {
  const [name, setName] = useState(saved('rh_name', ''));
  const [mode, setMode] = useState('cricket');
  const [format, setFormat] = useState('o2');
  const urlCode = new URLSearchParams(window.location.search).get('room') ?? '';
  const [code, setCode] = useState(urlCode.toUpperCase());
  const shown = user?.username ?? name;

  const go = (ev, extra = {}) => {
    sfx.unlock();
    setMsg('');
    if (!user) save('rh_name', name);
    socket.emit(ev, { name: shown || 'প্লেয়ার', mode, format, ...extra });
  };

  return (
    <div className="home">
      <div className="bg" aria-hidden="true">
        {FLOATERS.map((f, i) => <span key={i} className={`fl f${i}`}>{f}</span>)}
      </div>
      <div className="hero">
        <div className="logo">Rock<span>-</span>Head</div>
        <div className="tag3d">3D · মাল্টিপ্লেয়ার</div>
        <p className="lead">হ্যান্ড ক্রিকেট আর রক-পেপার-সিজার — বন্ধু, র‍্যান্ডম প্লেয়ার বা কম্পিউটারের সাথে, সরাসরি ব্রাউজারে।</p>
      </div>
      <div className="glass">
        {msg && <div className="alert">{msg}</div>}
        {!user && (
          <input placeholder="তোমার নাম (গেস্ট)" maxLength={16} value={name} onChange={(e) => setName(e.target.value)} />
        )}
        {user && <div className="who">খেলছ: <b>{user.username}</b></div>}
        <div className="modes">
          {['cricket', 'rps'].map((m) => (
            <button key={m} className={`mode ${mode === m ? 'on' : ''}`} onClick={() => { setMode(m); setFormat(defaultFormat(m)); }}>
              <span className="mi">{m === 'cricket' ? '🏏' : '✊'}</span>
              <b>{m === 'cricket' ? 'হ্যান্ড ক্রিকেট' : 'রক পেপার সিজার'}</b>
              <small>{m === 'cricket' ? 'Head-Tail · ব্যাট ও বল' : 'শেক করে রিভিল'}</small>
            </button>
          ))}
        </div>
        <select value={format} onChange={(e) => setFormat(e.target.value)}>
          {FORMATS[mode].map(([k, label]) => <option key={k} value={k}>{label}</option>)}
        </select>
        <div className="grid2">
          <button className="btn" onClick={() => go('create')}>👥 বন্ধুর সাথে</button>
          <button className="btn" onClick={() => go('random')}>🌍 র‍্যান্ডম</button>
        </div>
        <button className="btn alt" onClick={() => go('bot')}>🤖 কম্পিউটারের সাথে খেলো</button>
        <div className="join">
          <input placeholder="রুম কোড" maxLength={4} value={code} onChange={(e) => setCode(e.target.value.toUpperCase())} />
          <button className="btn ghost" disabled={code.length < 4} onClick={() => go('join', { code })}>যোগ দাও</button>
        </div>
        {!user && <button className="linkbtn" onClick={openAuth}>অ্যাকাউন্ট খুলে বন্ধু যোগ করো ও স্ট্যাটস সেভ করো →</button>}
      </div>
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
  const set = (p) => socket.emit('settings', { mode: room.mode, format: room.format, ...p });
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
          />
          <button className="btn" disabled={room.players.length < 2} onClick={() => socket.emit('start')}>
            {room.players.length < 2 ? 'বন্ধুর জন্য অপেক্ষা…' : 'খেলা শুরু করো'}
          </button>
        </>
      ) : (
        <p className="muted">{MODE_NAMES[room.mode]} · {FORMATS[room.mode].find(([k]) => k === room.format)?.[1]}<br />হোস্ট শুরু করার অপেক্ষা…</p>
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
            <span className="muted">({oversText(s.balls)}{s.maxBalls ? `/${s.maxBalls / 6}` : ''} ওভার)</span>
          </>
        )}
      </div>
      <div className="mid">
        {s.batter === null ? 'কে ব্যাট করবে?' : s.innings === 1 ? 'ইনিংস ১' : (
          <>ইনিংস ২<br />টার্গেট {s.target}<br />
            {Math.max(0, s.target - s.runs)} রান লাগবে{s.maxBalls ? ` · ${s.maxBalls - s.balls} বল` : ''}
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

      {isToss && s.phase === 'toss' && !g.toss && !picking && <div className="banner info">টস…</div>}
      {isToss && g.toss && (
        <div className="banner info toss">
          {g.toss.done ? (
            <>যোগফল {g.toss.sum} → <b>{g.toss.result === 'head' ? 'HEAD' : 'TAIL'}</b><br />
              {g.toss.winner === side ? 'টস জিতেছ!' : `${opp} টস জিতেছে`}<br />
              <small>হোস্ট = Head, অতিথি = Tail</small></>
          ) : (
            <>{g.toss.n}: <b>{g.toss.n % 2 === 1 ? 'Head' : 'Tail'}</b></>
          )}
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
        <button className="btn" disabled={voted} onClick={() => socket.emit('rematch')}>
          {voted ? 'প্রতিপক্ষের অপেক্ষা…' : '🔁 আবার খেলো'}
        </button>
        <button className="btn ghost" onClick={leave}>হোমে যাও</button>
      </div>
    </div>
  );
}
