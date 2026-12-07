import express from 'express';
import http from 'node:http';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { existsSync } from 'node:fs';
import { Server } from 'socket.io';
import './env.js';
import { databaseUrl } from './env.js';
import { Lobby } from './room.js';
import { createStore } from './store.js';
import { Social } from './social.js';
import { RANK_TIERS, MIN_CLAN_CREATE_TROPHIES, rankOf } from './rank.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const app = express();
const server = http.createServer(app);
const io = new Server(server, { cors: { origin: '*' } });
const store = await createStore(databaseUrl());
console.log(`Data store: ${store.kind}`);
const social = new Social(io, store);
const lobby = new Lobby(io, { onMatchOver: (room, winner, meta) => social.onMatchOver(room, winner, meta) });

// Google sign-in (ID token from Google Identity Services, verified here)
const googleClientId = (process.env.GOOGLE_CLIENT_ID || '').trim();
if (googleClientId) {
  const { OAuth2Client } = await import('google-auth-library');
  const gc = new OAuth2Client(googleClientId);
  social.verifyGoogle = async (idToken) => {
    const t = await gc.verifyIdToken({ idToken, audience: googleClientId });
    const p = t.getPayload();
    if (!p || p.email_verified === false) throw new Error('unverified');
    return p;
  };
}
console.log(`Google sign-in: ${googleClientId ? 'on' : 'off'}`);

// Simple per-IP rate limiter for public profile/history/clan APIs
const apiHits = new Map();
function apiRateLimit(maxPerMin = 60) {
  return (req, res, next) => {
    const ip = req.ip || req.socket?.remoteAddress || 'unknown';
    const now = Date.now();
    let arr = apiHits.get(ip);
    if (!arr) { arr = []; apiHits.set(ip, arr); }
    while (arr.length && now - arr[0] > 60000) arr.shift();
    if (arr.length >= maxPerMin) return res.status(429).json({ error: 'rate_limited' });
    arr.push(now);
    next();
  };
}

app.get('/healthz', (_req, res) => res.json({ ok: true, store: store.kind }));
app.get('/api/config', (_req, res) => res.json({
  googleClientId: googleClientId || null,
  ranks: RANK_TIERS,
  minClanTrophies: MIN_CLAN_CREATE_TROPHIES,
}));

app.get('/api/leaderboard', async (req, res) => {
  const mode = req.query.mode === 'rps' ? 'rps' : 'cricket';
  const limit = Math.max(1, Math.min(50, Number(req.query.limit) || 50));
  const offset = Math.max(0, Number(req.query.offset) || 0);
  const userId = req.query.userId ? Number(req.query.userId) : null;
  try {
    const rows = await store.topPlayers(mode, limit + 1, offset);
    const hasMore = rows.length > limit;
    const players = (hasMore ? rows.slice(0, limit) : rows).map((p) => ({
      id: p.id,
      username: p.username,
      trophies: p.trophies,
      rank: p.rank,
      tier: rankOf(p.trophies),
      clan: p.clan,
    }));
    const myRank = userId ? await store.playerRank(userId, mode) : null;
    res.json({ mode, players, hasMore, myRank });
  } catch {
    res.status(500).json({ mode, players: [], hasMore: false, myRank: null });
  }
});

app.get('/api/profile/:username', apiRateLimit(80), async (req, res) => {
  try {
    const u = await store.getProfileByUsername(req.params.username);
    if (!u) return res.status(404).json({ error: 'not_found' });
    const [rkC, rkR] = await Promise.all([
      store.playerRank(u.id, 'cricket'),
      store.playerRank(u.id, 'rps'),
    ]);
    res.json({
      profile: {
        ...u,
        online: social.isOnline(u.id),
        rankCricket: rkC?.rank ?? null,
        rankRps: rkR?.rank ?? null,
        tierCricket: rankOf(u.trophies_cricket),
        tierRps: rankOf(u.trophies_rps),
      },
    });
  } catch {
    res.status(500).json({ error: 'server_error' });
  }
});

app.get('/api/history/:username', apiRateLimit(80), async (req, res) => {
  const limit = Math.max(1, Math.min(50, Number(req.query.limit) || 20));
  try {
    const history = await store.getMatchHistory(req.params.username, limit);
    res.json({ history });
  } catch {
    res.status(500).json({ history: [] });
  }
});

app.get('/api/clans', apiRateLimit(80), async (req, res) => {
  try {
    const clans = await store.searchClans({
      query: String(req.query.q ?? ''),
      openOnly: req.query.open === '1',
      maxMinTrophies: req.query.maxMin !== undefined && req.query.maxMin !== '' ? Number(req.query.maxMin) : null,
      limit: 30,
    });
    res.json({ clans });
  } catch {
    res.status(500).json({ clans: [] });
  }
});

// players online now, pushed to everyone (at most once a second)
let onlineTimer = null;
const pushOnline = () => {
  if (onlineTimer) return;
  onlineTimer = setTimeout(() => { onlineTimer = null; io.emit('online', io.engine.clientsCount); }, 1000);
};
const dist = path.join(__dirname, '..', 'client', 'dist');
if (existsSync(dist)) {
  app.use(express.static(dist));
  app.get('*', (_req, res) => res.sendFile(path.join(dist, 'index.html')));
}

io.on('connection', (socket) => {
  const room = () => socket.data.room;
  social.attach(socket);
  socket.emit('online', io.engine.clientsCount);
  pushOnline();
  socket.on('disconnect', pushOnline);
  socket.on('create', (d = {}) => lobby.create(socket, { ...d, clanBattle: false }));
  socket.on('join', (d = {}) => lobby.join(socket, d));
  socket.on('bot', (d = {}) => lobby.bot(socket, d));
  socket.on('random', (d = {}) => lobby.random(socket, d));
  socket.on('cancelRandom', () => lobby.dequeue(socket));
  socket.on('settings', (d = {}) => room()?.setSettings(socket, d));
  socket.on('start', () => room()?.start(socket));
  socket.on('call', (v) => { const r = room(); if (r) r.doCall(r.sideOf(socket), v); });
  socket.on('pick', (value) => { const r = room(); if (r) r.doPick(r.sideOf(socket), value); });
  socket.on('choose', (what) => { const r = room(); if (r) r.doChoose(r.sideOf(socket), what); });
  socket.on('rematch', () => room()?.voteRematch(socket));
  socket.on('leave', () => lobby.detach(socket));
  socket.on('disconnect', () => lobby.detach(socket));
  socket.on('clan:battle', async (d = {}) => {
    const me = socket.data.user;
    if (!me) return social.notice(socket, 'আগে লগইন করো', 'warn');
    const targetId = Number(d.targetId);
    const myClan = await store.getUserClan(me.id);
    const otherClan = await store.getUserClan(targetId);
    if (!myClan || !otherClan || myClan.id !== otherClan.id) {
      return social.notice(socket, 'সে তোমার ক্ল্যানের সদস্য নয়', 'warn');
    }
    if (!social.isOnline(targetId)) return social.notice(socket, 'খেলোয়াড় এখন অনলাইনে নেই', 'warn');
    lobby.create(socket, { name: me.username, mode: d.mode, format: d.format, wickets: d.wickets, clanBattle: true });
    await social.invite(socket, { id: targetId, clanBattle: true });
  });
  socket.on('sync', () => {
    const r = room();
    if (!r) return socket.emit('synced', { inRoom: false });
    socket.emit('synced', { inRoom: true, room: r.roomInfo(), side: r.sideOf(socket), state: r.match?.snapshot() ?? null });
  });
});

const PORT = process.env.PORT || 3001;
server.listen(PORT, () => console.log(`Rock-Head server on :${PORT}`));
