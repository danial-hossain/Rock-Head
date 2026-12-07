// Runs the same checks against the in-memory store and, when TEST_DATABASE_URL is set,
// against Postgres (e.g. a Neon dev branch).  Usage: TEST_DATABASE_URL=postgres://... npm test
import test from 'node:test';
import assert from 'node:assert/strict';
import { createMemoryStore, createPgStore, TakenError } from './store.js';

const suffix = Math.random().toString(36).slice(2, 7);
const stores = [['memory', async () => createMemoryStore()]];
if (process.env.TEST_DATABASE_URL) {
  stores.push(['postgres', async () => { const s = await createPgStore(process.env.TEST_DATABASE_URL); await s.init(); return s; }]);
}

for (const [name, make] of stores) {
  test(`[${name}] users, sessions and stats`, async () => {
    const s = await make();
    const u = await s.createUser({ username: `Aria_${suffix}`, passHash: 'h', salt: 's' });
    assert.ok(u.id); assert.equal(u.games, 0);
    assert.equal(u.games_cricket, 0); assert.equal(u.wins_cricket, 0);
    assert.equal(u.games_rps, 0); assert.equal(u.wins_rps, 0);
    await assert.rejects(s.createUser({ username: `aria_${suffix}`, passHash: 'h', salt: 's' }), TakenError);
    const f = await s.findUserByName(`ARIA_${suffix}`);
    assert.equal(f.id, u.id); assert.equal(f.passHash, 'h'); assert.equal(f.salt, 's');
    assert.equal(await s.findUserByName('nobody_' + suffix), null);
    await s.createSession(u.id, `tok_${suffix}`);
    assert.equal((await s.userBySession(`tok_${suffix}`)).id, u.id);
    await s.deleteSession(`tok_${suffix}`);
    assert.equal(await s.userBySession(`tok_${suffix}`), null);

    await s.recordResult(u.id, true, 'cricket');
    const r = await s.recordResult(u.id, false, 'cricket');
    assert.equal(r.games, 2); assert.equal(r.wins, 1);
    assert.equal(r.games_cricket, 2); assert.equal(r.wins_cricket, 1);
    assert.equal(r.games_rps, 0); assert.equal(r.wins_rps, 0);

    const r2 = await s.recordResult(u.id, true, 'rps');
    assert.equal(r2.games, 3); assert.equal(r2.wins, 2);
    assert.equal(r2.games_cricket, 2); assert.equal(r2.wins_cricket, 1);
    assert.equal(r2.games_rps, 1); assert.equal(r2.wins_rps, 1);

    const fetched = await s.findUserById(u.id);
    assert.equal(fetched.games, 3);
    assert.equal(fetched.games_cricket, 2);
    assert.equal(fetched.games_rps, 1);

    const u2 = await s.createUser({ username: `Bela_${suffix}`, passHash: 'h', salt: 's' });
    await s.recordResult(u2.id, true, 'rps');
    await s.recordResult(u2.id, true, 'rps');
    const topCricket = await s.topPlayers('cricket', 10);
    const topRps = await s.topPlayers('rps', 10);
    assert.equal(topCricket.map((x) => x.id).includes(u.id), true);
    assert.equal(topCricket.map((x) => x.id).includes(u2.id), false);
    assert.equal(topRps[0].id, u2.id);
    assert.equal(topRps[0].wins, 2);
    assert.equal(topRps[0].games, 2);
    assert.equal(topRps[1].id, u.id);
    assert.equal(topRps[1].wins, 1);
  });

  test(`[${name}] friendships`, async () => {
    const s = await make();
    const a = await s.createUser({ username: `fa_${suffix}`, passHash: 'h', salt: 's' });
    const b = await s.createUser({ username: `fb_${suffix}`, passHash: 'h', salt: 's' });
    const c = await s.createUser({ username: `fc_${suffix}`, passHash: 'h', salt: 's' });
    assert.equal(await s.requestFriend(a.id, b.id), 'sent');
    assert.equal(await s.requestFriend(a.id, b.id), 'exists');
    let fa = await s.friendsOf(a.id); let fb = await s.friendsOf(b.id);
    assert.equal(fa.outgoing.length, 1); assert.equal(fb.incoming.length, 1); assert.equal(fb.incoming[0].username, `fa_${suffix}`);
    assert.equal(await s.areFriends(a.id, b.id), false);
    assert.equal(await s.respond(b.id, a.id, true), true);
    assert.equal(await s.respond(b.id, a.id, true), false); // nothing pending any more
    assert.equal(await s.areFriends(b.id, a.id), true);
    fa = await s.friendsOf(a.id);
    assert.deepEqual(fa.friends.map((x) => x.username), [`fb_${suffix}`]);
    // mutual request auto-accepts
    assert.equal(await s.requestFriend(a.id, c.id), 'sent');
    assert.equal(await s.requestFriend(c.id, a.id), 'accepted');
    assert.equal((await s.friendsOf(a.id)).friends.length, 2);
    // decline removes the request
    const d = await s.createUser({ username: `fd_${suffix}`, passHash: 'h', salt: 's' });
    await s.requestFriend(d.id, a.id);
    assert.equal(await s.respond(a.id, d.id, false), true);
    assert.equal((await s.friendsOf(a.id)).incoming.length, 0);
    await s.removeFriend(a.id, b.id);
    assert.equal(await s.areFriends(a.id, b.id), false);
  });
}
