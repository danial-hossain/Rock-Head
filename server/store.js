// Persistence for accounts, sessions, friendships and simple stats.
// Two interchangeable implementations: in-memory (dev/tests, or when no database is configured)
// and Postgres (Neon) through the `pg` driver (a long-running Node server, so a pooled TCP driver fits).

export class TakenError extends Error { constructor() { super('taken'); this.code = 'taken'; } }

// ------------------------------------------------------------------ memory
export function createMemoryStore() {
  let nextId = 1;
  const users = new Map(); // id -> user
  const byName = new Map(); // lower -> id
  const byGoogle = new Map(); // google sub -> id
  const sessions = new Map(); // tokenHash -> { userId, at }
  const edges = []; // { from, to, status }
  const pub = (u) => ({
    id: u.id,
    username: u.username,
    games: u.games,
    wins: u.wins,
    games_cricket: u.games_cricket,
    wins_cricket: u.wins_cricket,
    games_rps: u.games_rps,
    wins_rps: u.wins_rps,
  });
  const edge = (a, b) => edges.find((e) => (e.from === a && e.to === b) || (e.from === b && e.to === a));

  return {
    kind: 'memory',
    async init() {},
    async createUser({ username, passHash, salt }) {
      const lc = username.toLowerCase();
      if (byName.has(lc)) throw new TakenError();
      const u = { id: nextId++, username, passHash, salt, games: 0, wins: 0, games_cricket: 0, wins_cricket: 0, games_rps: 0, wins_rps: 0 };
      users.set(u.id, u); byName.set(lc, u.id);
      return pub(u);
    },
    async findUserByName(username) {
      const id = byName.get(String(username).toLowerCase());
      return id ? { ...users.get(id) } : null;
    },
    async findUserById(id) { const u = users.get(Number(id)); return u ? pub(u) : null; },
    async findUserByGoogle(sub) { const id = byGoogle.get(sub); return id ? pub(users.get(id)) : null; },
    async createGoogleUser({ username, sub, email }) {
      const lc = username.toLowerCase();
      if (byName.has(lc)) throw new TakenError();
      if (byGoogle.has(sub)) return pub(users.get(byGoogle.get(sub)));
      const u = { id: nextId++, username, passHash: null, salt: null, googleSub: sub, email, games: 0, wins: 0, games_cricket: 0, wins_cricket: 0, games_rps: 0, wins_rps: 0 };
      users.set(u.id, u); byName.set(lc, u.id); byGoogle.set(sub, u.id);
      return pub(u);
    },
    async topPlayers(mode = 'cricket', limit = 10) {
      if (typeof mode === 'number') { limit = mode; mode = 'cricket'; }
      const isRps = mode === 'rps';
      const gKey = isRps ? 'games_rps' : 'games_cricket';
      const wKey = isRps ? 'wins_rps' : 'wins_cricket';
      return [...users.values()].filter((u) => u[gKey] > 0)
        .sort((a, b) => b[wKey] - a[wKey] || a[gKey] - b[gKey] || a.id - b.id)
        .slice(0, limit)
        .map((u) => ({ ...pub(u), games: u[gKey], wins: u[wKey] }));
    },
    async createSession(userId, tokenHash) { sessions.set(tokenHash, { userId, at: Date.now() }); },
    async userBySession(tokenHash) {
      const s = sessions.get(tokenHash);
      if (!s || Date.now() - s.at > 60 * 864e5) return null;
      return pub(users.get(s.userId));
    },
    async deleteSession(tokenHash) { sessions.delete(tokenHash); },
    async friendsOf(userId) {
      const out = { friends: [], incoming: [], outgoing: [] };
      for (const e of edges) {
        if (e.from !== userId && e.to !== userId) continue;
        const other = users.get(e.from === userId ? e.to : e.from);
        if (e.status === 'accepted') out.friends.push(pub(other));
        else if (e.from === userId) out.outgoing.push(pub(other));
        else out.incoming.push(pub(other));
      }
      return out;
    },
    async requestFriend(from, to) {
      const e = edge(from, to);
      if (e) {
        if (e.status === 'accepted' || e.from === from) return 'exists';
        e.status = 'accepted';
        return 'accepted';
      }
      edges.push({ from, to, status: 'pending' });
      return 'sent';
    },
    async respond(userId, fromId, accept) {
      const i = edges.findIndex((e) => e.from === fromId && e.to === userId && e.status === 'pending');
      if (i < 0) return false;
      if (accept) edges[i].status = 'accepted'; else edges.splice(i, 1);
      return true;
    },
    async removeFriend(a, b) {
      const i = edges.findIndex((e) => (e.from === a && e.to === b) || (e.from === b && e.to === a));
      if (i >= 0) edges.splice(i, 1);
    },
    async areFriends(a, b) { return edge(a, b)?.status === 'accepted'; },
    async recordResult(userId, won, mode = 'cricket') {
      const u = users.get(userId);
      if (!u) return null;
      u.games += 1; if (won) u.wins += 1;
      if (mode === 'rps') {
        u.games_rps += 1; if (won) u.wins_rps += 1;
      } else {
        u.games_cricket += 1; if (won) u.wins_cricket += 1;
      }
      return pub(u);
    },
  };
}

// ---------------------------------------------------------------- postgres
const SCHEMA = [
  `create table if not exists users (
     id bigserial primary key,
     username text not null,
     username_lc text not null unique,
     pass_hash text not null,
     salt text not null,
     games integer not null default 0,
     wins integer not null default 0,
     games_cricket integer not null default 0,
     wins_cricket integer not null default 0,
     games_rps integer not null default 0,
     wins_rps integer not null default 0,
     created_at timestamptz not null default now()
   )`,
  `create table if not exists sessions (
     token_hash text primary key,
     user_id bigint not null references users(id) on delete cascade,
     created_at timestamptz not null default now()
   )`,
  `create table if not exists friendships (
     user_id bigint not null references users(id) on delete cascade,
     friend_id bigint not null references users(id) on delete cascade,
     status text not null check (status in ('pending','accepted')),
     created_at timestamptz not null default now(),
     primary key (user_id, friend_id)
   )`,
  'create index if not exists friendships_friend_idx on friendships (friend_id)',
  // Google sign-in: accounts may have no password
  'alter table users add column if not exists google_sub text unique',
  'alter table users add column if not exists email text',
  'alter table users alter column pass_hash drop not null',
  'alter table users alter column salt drop not null',
  // Per-mode stats (cricket / rps) with backward-compatible backfill from total games/wins
  'alter table users add column if not exists games_cricket integer not null default 0',
  'alter table users add column if not exists wins_cricket integer not null default 0',
  'alter table users add column if not exists games_rps integer not null default 0',
  'alter table users add column if not exists wins_rps integer not null default 0',
  'update users set games_cricket = games, wins_cricket = wins where games > 0 and games_cricket = 0 and games_rps = 0',
];

const USER_COLS = 'id, username, games, wins, games_cricket, wins_cricket, games_rps, wins_rps';

export async function createPgStore(connectionString) {
  const pg = (await import('pg')).default;
  const pool = new pg.Pool({ connectionString, max: 5, idleTimeoutMillis: 30000 });
  pool.on('error', (e) => console.error('pg pool error', e.message));
  const q = (text, params) => pool.query(text, params);
  const row = (r) => ({
    id: Number(r.id),
    username: r.username,
    games: r.games,
    wins: r.wins,
    games_cricket: r.games_cricket ?? 0,
    wins_cricket: r.wins_cricket ?? 0,
    games_rps: r.games_rps ?? 0,
    wins_rps: r.wins_rps ?? 0,
  });

  return {
    kind: 'postgres',
    async init() { for (const s of SCHEMA) await q(s); },
    async createUser({ username, passHash, salt }) {
      try {
        const r = await q(
          `insert into users (username, username_lc, pass_hash, salt) values ($1,$2,$3,$4) returning ${USER_COLS}`,
          [username, username.toLowerCase(), passHash, salt],
        );
        return row(r.rows[0]);
      } catch (e) { if (e.code === '23505') throw new TakenError(); throw e; }
    },
    async findUserByName(username) {
      const r = await q('select * from users where username_lc = $1', [String(username).toLowerCase()]);
      if (!r.rows[0]) return null;
      const u = r.rows[0];
      return { ...row(u), passHash: u.pass_hash, salt: u.salt };
    },
    async findUserById(id) {
      const r = await q(`select ${USER_COLS} from users where id = $1`, [id]);
      return r.rows[0] ? row(r.rows[0]) : null;
    },
    async findUserByGoogle(sub) {
      const r = await q(`select ${USER_COLS} from users where google_sub = $1`, [sub]);
      return r.rows[0] ? row(r.rows[0]) : null;
    },
    async createGoogleUser({ username, sub, email }) {
      try {
        const r = await q(
          `insert into users (username, username_lc, google_sub, email) values ($1,$2,$3,$4) returning ${USER_COLS}`,
          [username, username.toLowerCase(), sub, email ?? null],
        );
        return row(r.rows[0]);
      } catch (e) {
        if (e.code === '23505') {
          const ex = await q(`select ${USER_COLS} from users where google_sub = $1`, [sub]);
          if (ex.rows[0]) return row(ex.rows[0]);
          throw new TakenError();
        }
        throw e;
      }
    },
    async topPlayers(mode = 'cricket', limit = 10) {
      if (typeof mode === 'number') { limit = mode; mode = 'cricket'; }
      const isRps = mode === 'rps';
      const gCol = isRps ? 'games_rps' : 'games_cricket';
      const wCol = isRps ? 'wins_rps' : 'wins_cricket';
      const r = await q(
        `select ${USER_COLS} from users where ${gCol} > 0 order by ${wCol} desc, ${gCol} asc, id asc limit $1`,
        [limit],
      );
      return r.rows.map((x) => ({ ...row(x), games: x[gCol], wins: x[wCol] }));
    },
    async createSession(userId, tokenHash) {
      await q('insert into sessions (token_hash, user_id) values ($1,$2) on conflict do nothing', [tokenHash, userId]);
    },
    async userBySession(tokenHash) {
      const r = await q(
        `select u.id, u.username, u.games, u.wins, u.games_cricket, u.wins_cricket, u.games_rps, u.wins_rps from sessions s join users u on u.id = s.user_id
         where s.token_hash = $1 and s.created_at > now() - interval '60 days'`,
        [tokenHash],
      );
      return r.rows[0] ? row(r.rows[0]) : null;
    },
    async deleteSession(tokenHash) { await q('delete from sessions where token_hash = $1', [tokenHash]); },
    async friendsOf(userId) {
      const r = await q(
        `select u.id, u.username, u.games, u.wins, u.games_cricket, u.wins_cricket, u.games_rps, u.wins_rps, f.status, (f.user_id = $1) as outgoing
         from friendships f
         join users u on u.id = case when f.user_id = $1 then f.friend_id else f.user_id end
         where f.user_id = $1 or f.friend_id = $1
         order by u.username_lc`,
        [userId],
      );
      const out = { friends: [], incoming: [], outgoing: [] };
      for (const x of r.rows) {
        if (x.status === 'accepted') out.friends.push(row(x));
        else if (x.outgoing) out.outgoing.push(row(x));
        else out.incoming.push(row(x));
      }
      return out;
    },
    async requestFriend(from, to) {
      const r = await q(
        'select user_id, status from friendships where (user_id=$1 and friend_id=$2) or (user_id=$2 and friend_id=$1)',
        [from, to],
      );
      const e = r.rows[0];
      if (e) {
        if (e.status === 'accepted' || Number(e.user_id) === from) return 'exists';
        await q("update friendships set status='accepted' where user_id=$1 and friend_id=$2", [to, from]);
        return 'accepted';
      }
      await q("insert into friendships (user_id, friend_id, status) values ($1,$2,'pending')", [from, to]);
      return 'sent';
    },
    async respond(userId, fromId, accept) {
      const r = accept
        ? await q("update friendships set status='accepted' where user_id=$1 and friend_id=$2 and status='pending'", [fromId, userId])
        : await q("delete from friendships where user_id=$1 and friend_id=$2 and status='pending'", [fromId, userId]);
      return r.rowCount > 0;
    },
    async removeFriend(a, b) {
      await q('delete from friendships where (user_id=$1 and friend_id=$2) or (user_id=$2 and friend_id=$1)', [a, b]);
    },
    async areFriends(a, b) {
      const r = await q(
        "select 1 from friendships where status='accepted' and ((user_id=$1 and friend_id=$2) or (user_id=$2 and friend_id=$1))",
        [a, b],
      );
      return r.rowCount > 0;
    },
    async recordResult(userId, won, mode = 'cricket') {
      const isRps = mode === 'rps';
      const gCol = isRps ? 'games_rps' : 'games_cricket';
      const wCol = isRps ? 'wins_rps' : 'wins_cricket';
      const r = await q(
        `update users set games = games + 1, wins = wins + $2, ${gCol} = ${gCol} + 1, ${wCol} = ${wCol} + $2 where id = $1 returning ${USER_COLS}`,
        [userId, won ? 1 : 0],
      );
      return r.rows[0] ? row(r.rows[0]) : null;
    },
  };
}

export async function createStore(url) {
  if (url) {
    try {
      const s = await createPgStore(url);
      await s.init();
      return s;
    } catch (e) {
      console.error('Postgres unavailable, falling back to in-memory store:', e.message);
    }
  }
  return createMemoryStore();
}
