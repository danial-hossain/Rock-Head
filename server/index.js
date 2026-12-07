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

app.get('/healthz', (_req, res) => res.json({ ok: true, store: store.kind }));
const dist = path.join(__dirname, '..', 'client', 'dist');
if (existsSync(dist)) {
  app.use(express.static(dist));
  app.get('*', (_req, res) => res.sendFile(path.join(dist, 'index.html')));
}

io.on('connection', (socket) => {
  const room = () => socket.data.room;
  social.attach(socket);
  socket.on('create', (d = {}) => lobby.create(socket, d));
  socket.on('join', (d = {}) => lobby.join(socket, d));
  socket.on('bot', (d = {}) => lobby.bot(socket, d));
  socket.on('random', (d = {}) => lobby.random(socket, d));
  socket.on('cancelRandom', () => lobby.dequeue(socket));
  socket.on('settings', (d = {}) => room()?.setSettings(socket, d));
  socket.on('start', () => room()?.start(socket));
  socket.on('pick', (value) => { const r = room(); if (r) r.doPick(r.sideOf(socket), value); });
  socket.on('choose', (what) => { const r = room(); if (r) r.doChoose(r.sideOf(socket), what); });
  socket.on('rematch', () => room()?.voteRematch(socket));
  socket.on('leave', () => lobby.detach(socket));
  socket.on('disconnect', () => lobby.detach(socket));
});

const PORT = process.env.PORT || 3001;
server.listen(PORT, () => console.log(`Rock-Head server on :${PORT}`));
