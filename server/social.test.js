import test from 'node:test';
import assert from 'node:assert/strict';
import { createMemoryStore } from './store.js';
import { Social } from './social.js';
import { Lobby } from './room.js';

function fakeIO() {
  const sockets = new Set();
  return { sockets, to(code) { return { emit: (ev, p) => sockets.forEach((s) => s.rooms.has(code) && s.log.push([ev, p])) }; } };
}
function fakeSocket(io) {
  const s = {
    rooms: new Set(), log: [], data: {}, connected: true, handlers: {},
    join(c) { s.rooms.add(c); }, leave(c) { s.rooms.delete(c); },
    emit(ev, p) { s.log.push([ev, p]); },
    on(ev, fn) { s.handlers[ev] = fn; },
    fire: (ev, d) => s.handlers[ev]?.(d),
    events: (n) => s.log.filter(([e]) => e === n).map(([, p]) => p),
  };
  io.sockets.add(s);
  return s;
}
function setup() {
  const io = fakeIO(); const store = createMemoryStore(); const social = new Social(io, store);
  const mk = () => { const s = fakeSocket(io); social.attach(s); return s; };
  return { io, store, social, mk };
}
const reg = (s, u, p = 'secret1') => s.fire('auth:register', { username: u, password: p });

test('register, login, resume and logout', async () => {
  const { mk } = setup();
  const a = mk();
  await reg(a, 'rakib');
  const ok = a.events('auth:ok')[0];
  assert.equal(ok.user.username, 'rakib'); assert.ok(ok.token.length >= 32);
  const b = mk();
  await b.fire('auth:login', { username: 'RAKIB', password: 'secret1' }); // case-insensitive
  assert.equal(b.events('auth:ok').length, 1);
  const c = mk();
  await c.fire('auth:login', { username: 'rakib', password: 'wrongpw' });
  assert.equal(c.events('auth:error').length, 1); assert.equal(c.data.user ?? null, null);
  const d = mk();
  await d.fire('auth:resume', { token: ok.token });
  assert.equal(d.events('auth:ok')[0].user.username, 'rakib');
  await d.fire('auth:logout');
  assert.equal(d.data.user, null);
  const e = mk();
  await e.fire('auth:resume', { token: ok.token }); // logout deleted that session token? same token string
  assert.equal(e.events('auth:expired').length, 1);
});

test('username rules and duplicates', async () => {
  const { mk } = setup();
  const a = mk();
  await reg(a, 'ab'); await reg(a, 'bad name!'); await reg(a, 'okname', '123');
  assert.equal(a.events('auth:error').length, 3);
  await reg(a, 'okname');
  const b = mk();
  await reg(b, 'OkName');
  assert.match(b.events('auth:error')[0], /আগে থেকেই/);
});

test('login attempts are throttled', async () => {
  const { mk } = setup();
  const a = mk();
  for (let i = 0; i < 10; i++) await a.fire('auth:login', { username: 'nobody', password: 'xxxxxxx' });
  const errs = a.events('auth:error');
  assert.equal(errs.length, 10);
  assert.match(errs.at(-1), /অনেকবার/);
});

test('friend request, accept, presence and remove', async () => {
  const { mk } = setup();
  const a = mk(); const b = mk();
  await reg(a, 'alice'); await reg(b, 'bobby');
  await a.fire('friend:request', { username: 'bobby' });
  let fb = b.events('friends').at(-1);
  assert.equal(fb.incoming.length, 1); assert.equal(fb.incoming[0].username, 'alice');
  await b.fire('friend:accept', { id: fb.incoming[0].id });
  fb = b.events('friends').at(-1);
  assert.equal(fb.friends[0].username, 'alice'); assert.equal(fb.friends[0].online, true);
  const fa = a.events('friends').at(-1);
  assert.equal(fa.friends[0].username, 'bobby');
  // presence: bob disconnects -> alice sees offline
  b.handlers.disconnect();
  await new Promise((r) => setTimeout(r, 10));
  assert.equal(a.events('friends').at(-1).friends[0].online, false);
  await a.fire('friend:remove', { id: fa.friends[0].id });
  assert.equal(a.events('friends').at(-1).friends.length, 0);
});

test('mutual requests auto-accept; self, unknown and duplicate are rejected', async () => {
  const { mk } = setup();
  const a = mk(); const b = mk();
  await reg(a, 'carol'); await reg(b, 'dave99');
  await a.fire('friend:request', { username: 'carol' });
  await a.fire('friend:request', { username: 'ghost' });
  assert.equal(a.events('notice').filter((n) => n.kind === 'warn').length, 2);
  await a.fire('friend:request', { username: 'dave99' });
  await a.fire('friend:request', { username: 'dave99' });
  assert.equal(a.events('notice').filter((n) => n.kind === 'warn').length, 3);
  await b.fire('friend:request', { username: 'carol' });
  assert.equal(b.events('friends').at(-1).friends.length, 1);
});

test('actions need login', async () => {
  const { mk } = setup();
  const a = mk();
  await a.fire('friend:request', { username: 'x' });
  assert.match(a.events('notice')[0].text, /লগইন/);
});

test('invites: need a lobby room and an accepted, online friend', async () => {
  const { io, store, social, mk } = setup();
  const lobby = new Lobby(io, { onMatchOver: (r, w) => social.onMatchOver(r, w) });
  const a = mk(); const b = mk(); const c = mk();
  await reg(a, 'host11'); await reg(b, 'guest1'); await reg(c, 'other1');
  const idB = b.data.user.id; const idC = c.data.user.id;
  await a.fire('friend:invite', { id: idB }); // no room yet
  assert.equal(b.events('invite').length, 0);
  await a.fire('friend:request', { username: 'guest1' });
  await b.fire('friend:accept', { id: a.data.user.id });
  lobby.create(a, { name: 'x', mode: 'cricket', format: 'o1' });
  assert.equal(a.events('joined')[0].players[0].name, 'host11'); // account name overrides typed name
  await a.fire('friend:invite', { id: idC }); // not a friend
  assert.equal(c.events('invite').length, 0);
  await a.fire('friend:invite', { id: idB });
  const inv = b.events('invite')[0];
  assert.equal(inv.code, a.data.room.code); assert.equal(inv.from.username, 'host11');
  lobby.join(b, { name: 'y', code: inv.code });
  assert.equal(b.events('joined')[0].side, 1);
  a.data.room.close();
});

test('match results update games/wins for logged-in players', async () => {
  const { io, social, mk } = setup();
  const lobby = new Lobby(io, { onMatchOver: (r, w) => social.onMatchOver(r, w) });
  const a = mk();
  await reg(a, 'winner');
  lobby.bot(a, { name: 'w', mode: 'rps', format: 'b3' });
  const room = a.data.room;
  await social.onMatchOver(room, 0);
  assert.equal(a.events('me').at(-1).wins, 1);
  assert.equal(a.events('me').at(-1).wins_rps, 1);
  assert.equal(a.events('me').at(-1).wins_cricket, 0);
  await social.onMatchOver(room, 1);
  const me = a.events('me').at(-1);
  assert.equal(me.games, 2); assert.equal(me.wins, 1);
  assert.equal(me.games_rps, 2); assert.equal(me.wins_rps, 1);
  assert.equal(me.games_cricket, 0);
  room.close();
});

test('cricket match increments only cricket stats, not rps', async () => {
  const { io, social, mk, store } = setup();
  const lobby = new Lobby(io, { onMatchOver: (r, w) => social.onMatchOver(r, w) });
  const a = mk();
  await reg(a, 'cricketer');
  lobby.bot(a, { name: 'c', mode: 'cricket', format: 'o1' });
  const room = a.data.room;
  await social.onMatchOver(room, 0);
  const me = a.events('me').at(-1);
  assert.equal(me.games_cricket, 1);
  assert.equal(me.wins_cricket, 1);
  assert.equal(me.games_rps, 0);
  assert.equal(me.wins_rps, 0);
  assert.equal((await store.topPlayers('cricket', 10)).length, 1);
  assert.equal((await store.topPlayers('rps', 10)).length, 0);
  room.close();
});

test('Google sign-in creates one account per Google user, cannot be used with a password', async () => {
  const { social, store, mk } = setup();
  const a0 = mk();
  await a0.fire('auth:google', { credential: 'x' });
  assert.equal(a0.events('auth:error').length, 1); // not configured
  social.verifyGoogle = async (tok) => {
    if (tok === 'bad') throw new Error('bad token');
    return { sub: tok, email: `${tok}@gmail.com`, given_name: tok === 'g1' ? 'Danial' : 'Danial', email_verified: true };
  };
  const a = mk();
  await a.fire('auth:google', { credential: 'g1' });
  const u1 = a.events('auth:ok')[0].user;
  assert.equal(u1.username, 'Danial');
  const b = mk();
  await b.fire('auth:google', { credential: 'g1' }); // same Google user -> same account
  assert.equal(b.events('auth:ok')[0].user.id, u1.id);
  const c = mk();
  await c.fire('auth:google', { credential: 'g2' }); // same first name, different person -> new unique name
  const u2 = c.events('auth:ok')[0].user;
  assert.notEqual(u2.id, u1.id); assert.match(u2.username, /^Danial_\d+$/);
  const d = mk();
  await d.fire('auth:google', { credential: 'bad' });
  assert.equal(d.events('auth:error').length, 1);
  const e = mk();
  await e.fire('auth:login', { username: 'Danial', password: 'anything' }); // no password on Google accounts
  assert.equal(e.events('auth:error').length, 1);
  await store.recordResult(u2.id, true, 'cricket');
  const top = await store.topPlayers('cricket', 10);
  assert.equal(top[0].id, u2.id); assert.equal(top.length, 1);
});
