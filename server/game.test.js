import test from 'node:test';
import assert from 'node:assert/strict';
import { Match } from './game.js';

const play = (m, a, b) => { assert.ok(m.lock(0, a)); assert.ok(m.lock(1, b)); return m.resolve(); };

test('toss: odd sum = head (host), even = tail (guest)', () => {
  const m = new Match({ mode: 'cricket', format: 'o1' });
  let r = play(m, 3, 4); // 7 odd
  assert.equal(r.result, 'head'); assert.equal(r.winner, 0);
  const m2 = new Match({ mode: 'cricket', format: 'o1' });
  r = play(m2, 3, 3); // 6 even
  assert.equal(r.result, 'tail'); assert.equal(r.winner, 1);
});

test('toss rejects 0 and out of range, only chooser may choose', () => {
  const m = new Match({ mode: 'cricket', format: 'o1' });
  assert.equal(m.lock(0, 0), false);
  assert.equal(m.lock(0, 7), false);
  play(m, 1, 2); // 3 odd -> head -> host wins
  assert.equal(m.choose(1, 'bat'), false);
  assert.equal(m.choose(0, 'bowl'), true);
  assert.equal(m.batter, 1);
  assert.equal(m.phase, 'ball');
});

function startCricket(format, host = 'bat') {
  const m = new Match({ mode: 'cricket', format });
  play(m, 1, 2); // host wins toss
  m.choose(0, host);
  return m;
}

test('runs add when numbers differ, 0 is a dot ball', () => {
  const m = startCricket('o1'); // host bats
  let r = play(m, 6, 4);
  assert.equal(r.runs, 6); assert.equal(m.runs, 6);
  r = play(m, 0, 5);
  assert.equal(r.runs, 0); assert.equal(m.runs, 6); assert.equal(m.balls, 2);
});

test('equal numbers is OUT (also 0 vs 0) and ends innings 1, target = score+1', () => {
  const m = startCricket('o2');
  play(m, 4, 1); play(m, 2, 3);
  const r = play(m, 5, 5);
  assert.equal(r.out, true); assert.equal(r.inningsOver, true);
  assert.equal(m.target, 7); assert.equal(m.innings, 2); assert.equal(m.batter, 1);
  assert.equal(m.balls, 0); assert.equal(m.runs, 0);
  const m2 = startCricket('o1');
  assert.equal(play(m2, 0, 0).out, true);
});

test('innings ends when balls run out', () => {
  const m = startCricket('o1');
  let r;
  for (let i = 0; i < 6; i++) r = play(m, 1, 2);
  assert.equal(r.inningsOver, true); assert.equal(m.target, 7);
});

test('chaser wins immediately when target reached', () => {
  const m = startCricket('o2');
  play(m, 6, 1); play(m, 0, 0); // 6 runs then out -> target 7
  play(m, 4, 1); // guest bats with 1 (picks are [host, guest]); host bowls 4 -> 1 run
  let r = play(m, 1, 6); // guest bats 6 -> 7 runs, reaches the target
  assert.equal(r.matchOver, true); assert.equal(m.winner, 1);
});

test('first batter wins if chase falls short, tie on equal score', () => {
  let m = startCricket('o1');
  for (let i = 0; i < 6; i++) play(m, 1, 2); // 6 runs, target 7
  for (let i = 0; i < 6; i++) play(m, 2, 1); // guest bats 1 each ball (side1=1): 6 runs
  assert.equal(m.phase, 'over'); assert.equal(m.winner, 'tie');
  m = startCricket('o1');
  for (let i = 0; i < 6; i++) play(m, 1, 2);
  play(m, 3, 3); // host as bowler=3, guest bat=3 -> out immediately, 0 runs
  assert.equal(m.winner, 0);
});

test('unlimited format: only a wicket ends the innings', () => {
  const m = startCricket('unl');
  for (let i = 0; i < 40; i++) play(m, 1, 2);
  assert.equal(m.innings, 1);
  play(m, 3, 3);
  assert.equal(m.innings, 2); assert.equal(m.target, 41);
});

test('bowl first: host chooses bowl so guest bats first', () => {
  const m = startCricket('o1', 'bowl');
  assert.equal(m.batter, 1);
});

test('rps rules, draw replays round, first to majority wins', () => {
  const m = new Match({ mode: 'rps', format: 'b3' });
  let r = play(m, 'R', 'R');
  assert.equal(r.outcome, 'draw'); assert.equal(m.round, 1);
  r = play(m, 'R', 'S'); assert.equal(r.outcome, 0);
  r = play(m, 'S', 'R'); assert.equal(r.outcome, 1);
  r = play(m, 'P', 'R'); assert.equal(r.outcome, 0); assert.equal(r.matchOver, true);
  assert.equal(m.winner, 0); assert.equal(m.phase, 'over');
  const m2 = new Match({ mode: 'rps', format: 'b5' });
  assert.equal(m2.need, 3);
});

test('autoFill gives valid random picks', () => {
  const m = new Match({ mode: 'cricket', format: 'o1' });
  m.lock(0, 2);
  m.autoFill(() => 0.99);
  assert.ok(m.bothLocked()); assert.equal(m.picks[1], 6);
  const r = new Match({ mode: 'rps' });
  r.autoFill(() => 0.5);
  assert.ok(['R', 'P', 'S'].includes(r.picks[0]));
});

test('toss call: first caller takes their pick, the other gets the opposite', () => {
  const m = new Match({ mode: 'cricket', format: 'o1' });
  assert.equal(m.call(0, 'edge'), false);
  assert.equal(m.call(1, 'head'), true); // guest calls first: guest = head, host = tail
  assert.equal(m.hostCall, 'tail');
  assert.equal(m.call(0, 'head'), false); // too late, already called
  m.lock(0, 1); m.lock(1, 2); // sum 3 = head -> guest wins
  const r = m.resolve();
  assert.equal(r.result, 'head');
  assert.equal(r.winner, 1);
  assert.equal(m.chooser, 1);

  const h = new Match({ mode: 'cricket', format: 'o1' });
  assert.equal(h.call(0, 'tail'), true); // host = tail
  h.lock(0, 1); h.lock(1, 2); // sum 3 = head -> guest wins
  assert.equal(h.resolve().winner, 1);
});

test('cricket: chosen wickets per innings; innings ends only at the last wicket', () => {
  const m = new Match({ mode: 'cricket', format: 'unl', wickets: 3 });
  assert.equal(m.maxWickets, 3);
  m.lock(0, 2); m.lock(1, 3); m.resolve(); // toss
  m.choose(m.chooser, 'bat');
  const bat = m.batter;
  const bowl = 1 - bat;
  const ball = (b, w) => { m.lock(bat, b); m.lock(bowl, w); return m.resolve(); };
  ball(4, 1); // 4 runs
  let r = ball(2, 2); assert.equal(r.out, true); assert.ok(!r.inningsOver); // 1 down
  ball(6, 0); // 6 more
  r = ball(5, 5); assert.ok(!r.inningsOver); // 2 down
  assert.equal(m.snapshot().wickets, 2); assert.equal(m.snapshot().maxWickets, 3);
  r = ball(1, 1); assert.equal(r.inningsOver, true); // all 3 out
  assert.equal(m.target, 11);
  assert.equal(new Match({ mode: 'cricket', wickets: 99 }).maxWickets, 1); // invalid -> 1
});
