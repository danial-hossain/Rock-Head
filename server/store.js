// Persistence for accounts, sessions, friendships, trophies, matches, clans, DMs, blocks & reports.
// Two interchangeable implementations: in-memory (dev/tests, or when no database is configured)
// and Postgres (Neon) through the `pg` driver.
import { MIN_CLAN_CREATE_TROPHIES } from './rank.js';

export class TakenError extends Error { constructor() { super('taken'); this.code = 'taken'; } }
export class ClanError extends Error {
  constructor(code, message) {
    super(message || code);
    this.code = code;
  }
}

const ROLE_ORDER = { leader: 3, co_leader: 2, elder: 1, member: 0 };
const TAG_CHARS = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
const makeTag = () => '#' + Array.from({ length: 6 }, () => TAG_CHARS[Math.floor(Math.random() * TAG_CHARS.length)]).join('');
export const MAX_CLAN_MEMBERS = 30;

// ------------------------------------------------------------------ memory
export function createMemoryStore() {
  let nextId = 1;
  let nextMatchId = 1;
  let nextClanId = 1;
  let nextClanMsgId = 1;
  let nextDmId = 1;
  let nextReportId = 1;

  const users = new Map(); // id -> user
  const byName = new Map(); // lower -> id
  const byGoogle = new Map(); // google sub -> id
  const sessions = new Map(); // tokenHash -> { userId, at }
  const edges = []; // { from, to, status }
  const matches = []; // match rows
  const clans = new Map(); // id -> clan
  const clanMembers = new Map(); // userId -> { userId, clanId, role, joinedAt }
  const clanRequests = []; // { userId, clanId, createdAt }
  const clanMessages = []; // { id, clan_id, user_id, username, kind, text, created_at }
  const dmMessages = []; // { id, from_id, to_id, text, created_at, read_at }
  const blocks = []; // { userId, blockedId, createdAt }
  const reports = []; // { id, reporterId, targetId, messageId, reason, createdAt }

  let seqTs = 1;
  const nextTs = () => new Date(Date.now() + (seqTs++)).toISOString();

  const pub = (u) => ({
    id: u.id,
    username: u.username,
    bio: u.bio || '',
    created_at: u.created_at,
    games: u.games,
    wins: u.wins,
    games_cricket: u.games_cricket,
    wins_cricket: u.wins_cricket,
    losses_cricket: u.losses_cricket,
    ties_cricket: u.ties_cricket,
    trophies_cricket: u.trophies_cricket,
    peak_trophies_cricket: u.peak_trophies_cricket,
    games_rps: u.games_rps,
    wins_rps: u.wins_rps,
    losses_rps: u.losses_rps,
    ties_rps: u.ties_rps,
    trophies_rps: u.trophies_rps,
    peak_trophies_rps: u.peak_trophies_rps,
    cur_streak: u.cur_streak,
    best_streak: u.best_streak,
    bot_wins_today: u.bot_wins_today,
    bot_wins_date: u.bot_wins_date,
  });

  const clanTotalTrophies = (clanId) => {
    let total = 0;
    for (const m of clanMembers.values()) {
      if (m.clanId !== clanId) continue;
      const u = users.get(m.userId);
      if (u) total += (u.trophies_cricket || 0) + (u.trophies_rps || 0);
    }
    return total;
  };

  const clanMemberCount = (clanId) => {
    let n = 0;
    for (const m of clanMembers.values()) if (m.clanId === clanId) n += 1;
    return n;
  };

  const pubClanSummary = (clanId) => {
    const c = clans.get(clanId);
    if (!c) return null;
    return {
      ...c,
      memberCount: clanMemberCount(clanId),
      totalTrophies: clanTotalTrophies(clanId),
    };
  };

  const attachClan = (u) => {
    if (!u) return null;
    const cm = clanMembers.get(u.id);
    const c = cm ? clans.get(cm.clanId) : null;
    return {
      ...pub(u),
      clan: c ? { id: c.id, tag: c.tag, name: c.name, badge: c.badge, role: cm.role } : null,
    };
  };

  const edge = (a, b) => edges.find((e) => (e.from === a && e.to === b) || (e.from === b && e.to === a));
  const addClanSysMsg = (clanId, text) => {
    clanMessages.push({ id: nextClanMsgId++, clan_id: clanId, user_id: null, username: 'সিস্টেম', kind: 'system', text, created_at: new Date().toISOString() });
  };

  const newUserObj = ({ id, username, passHash = null, salt = null, googleSub = null, email = null }) => {
    const now = new Date().toISOString();
    return {
      id, username, passHash, salt, googleSub, email,
      bio: '', created_at: now,
      games: 0, wins: 0,
      games_cricket: 0, wins_cricket: 0, losses_cricket: 0, ties_cricket: 0,
      trophies_cricket: 0, peak_trophies_cricket: 0, updated_cricket_at: now,
      games_rps: 0, wins_rps: 0, losses_rps: 0, ties_rps: 0,
      trophies_rps: 0, peak_trophies_rps: 0, updated_rps_at: now,
      cur_streak: 0, best_streak: 0,
      bot_wins_today: 0, bot_wins_date: '',
    };
  };

  return {
    kind: 'memory',
    async init() {},
    async createUser({ username, passHash, salt }) {
      const lc = username.toLowerCase();
      if (byName.has(lc)) throw new TakenError();
      const u = newUserObj({ id: nextId++, username, passHash, salt });
      users.set(u.id, u); byName.set(lc, u.id);
      return attachClan(u);
    },
    async findUserByName(username) {
      const id = byName.get(String(username).toLowerCase());
      if (!id) return null;
      const u = users.get(id);
      return { ...attachClan(u), passHash: u.passHash, salt: u.salt };
    },
    async findUserById(id) {
      const u = users.get(Number(id));
      return attachClan(u);
    },
    async findUserByGoogle(sub) {
      const id = byGoogle.get(sub);
      return id ? attachClan(users.get(id)) : null;
    },
    async createGoogleUser({ username, sub, email }) {
      const lc = username.toLowerCase();
      if (byName.has(lc)) throw new TakenError();
      if (byGoogle.has(sub)) return attachClan(users.get(byGoogle.get(sub)));
      const u = newUserObj({ id: nextId++, username, googleSub: sub, email });
      users.set(u.id, u); byName.set(lc, u.id); byGoogle.set(sub, u.id);
      return attachClan(u);
    },
    async updateBio(userId, bio) {
      const u = users.get(Number(userId));
      if (!u) return null;
      u.bio = String(bio ?? '').trim().slice(0, 140);
      return attachClan(u);
    },
    async topPlayers(mode = 'cricket', limit = 50, offset = 0) {
      if (typeof mode === 'number') { limit = mode; mode = 'cricket'; }
      const isRps = mode === 'rps';
      const gKey = isRps ? 'games_rps' : 'games_cricket';
      const wKey = isRps ? 'wins_rps' : 'wins_cricket';
      const tKey = isRps ? 'trophies_rps' : 'trophies_cricket';
      const uKey = isRps ? 'updated_rps_at' : 'updated_cricket_at';
      return [...users.values()]
        .filter((u) => u[gKey] > 0)
        .sort((a, b) => b[tKey] - a[tKey] || a[uKey].localeCompare(b[uKey]) || a.id - b.id)
        .slice(offset, offset + limit)
        .map((u, idx) => ({ ...attachClan(u), games: u[gKey], wins: u[wKey], trophies: u[tKey], rank: offset + idx + 1 }));
    },
    async playerRank(userId, mode = 'cricket') {
      const u = users.get(Number(userId));
      if (!u) return null;
      const isRps = mode === 'rps';
      const gKey = isRps ? 'games_rps' : 'games_cricket';
      const tKey = isRps ? 'trophies_rps' : 'trophies_cricket';
      const uKey = isRps ? 'updated_rps_at' : 'updated_cricket_at';
      if (u[gKey] <= 0) return { rank: null, trophies: u[tKey], games: 0 };
      const sorted = [...users.values()]
        .filter((x) => x[gKey] > 0)
        .sort((a, b) => b[tKey] - a[tKey] || a[uKey].localeCompare(b[uKey]) || a.id - b.id);
      const idx = sorted.findIndex((x) => x.id === u.id);
      return { rank: idx >= 0 ? idx + 1 : null, trophies: u[tKey], games: u[gKey] };
    },
    async createSession(userId, tokenHash) { sessions.set(tokenHash, { userId, at: Date.now() }); },
    async userBySession(tokenHash) {
      const s = sessions.get(tokenHash);
      if (!s || Date.now() - s.at > 60 * 864e5) return null;
      return attachClan(users.get(s.userId));
    },
    async deleteSession(tokenHash) { sessions.delete(tokenHash); },
    async friendsOf(userId) {
      const out = { friends: [], incoming: [], outgoing: [] };
      for (const e of edges) {
        if (e.from !== userId && e.to !== userId) continue;
        const other = users.get(e.from === userId ? e.to : e.from);
        if (!other) continue;
        if (e.status === 'accepted') out.friends.push(attachClan(other));
        else if (e.from === userId) out.outgoing.push(attachClan(other));
        else out.incoming.push(attachClan(other));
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
      return this.applyMatchOutcome({
        userId,
        mode: mode === 'rps' ? 'rps' : 'cricket',
        format: mode === 'rps' ? 'b3' : 'o2',
        result: won ? 'win' : 'loss',
        trophyDelta: won ? 20 : -16,
        breakdown: [],
        opponentId: null,
        opponentName: 'অজানা',
        myScore: '',
        oppScore: '',
        vsBot: false,
        countBotWin: false,
        today: new Date().toISOString().slice(0, 10),
      });
    },

    async applyMatchOutcome({
      userId, mode = 'cricket', format = 'o2', result = 'win',
      trophyDelta = 0, breakdown = [], opponentId = null, opponentName = '',
      myScore = '', oppScore = '', vsBot = false, countBotWin = false, today = new Date().toISOString().slice(0, 10),
    }) {
      const u = users.get(Number(userId));
      if (!u) return null;
      const isRps = mode === 'rps';
      u.games += 1;
      if (result === 'win') u.wins += 1;
      if (isRps) {
        u.games_rps += 1;
        if (result === 'win') u.wins_rps += 1;
        else if (result === 'loss') u.losses_rps += 1;
        else u.ties_rps += 1;
        u.trophies_rps = Math.max(0, u.trophies_rps + trophyDelta);
        if (u.trophies_rps > u.peak_trophies_rps) u.peak_trophies_rps = u.trophies_rps;
        if (trophyDelta !== 0) u.updated_rps_at = nextTs();
      } else {
        u.games_cricket += 1;
        if (result === 'win') u.wins_cricket += 1;
        else if (result === 'loss') u.losses_cricket += 1;
        else u.ties_cricket += 1;
        u.trophies_cricket = Math.max(0, u.trophies_cricket + trophyDelta);
        if (u.trophies_cricket > u.peak_trophies_cricket) u.peak_trophies_cricket = u.trophies_cricket;
        if (trophyDelta !== 0) u.updated_cricket_at = nextTs();
      }
      if (result === 'win') {
        u.cur_streak += 1;
        if (u.cur_streak > u.best_streak) u.best_streak = u.cur_streak;
      } else if (result === 'loss') {
        u.cur_streak = 0;
      }
      if (countBotWin) {
        u.bot_wins_today = u.bot_wins_date === today ? u.bot_wins_today + 1 : 1;
        u.bot_wins_date = today;
      }
      matches.unshift({
        id: nextMatchId++,
        mode, format,
        user_id: u.id,
        opponent_id: opponentId,
        opponent_name: opponentName,
        result,
        trophy_delta: trophyDelta,
        breakdown_json: breakdown,
        my_score: myScore,
        opp_score: oppScore,
        vs_bot: Boolean(vsBot),
        created_at: nextTs(),
      });
      return attachClan(u);
    },

    async countRecentPairMatches(userId, opponentId, windowMs = 3600000) {
      const cutoff = Date.now() - windowMs;
      return matches.filter(
        (m) => m.user_id === userId && m.opponent_id === opponentId && new Date(m.created_at).getTime() >= cutoff,
      ).length;
    },

    async getProfileByUsername(username) {
      const id = byName.get(String(username).toLowerCase());
      if (!id) return null;
      return attachClan(users.get(id));
    },

    async getMatchHistory(username, limit = 20) {
      const id = byName.get(String(username).toLowerCase());
      if (!id) return [];
      return matches.filter((m) => m.user_id === id).slice(0, limit);
    },

    // ------------------ CLANS ------------------
    async getUserClan(userId) {
      const cm = clanMembers.get(Number(userId));
      if (!cm) return null;
      const summary = pubClanSummary(cm.clanId);
      return summary ? { ...summary, role: cm.role } : null;
    },

    async createClan(userId, { name, description = '', badge = 'shield:#ffb533', type = 'open', minTrophies = 0 }) {
      const u = users.get(Number(userId));
      if (!u) throw new ClanError('not_found', 'ব্যবহারকারী পাওয়া যায়নি');
      if (clanMembers.has(u.id)) throw new ClanError('already_in_clan', 'তুমি আগে থেকেই একটি ক্ল্যানে আছ');
      const maxT = Math.max(u.trophies_cricket || 0, u.trophies_rps || 0);
      if (maxT < MIN_CLAN_CREATE_TROPHIES) {
        throw new ClanError('low_rank', `ক্ল্যান খুলতে কমপক্ষে ${MIN_CLAN_CREATE_TROPHIES} ট্রফি (Silver) দরকার`);
      }
      const cleanName = String(name ?? '').trim();
      if (cleanName.length < 3 || cleanName.length > 20) throw new ClanError('bad_name', 'ক্ল্যানের নাম ৩–২০ অক্ষরের হতে হবে');
      const nameLc = cleanName.toLowerCase();
      for (const c of clans.values()) if (c.name_lc === nameLc) throw new ClanError('taken', 'এই নামে একটি ক্ল্যান আগে থেকেই আছে');

      let tag;
      for (;;) {
        tag = makeTag();
        if (![...clans.values()].some((c) => c.tag === tag)) break;
      }
      const clan = {
        id: nextClanId++,
        tag,
        name: cleanName,
        name_lc: nameLc,
        description: String(description ?? '').trim().slice(0, 160),
        badge: String(badge ?? 'shield:#ffb533').slice(0, 40),
        type: ['open', 'invite', 'closed'].includes(type) ? type : 'open',
        min_trophies: Math.max(0, Math.min(5000, Math.floor(Number(minTrophies) || 0))),
        created_at: new Date().toISOString(),
      };
      clans.set(clan.id, clan);
      clanMembers.set(u.id, { userId: u.id, clanId: clan.id, role: 'leader', joinedAt: nextTs() });
      for (let i = clanRequests.length - 1; i >= 0; i--) {
        if (clanRequests[i].userId === u.id) clanRequests.splice(i, 1);
      }
      addClanSysMsg(clan.id, `${u.username} ক্ল্যান তৈরি করেছে`);
      return { ...pubClanSummary(clan.id), role: 'leader' };
    },

    async getClan(clanId, includeRequests = false) {
      const c = clans.get(Number(clanId));
      if (!c) return null;
      const members = [];
      for (const m of clanMembers.values()) {
        if (m.clanId !== c.id) continue;
        const u = users.get(m.userId);
        if (!u) continue;
        members.push({
          ...pub(u),
          role: m.role,
          joined_at: m.joinedAt,
          total_trophies: (u.trophies_cricket || 0) + (u.trophies_rps || 0),
        });
      }
      members.sort((a, b) => (ROLE_ORDER[b.role] - ROLE_ORDER[a.role]) || (b.total_trophies - a.total_trophies) || a.id - b.id);
      const requests = includeRequests
        ? clanRequests
          .filter((r) => r.clanId === c.id)
          .map((r) => { const u = users.get(r.userId); return u ? { ...pub(u), created_at: r.createdAt } : null; })
          .filter(Boolean)
        : [];
      return { ...pubClanSummary(c.id), members, requests };
    },

    async findClanByTag(tag) {
      const norm = String(tag ?? '').trim().toUpperCase();
      const withHash = norm.startsWith('#') ? norm : `#${norm}`;
      for (const c of clans.values()) if (c.tag === withHash) return pubClanSummary(c.id);
      return null;
    },

    async searchClans({ query = '', openOnly = false, maxMinTrophies = null, limit = 25, offset = 0 } = {}) {
      const qStr = String(query ?? '').trim().toLowerCase();
      const list = [];
      for (const c of clans.values()) {
        if (openOnly && c.type !== 'open') continue;
        if (maxMinTrophies !== null && c.min_trophies > maxMinTrophies) continue;
        if (qStr && !c.name_lc.includes(qStr) && !c.tag.toLowerCase().includes(qStr)) continue;
        list.push(pubClanSummary(c.id));
      }
      list.sort((a, b) => b.totalTrophies - a.totalTrophies || b.memberCount - a.memberCount || a.id - b.id);
      return list.slice(offset, offset + limit);
    },

    async joinClan(userId, clanId) {
      const u = users.get(Number(userId));
      const c = clans.get(Number(clanId));
      if (!u || !c) throw new ClanError('not_found', 'ক্ল্যান পাওয়া যায়নি');
      if (clanMembers.has(u.id)) throw new ClanError('already_in_clan', 'তুমি আগে থেকেই একটি ক্ল্যানে আছ');
      if (c.type === 'closed') throw new ClanError('closed', 'এই ক্ল্যানে নতুন সদস্য নেওয়া বন্ধ আছে');
      if (c.type === 'invite') throw new ClanError('invite_only', 'এই ক্ল্যানে যোগ দিতে অনুরোধ পাঠাতে হবে');
      if (clanMemberCount(c.id) >= MAX_CLAN_MEMBERS) throw new ClanError('full', 'ক্ল্যান ভর্তি হয়ে গেছে (সর্বোচ্চ ৩০ জন)');
      const maxT = Math.max(u.trophies_cricket || 0, u.trophies_rps || 0);
      if (maxT < c.min_trophies) throw new ClanError('low_trophies', `কমপক্ষে ${c.min_trophies} ট্রফি লাগবে`);
      clanMembers.set(u.id, { userId: u.id, clanId: c.id, role: 'member', joinedAt: nextTs() });
      for (let i = clanRequests.length - 1; i >= 0; i--) {
        if (clanRequests[i].userId === u.id) clanRequests.splice(i, 1);
      }
      addClanSysMsg(c.id, `${u.username} ক্ল্যানে যোগ দিয়েছে`);
      return { ...pubClanSummary(c.id), role: 'member' };
    },

    async requestJoinClan(userId, clanId) {
      const u = users.get(Number(userId));
      const c = clans.get(Number(clanId));
      if (!u || !c) throw new ClanError('not_found', 'ক্ল্যান পাওয়া যায়নি');
      if (clanMembers.has(u.id)) throw new ClanError('already_in_clan', 'তুমি আগে থেকেই একটি ক্ল্যানে আছ');
      if (c.type === 'closed') throw new ClanError('closed', 'এই ক্ল্যান অনুরোধ নিচ্ছে না');
      if (c.type === 'open') return this.joinClan(userId, clanId);
      const maxT = Math.max(u.trophies_cricket || 0, u.trophies_rps || 0);
      if (maxT < c.min_trophies) throw new ClanError('low_trophies', `কমপক্ষে ${c.min_trophies} ট্রফি লাগবে`);
      if (clanRequests.some((r) => r.userId === u.id && r.clanId === c.id)) {
        throw new ClanError('exists', 'আগেই অনুরোধ পাঠানো আছে');
      }
      clanRequests.push({ userId: u.id, clanId: c.id, createdAt: new Date().toISOString() });
      return { requested: true, clanId: c.id };
    },

    async respondClanRequest(actorId, clanId, targetUserId, accept) {
      const actor = clanMembers.get(Number(actorId));
      if (!actor || actor.clanId !== Number(clanId) || ROLE_ORDER[actor.role] < ROLE_ORDER.co_leader) {
        throw new ClanError('forbidden', 'এই কাজের অনুমতি নেই');
      }
      const idx = clanRequests.findIndex((r) => r.clanId === Number(clanId) && r.userId === Number(targetUserId));
      if (idx < 0) throw new ClanError('not_found', 'অনুরোধ পাওয়া যায়নি');
      clanRequests.splice(idx, 1);
      if (!accept) return { accepted: false };
      const target = users.get(Number(targetUserId));
      if (!target) throw new ClanError('not_found', 'খেলোয়াড় পাওয়া যায়নি');
      if (clanMembers.has(target.id)) throw new ClanError('already_in_clan', 'খেলোয়াড়টি ইতিমধ্যে অন্য ক্ল্যানে আছে');
      if (clanMemberCount(Number(clanId)) >= MAX_CLAN_MEMBERS) throw new ClanError('full', 'ক্ল্যান ভর্তি হয়ে গেছে');
      clanMembers.set(target.id, { userId: target.id, clanId: Number(clanId), role: 'member', joinedAt: nextTs() });
      for (let i = clanRequests.length - 1; i >= 0; i--) {
        if (clanRequests[i].userId === target.id) clanRequests.splice(i, 1);
      }
      addClanSysMsg(Number(clanId), `${target.username} ক্ল্যানে যোগ দিয়েছে`);
      return { accepted: true };
    },

    async leaveClan(userId) {
      const uid = Number(userId);
      const cm = clanMembers.get(uid);
      if (!cm) return null;
      const clanId = cm.clanId;
      const u = users.get(uid);
      clanMembers.delete(uid);
      const remaining = [...clanMembers.values()].filter((m) => m.clanId === clanId);
      if (!remaining.length) {
        clans.delete(clanId);
        for (let i = clanRequests.length - 1; i >= 0; i--) if (clanRequests[i].clanId === clanId) clanRequests.splice(i, 1);
        for (let i = clanMessages.length - 1; i >= 0; i--) if (clanMessages[i].clan_id === clanId) clanMessages.splice(i, 1);
        return { deleted: true, clanId };
      }
      if (u) addClanSysMsg(clanId, `${u.username} ক্ল্যান ছেড়েছে`);
      let newLeaderId = null;
      if (cm.role === 'leader') {
        remaining.sort((a, b) => (ROLE_ORDER[b.role] - ROLE_ORDER[a.role]) || a.joinedAt.localeCompare(b.joinedAt) || a.userId - b.userId);
        remaining[0].role = 'leader';
        newLeaderId = remaining[0].userId;
        const nl = users.get(newLeaderId);
        if (nl) addClanSysMsg(clanId, `${nl.username} নতুন লিডার হয়েছে`);
      }
      return { deleted: false, clanId, newLeaderId };
    },

    async setClanMemberRole(actorId, clanId, targetUserId, newRole) {
      const cid = Number(clanId);
      const aid = Number(actorId);
      const tid = Number(targetUserId);
      const actor = clanMembers.get(aid);
      const target = clanMembers.get(tid);
      if (!actor || actor.clanId !== cid || actor.role !== 'leader') throw new ClanError('forbidden', 'শুধু লিডার পদ পরিবর্তন করতে পারে');
      if (!target || target.clanId !== cid) throw new ClanError('not_found', 'সদস্য পাওয়া যায়নি');
      if (aid === tid) throw new ClanError('invalid', 'নিজের পদ বদলানো যাবে না');
      if (!['leader', 'co_leader', 'elder', 'member'].includes(newRole)) throw new ClanError('invalid', 'অবৈধ পদ');
      const tu = users.get(tid);
      if (newRole === 'leader') {
        actor.role = 'co_leader';
        target.role = 'leader';
        if (tu) addClanSysMsg(cid, `${tu.username}-কে লিডারশিপ দেওয়া হয়েছে`);
      } else {
        target.role = newRole;
        const label = newRole === 'co_leader' ? 'Co-leader' : newRole === 'elder' ? 'Elder' : 'Member';
        if (tu) addClanSysMsg(cid, `${tu.username} এখন ${label}`);
      }
      return true;
    },

    async kickClanMember(actorId, clanId, targetUserId) {
      const cid = Number(clanId);
      const aid = Number(actorId);
      const tid = Number(targetUserId);
      const actor = clanMembers.get(aid);
      const target = clanMembers.get(tid);
      if (!actor || actor.clanId !== cid || ROLE_ORDER[actor.role] < ROLE_ORDER.co_leader) {
        throw new ClanError('forbidden', 'কিক করার অনুমতি নেই');
      }
      if (!target || target.clanId !== cid) throw new ClanError('not_found', 'সদস্য পাওয়া যায়নি');
      if (aid === tid || ROLE_ORDER[actor.role] <= ROLE_ORDER[target.role]) {
        throw new ClanError('forbidden', 'সমান বা উপরের পদের সদস্যকে কিক করা যাবে না');
      }
      const tu = users.get(tid);
      clanMembers.delete(tid);
      if (tu) addClanSysMsg(cid, `${tu.username}-কে ক্ল্যান থেকে সরানো হয়েছে`);
      return true;
    },

    async addClanMessage(clanId, userId, username, text, kind = 'chat') {
      const m = {
        id: nextClanMsgId++,
        clan_id: Number(clanId),
        user_id: userId ? Number(userId) : null,
        username,
        kind,
        text,
        created_at: nextTs(),
      };
      clanMessages.push(m);
      return m;
    },

    async getClanMessages(clanId, limit = 50) {
      const cid = Number(clanId);
      return clanMessages.filter((m) => m.clan_id === cid).slice(-limit);
    },

    // ------------------ DMs, BLOCKS, REPORTS ------------------
    async sendDm(fromId, toId, text) {
      const m = {
        id: nextDmId++,
        from_id: Number(fromId),
        to_id: Number(toId),
        text,
        created_at: nextTs(),
        read_at: null,
      };
      dmMessages.push(m);
      return m;
    },

    async getDmHistory(userId, withId, { beforeId = null, limit = 50 } = {}) {
      const a = Number(userId);
      const b = Number(withId);
      let list = dmMessages.filter(
        (m) => (m.from_id === a && m.to_id === b) || (m.from_id === b && m.to_id === a),
      );
      if (beforeId) list = list.filter((m) => m.id < Number(beforeId));
      return list.slice(-limit);
    },

    async markDmRead(userId, withId) {
      const uid = Number(userId);
      const fid = Number(withId);
      const now = new Date().toISOString();
      let changed = 0;
      for (const m of dmMessages) {
        if (m.to_id === uid && m.from_id === fid && !m.read_at) {
          m.read_at = now;
          changed += 1;
        }
      }
      return changed;
    },

    async getUnreadCounts(userId) {
      const uid = Number(userId);
      const counts = {};
      for (const m of dmMessages) {
        if (m.to_id === uid && !m.read_at) counts[m.from_id] = (counts[m.from_id] || 0) + 1;
      }
      return counts;
    },

    async blockUser(userId, targetId) {
      const uid = Number(userId);
      const tid = Number(targetId);
      if (uid === tid) return;
      if (!blocks.some((b) => b.userId === uid && b.blockedId === tid)) {
        blocks.push({ userId: uid, blockedId: tid, createdAt: new Date().toISOString() });
      }
      await this.removeFriend(uid, tid);
    },

    async unblockUser(userId, targetId) {
      const uid = Number(userId);
      const tid = Number(targetId);
      const i = blocks.findIndex((b) => b.userId === uid && b.blockedId === tid);
      if (i >= 0) blocks.splice(i, 1);
    },

    async isBlocked(a, b) {
      const x = Number(a);
      const y = Number(b);
      return blocks.some((bl) => (bl.userId === x && bl.blockedId === y) || (bl.userId === y && bl.blockedId === x));
    },

    async getBlockedIds(userId) {
      const uid = Number(userId);
      return blocks.filter((b) => b.userId === uid).map((b) => b.blockedId);
    },

    async createReport({ reporterId, targetId, messageId = null, reason = '' }) {
      const r = {
        id: nextReportId++,
        reporter_id: Number(reporterId),
        target_id: Number(targetId),
        message_id: messageId ? Number(messageId) : null,
        reason: String(reason ?? '').trim().slice(0, 200),
        created_at: new Date().toISOString(),
      };
      reports.push(r);
      return r;
    },
  };
}

// ---------------------------------------------------------------- postgres
const SCHEMA = [
  `create table if not exists users (
     id bigserial primary key,
     username text not null,
     username_lc text not null unique,
     pass_hash text,
     salt text,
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
  'alter table users add column if not exists google_sub text unique',
  'alter table users add column if not exists email text',
  'alter table users alter column pass_hash drop not null',
  'alter table users alter column salt drop not null',
  'alter table users add column if not exists games_cricket integer not null default 0',
  'alter table users add column if not exists wins_cricket integer not null default 0',
  'alter table users add column if not exists games_rps integer not null default 0',
  'alter table users add column if not exists wins_rps integer not null default 0',
  'update users set games_cricket = games, wins_cricket = wins where games > 0 and games_cricket = 0 and games_rps = 0',
  // Trophies, peaks, streaks, bot cap, bio
  'alter table users add column if not exists trophies_cricket integer not null default 0',
  'alter table users add column if not exists trophies_rps integer not null default 0',
  'alter table users add column if not exists peak_trophies_cricket integer not null default 0',
  'alter table users add column if not exists peak_trophies_rps integer not null default 0',
  'alter table users add column if not exists losses_cricket integer not null default 0',
  'alter table users add column if not exists ties_cricket integer not null default 0',
  'alter table users add column if not exists losses_rps integer not null default 0',
  'alter table users add column if not exists ties_rps integer not null default 0',
  'alter table users add column if not exists cur_streak integer not null default 0',
  'alter table users add column if not exists best_streak integer not null default 0',
  'alter table users add column if not exists bot_wins_today integer not null default 0',
  "alter table users add column if not exists bot_wins_date text not null default ''",
  "alter table users add column if not exists bio text not null default ''",
  'alter table users add column if not exists updated_cricket_at timestamptz not null default now()',
  'alter table users add column if not exists updated_rps_at timestamptz not null default now()',
  'update users set trophies_cricket = greatest(0, wins_cricket * 25 - (games_cricket - wins_cricket) * 20), peak_trophies_cricket = greatest(0, wins_cricket * 25 - (games_cricket - wins_cricket) * 20) where games_cricket > 0 and trophies_cricket = 0 and peak_trophies_cricket = 0',
  'create index if not exists users_trophies_cricket_idx on users (trophies_cricket desc, updated_cricket_at asc, id asc)',
  'create index if not exists users_trophies_rps_idx on users (trophies_rps desc, updated_rps_at asc, id asc)',
  // Match history
  `create table if not exists matches (
     id bigserial primary key,
     mode text not null,
     format text not null,
     user_id bigint not null references users(id) on delete cascade,
     opponent_id bigint references users(id) on delete set null,
     opponent_name text not null,
     result text not null check (result in ('win','loss','tie')),
     trophy_delta integer not null default 0,
     breakdown_json jsonb not null default '[]'::jsonb,
     my_score text not null default '',
     opp_score text not null default '',
     vs_bot boolean not null default false,
     created_at timestamptz not null default now()
   )`,
  'create index if not exists matches_user_idx on matches (user_id, created_at desc)',
  // Clans
  `create table if not exists clans (
     id bigserial primary key,
     tag text not null unique,
     name text not null,
     name_lc text not null unique,
     description text not null default '',
     badge text not null default 'shield:#ffb533',
     type text not null default 'open' check (type in ('open','invite','closed')),
     min_trophies integer not null default 0,
     created_at timestamptz not null default now()
   )`,
  `create table if not exists clan_members (
     user_id bigint primary key references users(id) on delete cascade,
     clan_id bigint not null references clans(id) on delete cascade,
     role text not null default 'member' check (role in ('leader','co_leader','elder','member')),
     joined_at timestamptz not null default now()
   )`,
  'create index if not exists clan_members_clan_idx on clan_members (clan_id)',
  `create table if not exists clan_requests (
     user_id bigint not null references users(id) on delete cascade,
     clan_id bigint not null references clans(id) on delete cascade,
     created_at timestamptz not null default now(),
     primary key (user_id, clan_id)
   )`,
  `create table if not exists clan_messages (
     id bigserial primary key,
     clan_id bigint not null references clans(id) on delete cascade,
     user_id bigint references users(id) on delete set null,
     username text not null default 'সিস্টেম',
     kind text not null default 'chat',
     text text not null,
     created_at timestamptz not null default now()
   )`,
  'create index if not exists clan_messages_clan_idx on clan_messages (clan_id, id desc)',
  // Direct messages, blocks, reports
  `create table if not exists dm_messages (
     id bigserial primary key,
     from_id bigint not null references users(id) on delete cascade,
     to_id bigint not null references users(id) on delete cascade,
     text text not null,
     created_at timestamptz not null default now(),
     read_at timestamptz
   )`,
  'create index if not exists dm_messages_pair_idx on dm_messages (least(from_id, to_id), greatest(from_id, to_id), created_at desc)',
  'create index if not exists dm_messages_unread_idx on dm_messages (to_id, from_id) where read_at is null',
  `create table if not exists blocks (
     user_id bigint not null references users(id) on delete cascade,
     blocked_id bigint not null references users(id) on delete cascade,
     created_at timestamptz not null default now(),
     primary key (user_id, blocked_id)
   )`,
  `create table if not exists reports (
     id bigserial primary key,
     reporter_id bigint not null references users(id) on delete cascade,
     target_id bigint not null references users(id) on delete cascade,
     message_id bigint,
     reason text not null default '',
     created_at timestamptz not null default now()
   )`,
];

const USER_COLS = [
  'id', 'username', 'bio', 'created_at',
  'games', 'wins',
  'games_cricket', 'wins_cricket', 'losses_cricket', 'ties_cricket', 'trophies_cricket', 'peak_trophies_cricket',
  'games_rps', 'wins_rps', 'losses_rps', 'ties_rps', 'trophies_rps', 'peak_trophies_rps',
  'cur_streak', 'best_streak', 'bot_wins_today', 'bot_wins_date',
].join(', ');

const USER_SELECT_WITH_CLAN = `
  select ${USER_COLS.split(', ').map((c) => `u.${c}`).join(', ')},
         cm.role as clan_role, c.id as clan_id, c.tag as clan_tag, c.name as clan_name, c.badge as clan_badge
  from users u
  left join clan_members cm on cm.user_id = u.id
  left join clans c on c.id = cm.clan_id
`;

export async function createPgStore(connectionString) {
  const pg = (await import('pg')).default;
  const pool = new pg.Pool({ connectionString, max: 5, idleTimeoutMillis: 30000 });
  pool.on('error', (e) => console.error('pg pool error', e.message));
  const q = (text, params) => pool.query(text, params);
  const row = (r) => ({
    id: Number(r.id),
    username: r.username,
    bio: r.bio ?? '',
    created_at: r.created_at,
    games: r.games,
    wins: r.wins,
    games_cricket: r.games_cricket ?? 0,
    wins_cricket: r.wins_cricket ?? 0,
    losses_cricket: r.losses_cricket ?? 0,
    ties_cricket: r.ties_cricket ?? 0,
    trophies_cricket: r.trophies_cricket ?? 0,
    peak_trophies_cricket: r.peak_trophies_cricket ?? 0,
    games_rps: r.games_rps ?? 0,
    wins_rps: r.wins_rps ?? 0,
    losses_rps: r.losses_rps ?? 0,
    ties_rps: r.ties_rps ?? 0,
    trophies_rps: r.trophies_rps ?? 0,
    peak_trophies_rps: r.peak_trophies_rps ?? 0,
    cur_streak: r.cur_streak ?? 0,
    best_streak: r.best_streak ?? 0,
    bot_wins_today: r.bot_wins_today ?? 0,
    bot_wins_date: r.bot_wins_date ?? '',
    clan: r.clan_id ? { id: Number(r.clan_id), tag: r.clan_tag, name: r.clan_name, badge: r.clan_badge, role: r.clan_role } : null,
  });

  const clanSummaryQuery = `
    select c.*, count(cm.user_id)::int as member_count,
           coalesce(sum(u.trophies_cricket + u.trophies_rps), 0)::int as total_trophies
    from clans c
    left join clan_members cm on cm.clan_id = c.id
    left join users u on u.id = cm.user_id
  `;
  const mapClan = (r) => ({
    id: Number(r.id),
    tag: r.tag,
    name: r.name,
    description: r.description,
    badge: r.badge,
    type: r.type,
    min_trophies: r.min_trophies,
    created_at: r.created_at,
    memberCount: Number(r.member_count ?? 0),
    totalTrophies: Number(r.total_trophies ?? 0),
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
      const r = await q(
        `select ${USER_COLS.split(', ').map((c) => `u.${c}`).join(', ')},
                cm.role as clan_role, c.id as clan_id, c.tag as clan_tag, c.name as clan_name, c.badge as clan_badge,
                u.pass_hash, u.salt
         from users u
         left join clan_members cm on cm.user_id = u.id
         left join clans c on c.id = cm.clan_id
         where u.username_lc = $1`,
        [String(username).toLowerCase()],
      );
      if (!r.rows[0]) return null;
      const u = r.rows[0];
      return { ...row(u), passHash: u.pass_hash, salt: u.salt };
    },
    async findUserById(id) {
      const r = await q(`${USER_SELECT_WITH_CLAN} where u.id = $1`, [id]);
      return r.rows[0] ? row(r.rows[0]) : null;
    },
    async findUserByGoogle(sub) {
      const r = await q(`${USER_SELECT_WITH_CLAN} where u.google_sub = $1`, [sub]);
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
          const ex = await q(`${USER_SELECT_WITH_CLAN} where u.google_sub = $1`, [sub]);
          if (ex.rows[0]) return row(ex.rows[0]);
          throw new TakenError();
        }
        throw e;
      }
    },
    async updateBio(userId, bio) {
      await q('update users set bio = $2 where id = $1', [userId, String(bio ?? '').trim().slice(0, 140)]);
      return this.findUserById(userId);
    },
    async topPlayers(mode = 'cricket', limit = 50, offset = 0) {
      if (typeof mode === 'number') { limit = mode; mode = 'cricket'; }
      const isRps = mode === 'rps';
      const gCol = isRps ? 'games_rps' : 'games_cricket';
      const wCol = isRps ? 'wins_rps' : 'wins_cricket';
      const tCol = isRps ? 'trophies_rps' : 'trophies_cricket';
      const uCol = isRps ? 'updated_rps_at' : 'updated_cricket_at';
      const r = await q(
        `${USER_SELECT_WITH_CLAN} where u.${gCol} > 0 order by u.${tCol} desc, u.${uCol} asc, u.id asc limit $1 offset $2`,
        [limit, offset],
      );
      return r.rows.map((x, idx) => ({ ...row(x), games: x[gCol], wins: x[wCol], trophies: x[tCol], rank: offset + idx + 1 }));
    },
    async playerRank(userId, mode = 'cricket') {
      const u = await this.findUserById(userId);
      if (!u) return null;
      const isRps = mode === 'rps';
      const gCol = isRps ? 'games_rps' : 'games_cricket';
      const tCol = isRps ? 'trophies_rps' : 'trophies_cricket';
      const uCol = isRps ? 'updated_rps_at' : 'updated_cricket_at';
      if (u[gCol] <= 0) return { rank: null, trophies: u[tCol], games: 0 };
      const r = await q(
        `select 1 + count(*)::int as rk from users x
         join users me on me.id = $1
         where x.${gCol} > 0
           and (x.${tCol} > me.${tCol}
                or (x.${tCol} = me.${tCol} and x.${uCol} < me.${uCol})
                or (x.${tCol} = me.${tCol} and x.${uCol} = me.${uCol} and x.id < me.id))`,
        [userId],
      );
      return { rank: r.rows[0]?.rk ?? 1, trophies: u[tCol], games: u[gCol] };
    },
    async createSession(userId, tokenHash) {
      await q('insert into sessions (token_hash, user_id) values ($1,$2) on conflict do nothing', [tokenHash, userId]);
    },
    async userBySession(tokenHash) {
      const r = await q(
        `select ${USER_COLS.split(', ').map((c) => `u.${c}`).join(', ')},
                cm.role as clan_role, c.id as clan_id, c.tag as clan_tag, c.name as clan_name, c.badge as clan_badge
         from sessions s
         join users u on u.id = s.user_id
         left join clan_members cm on cm.user_id = u.id
         left join clans c on c.id = cm.clan_id
         where s.token_hash = $1 and s.created_at > now() - interval '60 days'`,
        [tokenHash],
      );
      return r.rows[0] ? row(r.rows[0]) : null;
    },
    async deleteSession(tokenHash) { await q('delete from sessions where token_hash = $1', [tokenHash]); },
    async friendsOf(userId) {
      const r = await q(
        `select ${USER_COLS.split(', ').map((c) => `u.${c}`).join(', ')},
                cm.role as clan_role, c.id as clan_id, c.tag as clan_tag, c.name as clan_name, c.badge as clan_badge,
                f.status, (f.user_id = $1) as outgoing
         from friendships f
         join users u on u.id = case when f.user_id = $1 then f.friend_id else f.user_id end
         left join clan_members cm on cm.user_id = u.id
         left join clans c on c.id = cm.clan_id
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
      return this.applyMatchOutcome({
        userId,
        mode: mode === 'rps' ? 'rps' : 'cricket',
        format: mode === 'rps' ? 'b3' : 'o2',
        result: won ? 'win' : 'loss',
        trophyDelta: won ? 20 : -16,
        breakdown: [],
        opponentId: null,
        opponentName: 'অজানা',
        myScore: '',
        oppScore: '',
        vsBot: false,
        countBotWin: false,
        today: new Date().toISOString().slice(0, 10),
      });
    },
    async applyMatchOutcome({
      userId, mode = 'cricket', format = 'o2', result = 'win',
      trophyDelta = 0, breakdown = [], opponentId = null, opponentName = '',
      myScore = '', oppScore = '', vsBot = false, countBotWin = false, today = new Date().toISOString().slice(0, 10),
    }) {
      const isRps = mode === 'rps';
      const gCol = isRps ? 'games_rps' : 'games_cricket';
      const wCol = isRps ? 'wins_rps' : 'wins_cricket';
      const lCol = isRps ? 'losses_rps' : 'losses_cricket';
      const tieCol = isRps ? 'ties_rps' : 'ties_cricket';
      const tCol = isRps ? 'trophies_rps' : 'trophies_cricket';
      const peakCol = isRps ? 'peak_trophies_rps' : 'peak_trophies_cricket';
      const updCol = isRps ? 'updated_rps_at' : 'updated_cricket_at';
      const isWin = result === 'win' ? 1 : 0;
      const isLoss = result === 'loss' ? 1 : 0;
      const isTie = result === 'tie' ? 1 : 0;

      const r = await q(
        `update users set
           games = games + 1,
           wins = wins + $3,
           ${gCol} = ${gCol} + 1,
           ${wCol} = ${wCol} + $3,
           ${lCol} = ${lCol} + $4,
           ${tieCol} = ${tieCol} + $5,
           ${tCol} = greatest(0, ${tCol} + $2),
           ${peakCol} = greatest(${peakCol}, greatest(0, ${tCol} + $2)),
           ${updCol} = case when $2 <> 0 then now() else ${updCol} end,
           cur_streak = case when $3 = 1 then cur_streak + 1 when $4 = 1 then 0 else cur_streak end,
           best_streak = greatest(best_streak, case when $3 = 1 then cur_streak + 1 else best_streak end),
           bot_wins_today = case when $6 then (case when bot_wins_date = $7 then bot_wins_today + 1 else 1 end) else bot_wins_today end,
           bot_wins_date = case when $6 then $7 else bot_wins_date end
         where id = $1
         returning id`,
        [userId, trophyDelta, isWin, isLoss, isTie, Boolean(countBotWin), today],
      );
      if (!r.rows[0]) return null;
      await q(
        `insert into matches (mode, format, user_id, opponent_id, opponent_name, result, trophy_delta, breakdown_json, my_score, opp_score, vs_bot)
         values ($1,$2,$3,$4,$5,$6,$7,$8::jsonb,$9,$10,$11)`,
        [mode, format, userId, opponentId, opponentName, result, trophyDelta, JSON.stringify(breakdown), myScore, oppScore, Boolean(vsBot)],
      );
      return this.findUserById(userId);
    },
    async countRecentPairMatches(userId, opponentId, windowMs = 3600000) {
      const since = new Date(Date.now() - windowMs).toISOString();
      const r = await q(
        'select count(*)::int as cnt from matches where user_id = $1 and opponent_id = $2 and created_at >= $3',
        [userId, opponentId, since],
      );
      return r.rows[0]?.cnt ?? 0;
    },
    async getProfileByUsername(username) {
      const r = await q(`${USER_SELECT_WITH_CLAN} where u.username_lc = $1`, [String(username).toLowerCase()]);
      return r.rows[0] ? row(r.rows[0]) : null;
    },
    async getMatchHistory(username, limit = 20) {
      const r = await q(
        `select m.* from matches m join users u on u.id = m.user_id
         where u.username_lc = $1 order by m.created_at desc, m.id desc limit $2`,
        [String(username).toLowerCase(), limit],
      );
      return r.rows.map((m) => ({
        ...m,
        id: Number(m.id),
        user_id: Number(m.user_id),
        opponent_id: m.opponent_id ? Number(m.opponent_id) : null,
        breakdown_json: typeof m.breakdown_json === 'string' ? JSON.parse(m.breakdown_json) : (m.breakdown_json ?? []),
      }));
    },

    // ------------------ CLANS ------------------
    async getUserClan(userId) {
      const r = await q(
        `${clanSummaryQuery} where c.id = (select clan_id from clan_members where user_id = $1) group by c.id`,
        [userId],
      );
      if (!r.rows[0]) return null;
      const roleRes = await q('select role from clan_members where user_id = $1', [userId]);
      return { ...mapClan(r.rows[0]), role: roleRes.rows[0]?.role ?? 'member' };
    },
    async createClan(userId, { name, description = '', badge = 'shield:#ffb533', type = 'open', minTrophies = 0 }) {
      const u = await this.findUserById(userId);
      if (!u) throw new ClanError('not_found', 'ব্যবহারকারী পাওয়া যায়নি');
      if (u.clan) throw new ClanError('already_in_clan', 'তুমি আগে থেকেই একটি ক্ল্যানে আছ');
      const maxT = Math.max(u.trophies_cricket || 0, u.trophies_rps || 0);
      if (maxT < MIN_CLAN_CREATE_TROPHIES) {
        throw new ClanError('low_rank', `ক্ল্যান খুলতে কমপক্ষে ${MIN_CLAN_CREATE_TROPHIES} ট্রফি (Silver) দরকার`);
      }
      const cleanName = String(name ?? '').trim();
      if (cleanName.length < 3 || cleanName.length > 20) throw new ClanError('bad_name', 'ক্ল্যানের নাম ৩–২০ অক্ষরের হতে হবে');
      const cleanDesc = String(description ?? '').trim().slice(0, 160);
      const cleanBadge = String(badge ?? 'shield:#ffb533').slice(0, 40);
      const cleanType = ['open', 'invite', 'closed'].includes(type) ? type : 'open';
      const minT = Math.max(0, Math.min(5000, Math.floor(Number(minTrophies) || 0)));

      let clan = null;
      for (let i = 0; i < 8 && !clan; i++) {
        const tag = makeTag();
        try {
          const r = await q(
            'insert into clans (tag, name, name_lc, description, badge, type, min_trophies) values ($1,$2,$3,$4,$5,$6,$7) returning *',
            [tag, cleanName, cleanName.toLowerCase(), cleanDesc, cleanBadge, cleanType, minT],
          );
          clan = r.rows[0];
        } catch (e) {
          if (e.code === '23505' && e.constraint?.includes('name')) throw new ClanError('taken', 'এই নামে একটি ক্ল্যান আগে থেকেই আছে');
          if (e.code !== '23505') throw e;
        }
      }
      if (!clan) throw new ClanError('tag_fail', 'ক্ল্যান তৈরি করা যায়নি');
      await q("insert into clan_members (user_id, clan_id, role) values ($1,$2,'leader')", [userId, clan.id]);
      await q('delete from clan_requests where user_id = $1', [userId]);
      await q("insert into clan_messages (clan_id, user_id, username, kind, text) values ($1,null,'সিস্টেম','system',$2)", [clan.id, `${u.username} ক্ল্যান তৈরি করেছে`]);
      return this.getUserClan(userId);
    },
    async getClan(clanId, includeRequests = false) {
      const cr = await q(`${clanSummaryQuery} where c.id = $1 group by c.id`, [clanId]);
      if (!cr.rows[0]) return null;
      const mr = await q(
        `select ${USER_COLS.split(', ').map((c) => `u.${c}`).join(', ')},
                cm.role, cm.joined_at, (u.trophies_cricket + u.trophies_rps) as total_trophies
         from clan_members cm join users u on u.id = cm.user_id
         where cm.clan_id = $1
         order by case cm.role when 'leader' then 3 when 'co_leader' then 2 when 'elder' then 1 else 0 end desc,
                  total_trophies desc, u.id asc`,
        [clanId],
      );
      let requests = [];
      if (includeRequests) {
        const rr = await q(
          `select ${USER_COLS.split(', ').map((c) => `u.${c}`).join(', ')}, r.created_at as req_at
           from clan_requests r join users u on u.id = r.user_id
           where r.clan_id = $1 order by r.created_at asc`,
          [clanId],
        );
        requests = rr.rows.map((x) => ({ ...row(x), created_at: x.req_at }));
      }
      return {
        ...mapClan(cr.rows[0]),
        members: mr.rows.map((x) => ({ ...row(x), role: x.role, joined_at: x.joined_at, total_trophies: x.total_trophies })),
        requests,
      };
    },
    async findClanByTag(tag) {
      const norm = String(tag ?? '').trim().toUpperCase();
      const withHash = norm.startsWith('#') ? norm : `#${norm}`;
      const r = await q(`${clanSummaryQuery} where c.tag = $1 group by c.id`, [withHash]);
      return r.rows[0] ? mapClan(r.rows[0]) : null;
    },
    async searchClans({ query = '', openOnly = false, maxMinTrophies = null, limit = 25, offset = 0 } = {}) {
      const conds = [];
      const params = [];
      if (openOnly) conds.push("c.type = 'open'");
      if (maxMinTrophies !== null) { params.push(maxMinTrophies); conds.push(`c.min_trophies <= $${params.length}`); }
      const qStr = String(query ?? '').trim().toLowerCase();
      if (qStr) {
        params.push(`%${qStr}%`);
        conds.push(`(c.name_lc like $${params.length} or lower(c.tag) like $${params.length})`);
      }
      const where = conds.length ? `where ${conds.join(' and ')}` : '';
      params.push(limit, offset);
      const r = await q(
        `${clanSummaryQuery} ${where} group by c.id order by total_trophies desc, member_count desc, c.id asc limit $${params.length - 1} offset $${params.length}`,
        params,
      );
      return r.rows.map(mapClan);
    },
    async joinClan(userId, clanId) {
      const u = await this.findUserById(userId);
      const cr = await q(`${clanSummaryQuery} where c.id = $1 group by c.id`, [clanId]);
      const c = cr.rows[0] ? mapClan(cr.rows[0]) : null;
      if (!u || !c) throw new ClanError('not_found', 'ক্ল্যান পাওয়া যায়নি');
      if (u.clan) throw new ClanError('already_in_clan', 'তুমি আগে থেকেই একটি ক্ল্যানে আছ');
      if (c.type === 'closed') throw new ClanError('closed', 'এই ক্ল্যানে নতুন সদস্য নেওয়া বন্ধ আছে');
      if (c.type === 'invite') throw new ClanError('invite_only', 'এই ক্ল্যানে যোগ দিতে অনুরোধ পাঠাতে হবে');
      if (c.memberCount >= MAX_CLAN_MEMBERS) throw new ClanError('full', 'ক্ল্যান ভর্তি হয়ে গেছে (সর্বোচ্চ ৩০ জন)');
      const maxT = Math.max(u.trophies_cricket || 0, u.trophies_rps || 0);
      if (maxT < c.min_trophies) throw new ClanError('low_trophies', `কমপক্ষে ${c.min_trophies} ট্রফি লাগবে`);
      await q("insert into clan_members (user_id, clan_id, role) values ($1,$2,'member')", [userId, clanId]);
      await q('delete from clan_requests where user_id = $1', [userId]);
      await q("insert into clan_messages (clan_id, user_id, username, kind, text) values ($1,null,'সিস্টেম','system',$2)", [clanId, `${u.username} ক্ল্যানে যোগ দিয়েছে`]);
      return this.getUserClan(userId);
    },
    async requestJoinClan(userId, clanId) {
      const u = await this.findUserById(userId);
      const cr = await q(`${clanSummaryQuery} where c.id = $1 group by c.id`, [clanId]);
      const c = cr.rows[0] ? mapClan(cr.rows[0]) : null;
      if (!u || !c) throw new ClanError('not_found', 'ক্ল্যান পাওয়া যায়নি');
      if (u.clan) throw new ClanError('already_in_clan', 'তুমি আগে থেকেই একটি ক্ল্যানে আছ');
      if (c.type === 'closed') throw new ClanError('closed', 'এই ক্ল্যান অনুরোধ নিচ্ছে না');
      if (c.type === 'open') return this.joinClan(userId, clanId);
      const maxT = Math.max(u.trophies_cricket || 0, u.trophies_rps || 0);
      if (maxT < c.min_trophies) throw new ClanError('low_trophies', `কমপক্ষে ${c.min_trophies} ট্রফি লাগবে`);
      const ins = await q('insert into clan_requests (user_id, clan_id) values ($1,$2) on conflict do nothing returning user_id', [userId, clanId]);
      if (!ins.rowCount) throw new ClanError('exists', 'আগেই অনুরোধ পাঠানো আছে');
      return { requested: true, clanId: Number(clanId) };
    },
    async respondClanRequest(actorId, clanId, targetUserId, accept) {
      const ar = await q('select role from clan_members where user_id = $1 and clan_id = $2', [actorId, clanId]);
      if (!ar.rows[0] || ROLE_ORDER[ar.rows[0].role] < ROLE_ORDER.co_leader) {
        throw new ClanError('forbidden', 'এই কাজের অনুমতি নেই');
      }
      const del = await q('delete from clan_requests where clan_id = $1 and user_id = $2 returning user_id', [clanId, targetUserId]);
      if (!del.rowCount) throw new ClanError('not_found', 'অনুরোধ পাওয়া যায়নি');
      if (!accept) return { accepted: false };
      const target = await this.findUserById(targetUserId);
      if (!target) throw new ClanError('not_found', 'খেলোয়াড় পাওয়া যায়নি');
      if (target.clan) throw new ClanError('already_in_clan', 'খেলোয়াড়টি ইতিমধ্যে অন্য ক্ল্যানে আছে');
      const cnt = await q('select count(*)::int as c from clan_members where clan_id = $1', [clanId]);
      if ((cnt.rows[0]?.c ?? 0) >= MAX_CLAN_MEMBERS) throw new ClanError('full', 'ক্ল্যান ভর্তি হয়ে গেছে');
      await q("insert into clan_members (user_id, clan_id, role) values ($1,$2,'member')", [targetUserId, clanId]);
      await q('delete from clan_requests where user_id = $1', [targetUserId]);
      await q("insert into clan_messages (clan_id, user_id, username, kind, text) values ($1,null,'সিস্টেম','system',$2)", [clanId, `${target.username} ক্ল্যানে যোগ দিয়েছে`]);
      return { accepted: true };
    },
    async leaveClan(userId) {
      const cur = await q('select cm.clan_id, cm.role, u.username from clan_members cm join users u on u.id = cm.user_id where cm.user_id = $1', [userId]);
      if (!cur.rows[0]) return null;
      const { clan_id: clanId, role, username } = cur.rows[0];
      await q('delete from clan_members where user_id = $1', [userId]);
      const rem = await q(
        `select cm.user_id, u.username from clan_members cm join users u on u.id = cm.user_id
         where cm.clan_id = $1
         order by case cm.role when 'leader' then 3 when 'co_leader' then 2 when 'elder' then 1 else 0 end desc,
                  cm.joined_at asc, cm.user_id asc limit 1`,
        [clanId],
      );
      if (!rem.rows[0]) {
        await q('delete from clans where id = $1', [clanId]);
        return { deleted: true, clanId: Number(clanId) };
      }
      await q("insert into clan_messages (clan_id, user_id, username, kind, text) values ($1,null,'সিস্টেম','system',$2)", [clanId, `${username} ক্ল্যান ছেড়েছে`]);
      let newLeaderId = null;
      if (role === 'leader') {
        newLeaderId = Number(rem.rows[0].user_id);
        await q("update clan_members set role = 'leader' where user_id = $1", [newLeaderId]);
        await q("insert into clan_messages (clan_id, user_id, username, kind, text) values ($1,null,'সিস্টেম','system',$2)", [clanId, `${rem.rows[0].username} নতুন লিডার হয়েছে`]);
      }
      return { deleted: false, clanId: Number(clanId), newLeaderId };
    },
    async setClanMemberRole(actorId, clanId, targetUserId, newRole) {
      const ar = await q('select role from clan_members where user_id = $1 and clan_id = $2', [actorId, clanId]);
      if (!ar.rows[0] || ar.rows[0].role !== 'leader') throw new ClanError('forbidden', 'শুধু লিডার পদ পরিবর্তন করতে পারে');
      if (Number(actorId) === Number(targetUserId)) throw new ClanError('invalid', 'নিজের পদ বদলানো যাবে না');
      const tr = await q('select cm.role, u.username from clan_members cm join users u on u.id = cm.user_id where cm.user_id = $1 and cm.clan_id = $2', [targetUserId, clanId]);
      if (!tr.rows[0]) throw new ClanError('not_found', 'সদস্য পাওয়া যায়নি');
      if (!['leader', 'co_leader', 'elder', 'member'].includes(newRole)) throw new ClanError('invalid', 'অবৈধ পদ');
      const targetName = tr.rows[0].username;
      if (newRole === 'leader') {
        await q("update clan_members set role = 'co_leader' where user_id = $1", [actorId]);
        await q("update clan_members set role = 'leader' where user_id = $1", [targetUserId]);
        await q("insert into clan_messages (clan_id, user_id, username, kind, text) values ($1,null,'সিস্টেম','system',$2)", [clanId, `${targetName}-কে লিডারশিপ দেওয়া হয়েছে`]);
      } else {
        await q('update clan_members set role = $2 where user_id = $1', [targetUserId, newRole]);
        const label = newRole === 'co_leader' ? 'Co-leader' : newRole === 'elder' ? 'Elder' : 'Member';
        await q("insert into clan_messages (clan_id, user_id, username, kind, text) values ($1,null,'সিস্টেম','system',$2)", [clanId, `${targetName} এখন ${label}`]);
      }
      return true;
    },
    async kickClanMember(actorId, clanId, targetUserId) {
      const ar = await q('select role from clan_members where user_id = $1 and clan_id = $2', [actorId, clanId]);
      if (!ar.rows[0] || ROLE_ORDER[ar.rows[0].role] < ROLE_ORDER.co_leader) throw new ClanError('forbidden', 'কিক করার অনুমতি নেই');
      const tr = await q('select cm.role, u.username from clan_members cm join users u on u.id = cm.user_id where cm.user_id = $1 and cm.clan_id = $2', [targetUserId, clanId]);
      if (!tr.rows[0]) throw new ClanError('not_found', 'সদস্য পাওয়া যায়নি');
      if (Number(actorId) === Number(targetUserId) || ROLE_ORDER[ar.rows[0].role] <= ROLE_ORDER[tr.rows[0].role]) {
        throw new ClanError('forbidden', 'সমান বা উপরের পদের সদস্যকে কিক করা যাবে না');
      }
      await q('delete from clan_members where user_id = $1 and clan_id = $2', [targetUserId, clanId]);
      await q("insert into clan_messages (clan_id, user_id, username, kind, text) values ($1,null,'সিস্টেম','system',$2)", [clanId, `${tr.rows[0].username}-কে ক্ল্যান থেকে সরানো হয়েছে`]);
      return true;
    },
    async addClanMessage(clanId, userId, username, text, kind = 'chat') {
      const r = await q(
        'insert into clan_messages (clan_id, user_id, username, kind, text) values ($1,$2,$3,$4,$5) returning *',
        [clanId, userId ?? null, username, kind, text],
      );
      const m = r.rows[0];
      return { ...m, id: Number(m.id), clan_id: Number(m.clan_id), user_id: m.user_id ? Number(m.user_id) : null };
    },
    async getClanMessages(clanId, limit = 50) {
      const r = await q(
        'select * from (select * from clan_messages where clan_id = $1 order by id desc limit $2) t order by id asc',
        [clanId, limit],
      );
      return r.rows.map((m) => ({ ...m, id: Number(m.id), clan_id: Number(m.clan_id), user_id: m.user_id ? Number(m.user_id) : null }));
    },

    // ------------------ DMs, BLOCKS, REPORTS ------------------
    async sendDm(fromId, toId, text) {
      const r = await q(
        'insert into dm_messages (from_id, to_id, text) values ($1,$2,$3) returning *',
        [fromId, toId, text],
      );
      const m = r.rows[0];
      return { ...m, id: Number(m.id), from_id: Number(m.from_id), to_id: Number(m.to_id) };
    },
    async getDmHistory(userId, withId, { beforeId = null, limit = 50 } = {}) {
      const r = beforeId
        ? await q(
          `select * from (
             select * from dm_messages
             where ((from_id = $1 and to_id = $2) or (from_id = $2 and to_id = $1)) and id < $3
             order by id desc limit $4
           ) t order by id asc`,
          [userId, withId, beforeId, limit],
        )
        : await q(
          `select * from (
             select * from dm_messages
             where (from_id = $1 and to_id = $2) or (from_id = $2 and to_id = $1)
             order by id desc limit $3
           ) t order by id asc`,
          [userId, withId, limit],
        );
      return r.rows.map((m) => ({ ...m, id: Number(m.id), from_id: Number(m.from_id), to_id: Number(m.to_id) }));
    },
    async markDmRead(userId, withId) {
      const r = await q(
        'update dm_messages set read_at = now() where to_id = $1 and from_id = $2 and read_at is null',
        [userId, withId],
      );
      return r.rowCount;
    },
    async getUnreadCounts(userId) {
      const r = await q(
        'select from_id, count(*)::int as cnt from dm_messages where to_id = $1 and read_at is null group by from_id',
        [userId],
      );
      const counts = {};
      for (const x of r.rows) counts[Number(x.from_id)] = x.cnt;
      return counts;
    },
    async blockUser(userId, targetId) {
      if (Number(userId) === Number(targetId)) return;
      await q('insert into blocks (user_id, blocked_id) values ($1,$2) on conflict do nothing', [userId, targetId]);
      await this.removeFriend(userId, targetId);
    },
    async unblockUser(userId, targetId) {
      await q('delete from blocks where user_id = $1 and blocked_id = $2', [userId, targetId]);
    },
    async isBlocked(a, b) {
      const r = await q(
        'select 1 from blocks where (user_id = $1 and blocked_id = $2) or (user_id = $2 and blocked_id = $1)',
        [a, b],
      );
      return r.rowCount > 0;
    },
    async getBlockedIds(userId) {
      const r = await q('select blocked_id from blocks where user_id = $1', [userId]);
      return r.rows.map((x) => Number(x.blocked_id));
    },
    async createReport({ reporterId, targetId, messageId = null, reason = '' }) {
      const r = await q(
        'insert into reports (reporter_id, target_id, message_id, reason) values ($1,$2,$3,$4) returning *',
        [reporterId, targetId, messageId ?? null, String(reason ?? '').trim().slice(0, 200)],
      );
      return { ...r.rows[0], id: Number(r.rows[0].id) };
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
