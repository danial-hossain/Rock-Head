import test from 'node:test';
import assert from 'node:assert/strict';
import { Lobby } from './room.js';

// Minimal fakes so the room logic can be tested without socket.io installed.
function fakeIO() {
  const sockets = new Set();
  return {
    sockets,
    to(code) {
      return { emit: (ev, payload) => sockets.forEach((s) => s.rooms.has(code) && s.log.push([ev, payload])) };
    },
  };
}
function fakeSocket(io) {
  const s = {
    rooms: new Set(), log: [], data: {}, connected: true,
    join(c) { s.rooms.add(c); }, leave(c) { s.rooms.delete(c); },
    emit(ev, payload) { s.log.push([ev, payload]); },
    events: (n) => s.log.filter(([e]) => e === n).map(([, p]) => p),
  };
  io.sockets.add(s);
  return s;
}
const wait = (ms) => new Promise((r) => setTimeout(r, ms));

test('vs bot: toss, choose, a ball resolves; bot never blocks', async () => {
  const io = fakeIO(); const lobby = new Lobby(io); const me = fakeSocket(io);
  lobby.bot(me, { name: 'রাকিব', mode: 'cricket', format: 'o1' });
  assert.equal(me.events('joined')[0].side, 0);
  await wait(1100);
  let turn = me.events('turn')[0];
  assert.equal(turn.kind, 'call'); // host calls Head or Tail first
  const room = me.data.room;
  room.doPick(0, 3); // picks are ignored until the call is made
  assert.equal(room.match.picks[0], null);
  room.doCall(0, 'tail');
  assert.equal(me.events('called')[0].call, 'tail');
  await wait(1200);
  turn = me.events('turn').at(-1);
  assert.equal(turn.kind, 'pick'); assert.equal(turn.phase, 'toss');
  room.doPick(0, 3);
  await wait(1700); // bot picks within ~1.25s, then 250ms
  const reveal = me.events('reveal')[0];
  assert.equal(reveal.result.type, 'toss');
  assert.ok(reveal.result.sum >= 4 && reveal.result.sum <= 12);
  await wait(6400);
  turn = me.events('turn').at(-1);
  assert.equal(turn.kind, 'choose');
  const side = room.match.chooser;
  if (side === 0) room.doChoose(0, 'bat'); // human chooses, otherwise bot already chose
  await wait(1500);
  assert.equal(room.match.phase, 'ball');
  room.close();
});

test('timeout auto-picks for a player who does nothing', async () => {
  const io = fakeIO(); const lobby = new Lobby(io); const me = fakeSocket(io);
  lobby.bot(me, { name: 'a', mode: 'rps', format: 'b3' });
  await wait(900 + 3300);
  const rev = me.events('reveal')[0];
  assert.ok(rev, 'reveal must fire after the 3s timer');
  assert.equal(rev.result.type, 'rps');
  me.data.room.close();
});

test('random matchmaking pairs two players with same mode/format only', () => {
  const io = fakeIO(); const lobby = new Lobby(io);
  const a = fakeSocket(io); const b = fakeSocket(io); const c = fakeSocket(io);
  lobby.random(a, { name: 'a', mode: 'rps', format: 'b3' });
  assert.equal(a.events('searching').length, 1);
  lobby.random(b, { name: 'b', mode: 'rps', format: 'b5' }); // different format
  assert.equal(b.events('searching').length, 1);
  lobby.random(c, { name: 'c', mode: 'rps', format: 'b3' });
  assert.ok(a.data.room && a.data.room === c.data.room);
  assert.equal(b.data.room, undefined);
  a.data.room.close(); lobby.dequeue(b);
});

test('room code join, wrong code error, opponent leaving closes room', () => {
  const io = fakeIO(); const lobby = new Lobby(io);
  const a = fakeSocket(io); const b = fakeSocket(io);
  lobby.create(a, { name: 'a', mode: 'cricket', format: 'o2' });
  const code = a.events('joined')[0].code;
  lobby.join(b, { name: 'b', code: 'ZZZZ' });
  assert.equal(b.events('err').length, 1);
  lobby.join(b, { name: 'b', code: code.toLowerCase() });
  assert.equal(b.events('joined')[0].side, 1);
  lobby.detach(b);
  assert.equal(a.events('opponentLeft').length, 1);
  assert.equal(lobby.rooms.size, 0);
});

test('only the host can change settings or start', () => {
  const io = fakeIO(); const lobby = new Lobby(io);
  const a = fakeSocket(io); const b = fakeSocket(io);
  lobby.create(a, { name: 'a', mode: 'cricket', format: 'o2' });
  lobby.join(b, { name: 'b', code: a.events('joined')[0].code });
  const room = a.data.room;
  room.setSettings(b, { mode: 'rps', format: 'b5' });
  assert.equal(room.mode, 'cricket');
  room.setSettings(a, { mode: 'rps', format: 'b5' });
  assert.equal(room.mode, 'rps'); assert.equal(room.format, 'b5');
  room.start(b);
  assert.equal(room.status, 'lobby');
  room.start(a);
  assert.equal(room.status, 'playing');
  room.close();
});

test('rematch restarts only when both players vote (bot auto-votes)', async () => {
  const io = fakeIO(); const lobby = new Lobby(io); const me = fakeSocket(io);
  lobby.bot(me, { name: 'a', mode: 'rps', format: 'b3' });
  const room = me.data.room;
  room.status = 'ended'; room.match.phase = 'over';
  room.voteRematch(me);
  assert.equal(room.status, 'playing');
  assert.equal(room.match.phase, 'round');
  room.close();
});
