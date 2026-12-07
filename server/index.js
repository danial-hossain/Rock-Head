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

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const app = express();
const server = http.createServer(app);
const io = new Server(server, { cors: { origin: '*' } });
const store = await createStore(databaseUrl());
console.log(`Data store: ${store.kind}`);
const social = new Social(io, store);
const lobby = new Lobby(io, { onMatchOver: (room, winner) => social.onMatchOver(room, winner) });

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

app.get('/healthz', (_req, res) => res.json({ ok: true, store: store.kind }));
app.get('/api/config', (_req, res) => res.json({ googleClientId: googleClientId || null }));
app.get('/api/leaderboard', async (req, res) => {
  const mode = req.query.mode === 'rps' ? 'rps' : 'cricket';
  try { res.json({ mode, players: await store.topPlayers(mode, 10) }); } catch { res.status(500).json({ mode, players: [] }); }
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
  socket.on('create', (d = {}) => lobby.create(socket, d));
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
  socket.on('sync', () => {
    const r = room();
    if (!r) return socket.emit('synced', { inRoom: false });
    socket.emit('synced', { inRoom: true, room: r.roomInfo(), side: r.sideOf(socket), state: r.match?.snapshot() ?? null });
  });
});

const PORT = process.env.PORT || 3001;
server.listen(PORT, () => console.log(`Rock-Head server on :${PORT}`));
