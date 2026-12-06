import express from 'express';
import http from 'node:http';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { existsSync } from 'node:fs';
import { Server } from 'socket.io';
import { Lobby } from './room.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const app = express();
const server = http.createServer(app);
const io = new Server(server, { cors: { origin: '*' } });
const lobby = new Lobby(io);

app.get('/healthz', (_req, res) => res.send('ok'));
const dist = path.join(__dirname, '..', 'client', 'dist');
if (existsSync(dist)) {
  app.use(express.static(dist));
  app.get('*', (_req, res) => res.sendFile(path.join(dist, 'index.html')));
}

io.on('connection', (socket) => {
  const room = () => socket.data.room;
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
