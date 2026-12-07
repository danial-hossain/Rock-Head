import { Match, defaultFormat, validFormat } from './game.js';

export const PICK_MS = 3000;
export const CHOOSE_MS = 10000;
export const CALL_MS = 8000;
const REVEAL_MS = { toss: 6200, other: 3800 };
const CODE_CHARS = 'ABCDEFGHJKLMNPQRSTUVWXYZ'; // no I / O
const rnd = (n) => Math.floor(Math.random() * n);

export const cleanName = (n, fallback = 'প্লেয়ার') => {
  const s = String(n ?? '').replace(/[<>]/g, '').trim().slice(0, 16);
  return s || fallback;
};

export class Room {
  constructor(io, code, { mode = 'cricket', format, onClose, hooks } = {}) {
    this.io = io;
    this.code = code;
    this.mode = mode === 'rps' ? 'rps' : 'cricket';
    this.format = validFormat(this.mode, format) ? format : defaultFormat(this.mode);
    this.players = []; // { socket|null, name, bot }
    this.status = 'lobby'; // lobby | playing
    this.match = null;
    this.timers = new Set();
    this.rematch = new Set();
    this.onClose = onClose;
    this.hooks = hooks;
    this.closed = false;
  }

  // ---------- helpers ----------
  later(ms, fn) {
    const t = setTimeout(() => { this.timers.delete(t); if (!this.closed) fn(); }, ms);
    this.timers.add(t);
    return t;
  }
  clearTimers() { for (const t of this.timers) clearTimeout(t); this.timers.clear(); this.turnTimer = null; }
  emit(ev, payload) { this.io.to(this.code).emit(ev, payload); }
  sideOf(socket) { return this.players.findIndex((p) => p.socket === socket); }
  get full() { return this.players.length === 2; }
  roomInfo() {
    return {
      code: this.code, mode: this.mode, format: this.format, status: this.status,
      players: this.players.map((p, i) => ({ side: i, name: p.name, bot: !!p.bot })),
    };
  }
  broadcastInfo() { this.emit('room', this.roomInfo()); }

  // ---------- membership ----------
  addHuman(socket, name) {
    if (this.full || this.status !== 'lobby') return false;
    this.players.push({ socket, name: socket.data.user?.username ?? cleanName(name), bot: false });
    socket.join(this.code);
    socket.data.room = this;
    socket.emit('joined', { ...this.roomInfo(), side: this.players.length - 1 });
    this.broadcastInfo();
    return true;
  }
  addBot() {
    this.players.push({ socket: null, name: 'কম্পিউটার', bot: true });
    this.broadcastInfo();
  }
  setSettings(socket, { mode, format }) {
    if (this.sideOf(socket) !== 0 || this.status !== 'lobby') return;
    if (mode === 'rps' || mode === 'cricket') this.mode = mode;
    this.format = validFormat(this.mode, format) ? format : defaultFormat(this.mode);
    this.broadcastInfo();
  }
  leave(socket) {
    const side = this.sideOf(socket);
    if (side < 0) return;
    socket.leave(this.code);
    socket.data.room = null;
    const other = this.players[1 - side];
    if (other && !other.bot) other.socket.emit('opponentLeft');
    this.close();
  }
  close() {
    if (this.closed) return;
    this.closed = true;
    this.clearTimers();
    for (const p of this.players) if (p.socket) { p.socket.leave(this.code); p.socket.data.room = null; }
    this.onClose?.(this);
  }

  // ---------- match flow ----------
  start(socket) {
    if (this.status !== 'lobby' || !this.full) return;
    if (socket && this.sideOf(socket) !== 0) return;
    this.begin();
  }
  begin() {
    this.status = 'playing';
    this.rematch.clear();
    this.match = new Match({ mode: this.mode, format: this.format });
    this.called = false;
    this.emit('started', { ...this.roomInfo(), state: this.match.snapshot() });
    this.later(900, () => this.beginTurn());
  }

  beginTurn() {
    const m = this.match;
    if (m.phase === 'over') return;
    const kind = m.phase === 'tosschoice' ? 'choose' : (m.mode === 'cricket' && m.phase === 'toss' && !this.called) ? 'call' : 'pick';
    const ms = kind === 'choose' ? CHOOSE_MS : kind === 'call' ? CALL_MS : PICK_MS;
    this.deadline = Date.now() + ms;
    this.emit('turn', { kind, phase: m.phase, ms, state: m.snapshot(), chooser: m.chooser });
    this.turnTimer = this.later(ms, () => (kind === 'choose' ? this.autoChoose() : kind === 'call' ? this.doCall(rnd(2), Math.random() < 0.5 ? 'head' : 'tail') : this.resolveTurn()));
    // bots act after a short human-like delay
    this.players.forEach((p, side) => {
      if (!p.bot) return;
      this.later(kind === 'call' ? 3000 + rnd(2000) : 350 + rnd(900), () => {
        if (kind === 'call') this.doCall(side, Math.random() < 0.5 ? 'head' : 'tail');
        else if (kind === 'choose') { if (m.chooser === side) this.doChoose(side, Math.random() < 0.5 ? 'bat' : 'bowl'); }
        else this.doPick(side, m.randomPick());
      });
    });
  }

  doPick(side, value) {
    const m = this.match;
    if (this.status !== 'playing' || !m || m.phase === 'tosschoice' || m.phase === 'over' || (m.mode === 'cricket' && m.phase === 'toss' && !this.called)) return;
    if (!m.lock(side, value)) return;
    this.emit('locked', { side });
    if (m.bothLocked()) { clearTimeout(this.turnTimer); this.timers.delete(this.turnTimer); this.later(250, () => this.resolveTurn()); }
  }

  doCall(side, what) {
    const m = this.match;
    if (this.status !== 'playing' || !m || this.called || !m.call(side, what)) return;
    this.called = true;
    clearTimeout(this.turnTimer);
    this.timers.delete(this.turnTimer);
    this.emit('called', { by: side, call: what, state: m.snapshot() });
    this.later(1000, () => this.beginTurn());
  }

  doChoose(side, what) {
    const m = this.match;
    if (!m || !m.choose(side, what)) return;
    clearTimeout(this.turnTimer);
    this.timers.delete(this.turnTimer);
    this.emit('chosen', { side, what, state: m.snapshot() });
    this.later(1200, () => this.beginTurn());
  }
  autoChoose() {
    const m = this.match;
    if (m?.phase === 'tosschoice') this.doChoose(m.chooser, Math.random() < 0.5 ? 'bat' : 'bowl');
  }

  resolveTurn() {
    const m = this.match;
    if (this.status !== 'playing' || !m || m.phase === 'tosschoice' || m.phase === 'over' || (m.mode === 'cricket' && m.phase === 'toss' && !this.called)) return;
    if (this.resolving) return;
    this.resolving = true;
    m.autoFill();
    const result = m.resolve();
    const state = m.snapshot();
    this.emit('reveal', { result, state });
    const wait = result.type === 'toss' ? REVEAL_MS.toss : REVEAL_MS.other;
    this.later(wait, () => {
      this.resolving = false;
      if (m.phase === 'over') {
        this.status = 'ended';
        this.emit('over', { state, winner: m.winner });
        Promise.resolve(this.hooks?.onMatchOver?.(this, m.winner)).catch((e) => console.error('onMatchOver', e));
      } else this.beginTurn();
    });
  }

  voteRematch(socket) {
    if (this.status !== 'ended') return;
    const side = this.sideOf(socket);
    if (side < 0) return;
    this.rematch.add(side);
    this.players.forEach((p, i) => { if (p.bot) this.rematch.add(i); });
    this.emit('rematchVote', { sides: [...this.rematch] });
    if (this.rematch.size === 2) { this.status = 'lobby'; this.begin(); }
  }
}

export class Lobby {
  constructor(io, hooks) {
    this.io = io;
    this.hooks = hooks;
    this.rooms = new Map();
    this.queues = new Map(); // "mode:format" -> [{socket,name}]
  }
  newCode() {
    for (;;) {
      const c = Array.from({ length: 4 }, () => CODE_CHARS[rnd(CODE_CHARS.length)]).join('');
      if (!this.rooms.has(c)) return c;
    }
  }
  createRoom(opts) {
    const room = new Room(this.io, this.newCode(), { ...opts, hooks: this.hooks, onClose: (r) => this.rooms.delete(r.code) });
    this.rooms.set(room.code, room);
    return room;
  }
  create(socket, { name, mode, format }) {
    this.detach(socket);
    this.createRoom({ mode, format }).addHuman(socket, name);
  }
  join(socket, { name, code }) {
    this.detach(socket);
    const room = this.rooms.get(String(code ?? '').toUpperCase().trim());
    if (!room) return socket.emit('err', 'রুম পাওয়া যায়নি');
    if (room.full || room.status !== 'lobby') return socket.emit('err', 'রুম ভর্তি বা খেলা চলছে');
    room.addHuman(socket, name);
  }
  bot(socket, { name, mode, format }) {
    this.detach(socket);
    const room = this.createRoom({ mode, format });
    room.addHuman(socket, name);
    room.addBot();
    room.begin();
  }
  random(socket, { name, mode, format }) {
    this.detach(socket);
    mode = mode === 'rps' ? 'rps' : 'cricket';
    format = validFormat(mode, format) ? format : defaultFormat(mode);
    const key = `${mode}:${format}`;
    const q = (this.queues.get(key) ?? []).filter((e) => e.socket.connected);
    if (q.length) {
      const other = q.shift();
      this.queues.set(key, q);
      other.socket.data.queueKey = null;
      const room = this.createRoom({ mode, format });
      room.addHuman(other.socket, other.name);
      room.addHuman(socket, name);
      room.begin();
    } else {
      q.push({ socket, name });
      this.queues.set(key, q);
      socket.data.queueKey = key;
      socket.emit('searching');
    }
  }
  dequeue(socket) {
    const key = socket.data.queueKey;
    if (!key) return;
    this.queues.set(key, (this.queues.get(key) ?? []).filter((e) => e.socket !== socket));
    socket.data.queueKey = null;
  }
  detach(socket) {
    this.dequeue(socket);
    socket.data.room?.leave(socket);
  }
}
