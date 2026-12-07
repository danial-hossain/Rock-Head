// Accounts, friends, presence, trophies, clans, DMs, blocks & reports.
import crypto from 'node:crypto';
import { TakenError, ClanError } from './store.js';
import { rankOf } from './rank.js';
import { calculateTrophyDelta, BOT_DAILY_WIN_CAP } from './trophy.js';

const USERNAME_RE = /^[A-Za-z0-9_]{3,16}$/;
const sha = (s) => crypto.createHash('sha256').update(s).digest('hex');
const scrypt = (pw, salt) =>
  new Promise((res, rej) => crypto.scrypt(pw, salt, 64, (e, k) => (e ? rej(e) : res(k.toString('hex')))));

const BAD_WORDS_RE = /\b(fuck|shit|bitch|asshole|bastard|dick|cunt|madarchod|bhenchod|chutiya|bokachoda|khanki|magi)\b/gi;
export function cleanChatText(raw, maxLen = 300) {
  const s = String(raw ?? '').replace(/[\u0000-\u001f\u007f]/g, ' ').trim();
  if (!s || s.length > maxLen) return null;
  return s.replace(BAD_WORDS_RE, '***');
}

// a valid in-game username (3–16 of A-Z a-z 0-9 _) from a Google profile
export function googleUsername(p) {
  const raw = String(p.given_name || p.name || String(p.email || '').split('@')[0] || '')
    .normalize('NFKD').replace(/[^A-Za-z0-9_]+/g, '_').replace(/^_+|_+$/g, '').slice(0, 16);
  return raw.length >= 3 ? raw : `player_${String(p.sub).slice(-6)}`;
}

export class Social {
  constructor(io, store) {
    this.io = io;
    this.store = store;
    this.online = new Map(); // userId -> Set(socket)
    this.msgRates = new Map(); // userId -> { last: number, times: number[] }
    this.verifyGoogle = null; // set by index.js when GOOGLE_CLIENT_ID is configured
  }

  isOnline(id) { return (this.online.get(id)?.size ?? 0) > 0; }
  isBusy(id) { return [...(this.online.get(id) ?? [])].some((s) => s.data.room); }
  notice(socket, text, kind = 'info') { socket.emit('notice', { text, kind }); }

  checkMsgRate(userId) {
    const now = Date.now();
    let rec = this.msgRates.get(userId);
    if (!rec) { rec = { last: 0, times: [] }; this.msgRates.set(userId, rec); }
    if (now - rec.last < 1000) return 'ধীরে পাঠাও (প্রতি সেকেন্ডে ১টি মেসেজ)';
    while (rec.times.length && now - rec.times[0] > 60000) rec.times.shift();
    if (rec.times.length >= 30) return 'অনেক দ্রুত মেসেজ পাঠিয়েছ, একটু অপেক্ষা করো';
    rec.last = now;
    rec.times.push(now);
    return null;
  }

  emitToUser(userId, ev, payload) {
    for (const s of this.online.get(userId) ?? []) s.emit(ev, payload);
  }

  joinClanRoom(userId, clanId) {
    if (!clanId) return;
    for (const s of this.online.get(userId) ?? []) s.join(`clan:${clanId}`);
  }

  leaveClanRoom(userId, clanId) {
    if (!clanId) return;
    for (const s of this.online.get(userId) ?? []) s.leave(`clan:${clanId}`);
  }

  attach(socket) {
    const guard = (fn, needAuth = true) => async (d = {}, ack) => {
      try {
        if (needAuth && !socket.data.user) return this.notice(socket, 'আগে লগইন করো', 'warn');
        await fn(d, ack);
      } catch (e) {
        if (e instanceof ClanError) {
          this.notice(socket, e.message, 'warn');
          if (typeof ack === 'function') ack({ ok: false, error: e.message, code: e.code });
          return;
        }
        console.error('social error', e);
        this.notice(socket, 'কিছু একটা ভুল হয়েছে, আবার চেষ্টা করো', 'error');
        if (typeof ack === 'function') ack({ ok: false, error: 'server_error' });
      }
    };

    // Auth
    socket.on('auth:register', guard((d) => this.register(socket, d), false));
    socket.on('auth:login', guard((d) => this.login(socket, d), false));
    socket.on('auth:resume', guard((d) => this.resume(socket, d), false));
    socket.on('auth:google', guard((d) => this.google(socket, d), false));
    socket.on('auth:logout', guard(() => this.logout(socket), false));
    socket.on('profile:bio', guard((d) => this.updateBio(socket, d)));

    // Friends
    socket.on('friend:list', guard(() => this.sendFriends(socket)));
    socket.on('friend:request', guard((d) => this.request(socket, d)));
    socket.on('friend:accept', guard((d) => this.respond(socket, d, true)));
    socket.on('friend:decline', guard((d) => this.respond(socket, d, false)));
    socket.on('friend:remove', guard((d) => this.remove(socket, d)));
    socket.on('friend:invite', guard((d) => this.invite(socket, d)));

    // DMs, Blocks, Reports
    socket.on('dm:send', guard((d, ack) => this.sendDm(socket, d, ack)));
    socket.on('dm:history', guard((d, ack) => this.dmHistory(socket, d, ack)));
    socket.on('dm:read', guard((d) => this.dmRead(socket, d)));
    socket.on('dm:typing', guard((d) => this.dmTyping(socket, d)));
    socket.on('user:block', guard((d) => this.block(socket, d)));
    socket.on('user:unblock', guard((d) => this.unblock(socket, d)));
    socket.on('user:report', guard((d) => this.report(socket, d)));

    // Clans
    socket.on('clan:info', guard((d, ack) => this.clanInfo(socket, d, ack)));
    socket.on('clan:list', guard((d, ack) => this.clanSearch(socket, d, ack)));
    socket.on('clan:search', guard((d, ack) => this.clanSearch(socket, d, ack)));
    socket.on('clan:create', guard((d, ack) => this.clanCreate(socket, d, ack)));
    socket.on('clan:join', guard((d, ack) => this.clanJoin(socket, d, ack)));
    socket.on('clan:request', guard((d, ack) => this.clanRequest(socket, d, ack)));
    socket.on('clan:accept', guard((d, ack) => this.clanRespond(socket, d, true, ack)));
    socket.on('clan:reject', guard((d, ack) => this.clanRespond(socket, d, false, ack)));
    socket.on('clan:leave', guard((d, ack) => this.clanLeave(socket, ack)));
    socket.on('clan:promote', guard((d, ack) => this.clanSetRole(socket, d, ack)));
    socket.on('clan:demote', guard((d, ack) => this.clanSetRole(socket, d, ack)));
    socket.on('clan:kick', guard((d, ack) => this.clanKick(socket, d, ack)));
    socket.on('clan:chat', guard((d, ack) => this.clanChat(socket, d, ack)));
    socket.on('clan:messages', guard((d, ack) => this.clanMessages(socket, d, ack)));
    socket.on('clan:invite', guard((d) => this.clanInvite(socket, d)));

    socket.on('disconnect', () => this.setOffline(socket));
  }

  // ---------------------------------------------------------------- auth
  throttled(socket) {
    const now = Date.now();
    const a = (socket.data.attempts ??= []);
    while (a.length && now - a[0] > 60000) a.shift();
    if (a.length >= 8) return true;
    a.push(now);
    return false;
  }

  async register(socket, { username, password }) {
    if (this.throttled(socket)) return socket.emit('auth:error', 'অনেকবার চেষ্টা হয়েছে, এক মিনিট পরে আবার করো');
    username = String(username ?? '').trim();
    password = String(password ?? '');
    if (!USERNAME_RE.test(username)) return socket.emit('auth:error', 'ইউজারনেম ৩–১৬ অক্ষরের হতে হবে (ইংরেজি অক্ষর, সংখ্যা বা _)');
    if (password.length < 6 || password.length > 64) return socket.emit('auth:error', 'পাসওয়ার্ড কমপক্ষে ৬ অক্ষরের হতে হবে');
    const salt = crypto.randomBytes(16).toString('hex');
    let user;
    try {
      user = await this.store.createUser({ username, passHash: await scrypt(password, salt), salt });
    } catch (e) {
      if (e instanceof TakenError) return socket.emit('auth:error', 'এই ইউজারনেম আগে থেকেই আছে');
      throw e;
    }
    await this.start(socket, user);
  }

  async login(socket, { username, password }) {
    if (this.throttled(socket)) return socket.emit('auth:error', 'অনেকবার চেষ্টা হয়েছে, এক মিনিট পরে আবার করো');
    const u = await this.store.findUserByName(String(username ?? '').trim());
    const ok = u && u.passHash && u.salt && crypto.timingSafeEqual(Buffer.from(await scrypt(String(password ?? ''), u.salt), 'hex'), Buffer.from(u.passHash, 'hex'));
    if (!ok) return socket.emit('auth:error', 'ইউজারনেম বা পাসওয়ার্ড ঠিক নয়');
    const { passHash: _ph, salt: _s, ...pubUser } = u;
    await this.start(socket, pubUser);
  }

  async google(socket, { credential }) {
    if (this.throttled(socket)) return socket.emit('auth:error', 'অনেকবার চেষ্টা হয়েছে, এক মিনিট পরে আবার করো');
    if (!this.verifyGoogle) return socket.emit('auth:error', 'Google লগইন এখনো চালু করা হয়নি');
    let p;
    try {
      p = await this.verifyGoogle(String(credential ?? ''));
    } catch {
      return socket.emit('auth:error', 'Google সাইন-ইন যাচাই করা যায়নি, আবার চেষ্টা করো');
    }
    if (!p?.sub) return socket.emit('auth:error', 'Google সাইন-ইন যাচাই করা যায়নি');
    let user = await this.store.findUserByGoogle(p.sub);
    if (!user) {
      const base = googleUsername(p);
      for (let i = 0; i < 12 && !user; i++) {
        const name = i === 0 ? base : `${base.slice(0, 12)}_${crypto.randomInt(10, 9999)}`;
        try { user = await this.store.createGoogleUser({ username: name, sub: p.sub, email: p.email }); } catch (e) { if (!(e instanceof TakenError)) throw e; }
      }
      if (!user) return socket.emit('auth:error', 'অ্যাকাউন্ট খোলা যায়নি, আবার চেষ্টা করো');
    }
    await this.start(socket, user);
  }

  async resume(socket, { token }) {
    if (typeof token !== 'string' || token.length < 16) return socket.emit('auth:expired');
    const user = await this.store.userBySession(sha(token));
    if (!user) return socket.emit('auth:expired');
    await this.start(socket, user, token);
  }

  async start(socket, user, existingToken) {
    this.detachUser(socket);
    let token = existingToken;
    if (!token) {
      token = crypto.randomBytes(32).toString('hex');
      await this.store.createSession(user.id, sha(token));
    }
    socket.data.user = { id: user.id, username: user.username };
    socket.data.token = token;
    if (!this.online.has(user.id)) this.online.set(user.id, new Set());
    this.online.get(user.id).add(socket);
    if (user.clan?.id) socket.join(`clan:${user.clan.id}`);
    socket.emit('auth:ok', { user, token });
    const [unread, blockedIds] = await Promise.all([
      this.store.getUnreadCounts(user.id),
      this.store.getBlockedIds(user.id),
    ]);
    socket.emit('dm:unread', { counts: unread });
    socket.emit('blocks', { ids: blockedIds });
    await this.sendFriends(socket);
    await this.broadcastPresence(user.id);
    if (user.clan?.id) await this.broadcastClanUpdate(user.clan.id);
  }

  async logout(socket) {
    if (socket.data.token) await this.store.deleteSession(sha(socket.data.token));
    const id = socket.data.user?.id;
    const u = id ? await this.store.findUserById(id) : null;
    if (u?.clan?.id) socket.leave(`clan:${u.clan.id}`);
    this.detachUser(socket);
    socket.emit('auth:loggedout');
    if (id) await this.broadcastPresence(id);
  }

  detachUser(socket) {
    const id = socket.data.user?.id;
    if (id) {
      const set = this.online.get(id);
      set?.delete(socket);
      if (set && !set.size) this.online.delete(id);
    }
    socket.data.user = null;
    socket.data.token = null;
  }

  setOffline(socket) {
    const id = socket.data.user?.id;
    if (!id) return;
    this.detachUser(socket);
    this.broadcastPresence(id).catch(() => {});
  }

  async updateBio(socket, { bio }) {
    const u = await this.store.updateBio(socket.data.user.id, bio);
    if (u) this.emitToUser(u.id, 'me', u);
    this.notice(socket, 'প্রোফাইল আপডেট হয়েছে', 'ok');
  }

  // ------------------------------------------------------------- friends
  async payload(userId) {
    const f = await this.store.friendsOf(userId);
    const dec = (u) => ({ ...u, online: this.isOnline(u.id), busy: this.isBusy(u.id) });
    return { friends: f.friends.map(dec), incoming: f.incoming, outgoing: f.outgoing };
  }

  async sendFriends(socket) {
    if (!socket.data.user) return;
    socket.emit('friends', await this.payload(socket.data.user.id));
  }

  async refresh(userId) {
    const set = this.online.get(userId);
    if (!set?.size) return;
    const p = await this.payload(userId);
    for (const s of set) s.emit('friends', p);
  }

  async broadcastPresence(userId) {
    const f = await this.store.friendsOf(userId);
    await Promise.all(f.friends.map((u) => this.refresh(u.id)));
  }

  async request(socket, { username }) {
    const me = socket.data.user;
    const other = await this.store.findUserByName(String(username ?? '').trim());
    if (!other) return this.notice(socket, 'এই নামে কাউকে পাওয়া যায়নি', 'warn');
    if (other.id === me.id) return this.notice(socket, 'নিজেকে বন্ধু বানানো যায় না', 'warn');
    if (await this.store.isBlocked(me.id, other.id)) return this.notice(socket, 'এই ব্যবহারকারীকে অনুরোধ পাঠানো যাবে না', 'warn');
    const r = await this.store.requestFriend(me.id, other.id);
    if (r === 'exists') this.notice(socket, 'ইতিমধ্যে বন্ধু বা অনুরোধ পাঠানো আছে', 'warn');
    else if (r === 'accepted') this.notice(socket, `${other.username} এখন তোমার বন্ধু`, 'ok');
    else this.notice(socket, `${other.username}-কে অনুরোধ পাঠানো হয়েছে`, 'ok');
    if (r === 'sent') for (const s of this.online.get(other.id) ?? []) this.notice(s, `${me.username} তোমাকে বন্ধুর অনুরোধ পাঠিয়েছে`, 'info');
    await Promise.all([this.refresh(me.id), this.refresh(other.id)]);
  }

  async respond(socket, { id }, accept) {
    const me = socket.data.user;
    const fromId = Number(id);
    if (accept && await this.store.isBlocked(me.id, fromId)) return this.notice(socket, 'ব্লক থাকা অবস্থায় গ্রহণ করা যাবে না', 'warn');
    const ok = await this.store.respond(me.id, fromId, accept);
    if (ok && accept) {
      const u = await this.store.findUserById(fromId);
      this.notice(socket, `${u?.username ?? 'ব্যবহারকারী'} এখন তোমার বন্ধু`, 'ok');
    }
    await Promise.all([this.refresh(me.id), this.refresh(fromId)]);
  }

  async remove(socket, { id }) {
    const me = socket.data.user;
    await this.store.removeFriend(me.id, Number(id));
    await Promise.all([this.refresh(me.id), this.refresh(Number(id))]);
  }

  async invite(socket, { id, clanBattle = false }) {
    const me = socket.data.user;
    const room = socket.data.room;
    id = Number(id);
    if (!room || room.status !== 'lobby' || room.full) return this.notice(socket, 'আগে একটা রুম খোলো (বন্ধুর সাথে খেলো)', 'warn');
    if (await this.store.isBlocked(me.id, id)) return this.notice(socket, 'এই ব্যবহারকারীকে আমন্ত্রণ পাঠানো যাবে না', 'warn');
    if (clanBattle) {
      const myClan = await this.store.getUserClan(me.id);
      const otherClan = await this.store.getUserClan(id);
      if (!myClan || !otherClan || myClan.id !== otherClan.id) return this.notice(socket, 'সে তোমার ক্ল্যানের সদস্য নয়', 'warn');
    } else if (!(await this.store.areFriends(me.id, id))) {
      return this.notice(socket, 'সে তোমার বন্ধু নয়', 'warn');
    }
    const targets = [...(this.online.get(id) ?? [])];
    if (!targets.length) return this.notice(socket, 'খেলোয়াড় এখন অনলাইনে নেই', 'warn');
    for (const s of targets) {
      s.emit('invite', {
        from: { id: me.id, username: me.username },
        code: room.code,
        mode: room.mode,
        format: room.format,
        clanBattle: Boolean(room.clanBattle),
      });
    }
    this.notice(socket, 'আমন্ত্রণ পাঠানো হয়েছে', 'ok');
  }

  // ------------------------------------------------------------- DMs, blocks, reports
  async sendDm(socket, { toId, text }, ack) {
    const me = socket.data.user;
    const targetId = Number(toId);
    if (!Number.isInteger(targetId) || targetId <= 0 || targetId === me.id) {
      if (typeof ack === 'function') ack({ ok: false, error: 'অবৈধ প্রাপক' });
      return;
    }
    if (await this.store.isBlocked(me.id, targetId)) {
      this.notice(socket, 'মেসেজ পাঠানো যাবে না', 'warn');
      if (typeof ack === 'function') ack({ ok: false, error: 'blocked' });
      return;
    }
    if (!(await this.store.areFriends(me.id, targetId))) {
      this.notice(socket, 'শুধু বন্ধুদের মেসেজ পাঠানো যায়', 'warn');
      if (typeof ack === 'function') ack({ ok: false, error: 'not_friend' });
      return;
    }
    const rateErr = this.checkMsgRate(me.id);
    if (rateErr) {
      this.notice(socket, rateErr, 'warn');
      if (typeof ack === 'function') ack({ ok: false, error: 'rate_limit' });
      return;
    }
    const clean = cleanChatText(text, 300);
    if (!clean) {
      this.notice(socket, 'মেসেজ ১–৩০০ অক্ষরের হতে হবে', 'warn');
      if (typeof ack === 'function') ack({ ok: false, error: 'invalid_text' });
      return;
    }
    const msg = await this.store.sendDm(me.id, targetId, clean);
    const payload = { id: msg.id, from: me.id, fromName: me.username, to: targetId, text: msg.text, at: msg.created_at };
    this.emitToUser(me.id, 'dm:message', payload);
    this.emitToUser(targetId, 'dm:message', payload);
    const counts = await this.store.getUnreadCounts(targetId);
    this.emitToUser(targetId, 'dm:unread', { counts });
    if (typeof ack === 'function') ack({ ok: true, message: payload });
  }

  async dmHistory(socket, { withId, before }, ack) {
    const me = socket.data.user;
    const fid = Number(withId);
    if (!Number.isInteger(fid) || fid <= 0) return;
    if ((await this.store.isBlocked(me.id, fid)) || !(await this.store.areFriends(me.id, fid))) {
      const empty = { withId: fid, messages: [], hasMore: false };
      socket.emit('dm:history', empty);
      if (typeof ack === 'function') ack({ ok: true, ...empty });
      return;
    }
    const rows = await this.store.getDmHistory(me.id, fid, { beforeId: before || null, limit: 51 });
    const hasMore = rows.length > 50;
    const messages = (hasMore ? rows.slice(1) : rows).map((m) => ({
      id: m.id,
      from: m.from_id,
      to: m.to_id,
      text: m.text,
      at: m.created_at,
      read_at: m.read_at,
    }));
    const res = { withId: fid, messages, hasMore };
    socket.emit('dm:history', res);
    if (typeof ack === 'function') ack({ ok: true, ...res });
  }

  async dmRead(socket, { withId }) {
    const me = socket.data.user;
    const fid = Number(withId);
    if (!Number.isInteger(fid) || fid <= 0) return;
    await this.store.markDmRead(me.id, fid);
    const counts = await this.store.getUnreadCounts(me.id);
    this.emitToUser(me.id, 'dm:unread', { counts });
  }

  async dmTyping(socket, { toId, typing }) {
    const me = socket.data.user;
    const fid = Number(toId);
    if (!Number.isInteger(fid) || fid <= 0) return;
    if ((await this.store.isBlocked(me.id, fid)) || !(await this.store.areFriends(me.id, fid))) return;
    this.emitToUser(fid, 'dm:typing', { from: me.id, typing: Boolean(typing) });
  }

  async block(socket, { targetId }) {
    const me = socket.data.user;
    const tid = Number(targetId);
    if (!Number.isInteger(tid) || tid <= 0 || tid === me.id) return;
    await this.store.blockUser(me.id, tid);
    const ids = await this.store.getBlockedIds(me.id);
    this.emitToUser(me.id, 'blocks', { ids });
    await Promise.all([this.refresh(me.id), this.refresh(tid)]);
    this.notice(socket, 'ব্যবহারকারীকে ব্লক করা হয়েছে', 'ok');
  }

  async unblock(socket, { targetId }) {
    const me = socket.data.user;
    const tid = Number(targetId);
    if (!Number.isInteger(tid) || tid <= 0) return;
    await this.store.unblockUser(me.id, tid);
    const ids = await this.store.getBlockedIds(me.id);
    this.emitToUser(me.id, 'blocks', { ids });
    this.notice(socket, 'আনব্লক করা হয়েছে', 'ok');
  }

  async report(socket, { targetId, messageId, reason }) {
    const me = socket.data.user;
    const tid = Number(targetId);
    if (!Number.isInteger(tid) || tid <= 0 || tid === me.id) return;
    await this.store.createReport({ reporterId: me.id, targetId: tid, messageId, reason });
    this.notice(socket, 'রিপোর্ট জমা হয়েছে, ধন্যবাদ', 'ok');
  }

  // ------------------------------------------------------------- clans
  async decorateClan(clanId, includeRequests = false) {
    const c = await this.store.getClan(clanId, includeRequests);
    if (!c) return null;
    c.members = c.members.map((m) => ({ ...m, online: this.isOnline(m.id), busy: this.isBusy(m.id) }));
    return c;
  }

  async broadcastClanUpdate(clanId) {
    const base = await this.decorateClan(clanId, false);
    if (!base) return;
    for (const m of base.members) {
      const canReq = m.role === 'leader' || m.role === 'co_leader';
      const payload = canReq ? await this.decorateClan(clanId, true) : base;
      this.emitToUser(m.id, 'clan:updated', payload);
    }
  }

  async clanInfo(socket, { clanId } = {}, ack) {
    const me = socket.data.user;
    let cid = clanId ? Number(clanId) : null;
    const myClan = await this.store.getUserClan(me.id);
    if (!cid) cid = myClan?.id ?? null;
    if (!cid) {
      socket.emit('clan:info', { clan: null });
      if (typeof ack === 'function') ack({ ok: true, clan: null });
      return;
    }
    const isAdmin = myClan?.id === cid && (myClan.role === 'leader' || myClan.role === 'co_leader');
    const clan = await this.decorateClan(cid, isAdmin);
    socket.emit('clan:info', { clan });
    if (typeof ack === 'function') ack({ ok: true, clan });
  }

  async clanSearch(socket, { query = '', openOnly = false, maxMinTrophies = null } = {}, ack) {
    const list = await this.store.searchClans({
      query,
      openOnly: Boolean(openOnly),
      maxMinTrophies: maxMinTrophies === null || maxMinTrophies === '' ? null : Number(maxMinTrophies),
      limit: 30,
    });
    socket.emit('clan:list', { clans: list });
    if (typeof ack === 'function') ack({ ok: true, clans: list });
  }

  async clanCreate(socket, d, ack) {
    const me = socket.data.user;
    const clan = await this.store.createClan(me.id, d);
    this.joinClanRoom(me.id, clan.id);
    const u = await this.store.findUserById(me.id);
    if (u) this.emitToUser(me.id, 'me', u);
    const full = await this.decorateClan(clan.id, true);
    const msgs = await this.store.getClanMessages(clan.id, 50);
    this.emitToUser(me.id, 'clan:updated', full);
    this.emitToUser(me.id, 'clan:messages', { messages: msgs });
    this.notice(socket, `${clan.name} (${clan.tag}) তৈরি হয়েছে!`, 'ok');
    if (typeof ack === 'function') ack({ ok: true, clan: full });
  }

  async clanJoin(socket, { clanId }, ack) {
    const me = socket.data.user;
    const cid = Number(clanId);
    await this.store.joinClan(me.id, cid);
    this.joinClanRoom(me.id, cid);
    const u = await this.store.findUserById(me.id);
    if (u) this.emitToUser(me.id, 'me', u);
    await this.broadcastClanUpdate(cid);
    const msgs = await this.store.getClanMessages(cid, 50);
    this.emitToUser(me.id, 'clan:messages', { messages: msgs });
    if (msgs.length) this.io.to(`clan:${cid}`).emit('clan:message', msgs.at(-1));
    this.notice(socket, 'ক্ল্যানে যোগ দিয়েছ!', 'ok');
    if (typeof ack === 'function') ack({ ok: true });
  }

  async clanRequest(socket, { clanId }, ack) {
    const me = socket.data.user;
    const cid = Number(clanId);
    const r = await this.store.requestJoinClan(me.id, cid);
    if (r.requested) {
      this.notice(socket, 'যোগ দেওয়ার অনুরোধ পাঠানো হয়েছে', 'ok');
      await this.broadcastClanUpdate(cid);
    } else {
      // open clan auto-joined
      this.joinClanRoom(me.id, cid);
      const u = await this.store.findUserById(me.id);
      if (u) this.emitToUser(me.id, 'me', u);
      await this.broadcastClanUpdate(cid);
    }
    if (typeof ack === 'function') ack({ ok: true, ...r });
  }

  async clanRespond(socket, { clanId, userId }, accept, ack) {
    const me = socket.data.user;
    const cid = Number(clanId);
    const tid = Number(userId);
    const res = await this.store.respondClanRequest(me.id, cid, tid, accept);
    if (res.accepted) {
      this.joinClanRoom(tid, cid);
      const tu = await this.store.findUserById(tid);
      if (tu) this.emitToUser(tid, 'me', tu);
      this.emitToUser(tid, 'notice', { text: 'তোমাকে ক্ল্যানে গ্রহণ করা হয়েছে!', kind: 'ok' });
      const msgs = await this.store.getClanMessages(cid, 50);
      if (msgs.length) this.io.to(`clan:${cid}`).emit('clan:message', msgs.at(-1));
    }
    await this.broadcastClanUpdate(cid);
    if (typeof ack === 'function') ack({ ok: true, ...res });
  }

  async clanLeave(socket, ack) {
    const me = socket.data.user;
    const res = await this.store.leaveClan(me.id);
    if (!res) return;
    this.leaveClanRoom(me.id, res.clanId);
    const u = await this.store.findUserById(me.id);
    if (u) this.emitToUser(me.id, 'me', u);
    this.emitToUser(me.id, 'clan:updated', null);
    if (!res.deleted) {
      await this.broadcastClanUpdate(res.clanId);
      if (res.newLeaderId) {
        const nl = await this.store.findUserById(res.newLeaderId);
        if (nl) this.emitToUser(nl.id, 'me', nl);
      }
      const msgs = await this.store.getClanMessages(res.clanId, 50);
      if (msgs.length) this.io.to(`clan:${res.clanId}`).emit('clan:message', msgs.at(-1));
    }
    this.notice(socket, 'ক্ল্যান ছেড়েছ', 'info');
    if (typeof ack === 'function') ack({ ok: true });
  }

  async clanSetRole(socket, { clanId, userId, role }, ack) {
    const me = socket.data.user;
    const cid = Number(clanId);
    const tid = Number(userId);
    await this.store.setClanMemberRole(me.id, cid, tid, role);
    const [mu, tu] = await Promise.all([this.store.findUserById(me.id), this.store.findUserById(tid)]);
    if (mu) this.emitToUser(me.id, 'me', mu);
    if (tu) this.emitToUser(tid, 'me', tu);
    await this.broadcastClanUpdate(cid);
    const msgs = await this.store.getClanMessages(cid, 50);
    if (msgs.length) this.io.to(`clan:${cid}`).emit('clan:message', msgs.at(-1));
    if (typeof ack === 'function') ack({ ok: true });
  }

  async clanKick(socket, { clanId, userId }, ack) {
    const me = socket.data.user;
    const cid = Number(clanId);
    const tid = Number(userId);
    await this.store.kickClanMember(me.id, cid, tid);
    this.leaveClanRoom(tid, cid);
    const tu = await this.store.findUserById(tid);
    if (tu) this.emitToUser(tid, 'me', tu);
    this.emitToUser(tid, 'clan:updated', null);
    this.emitToUser(tid, 'notice', { text: 'তোমাকে ক্ল্যান থেকে সরানো হয়েছে', kind: 'warn' });
    await this.broadcastClanUpdate(cid);
    const msgs = await this.store.getClanMessages(cid, 50);
    if (msgs.length) this.io.to(`clan:${cid}`).emit('clan:message', msgs.at(-1));
    if (typeof ack === 'function') ack({ ok: true });
  }

  async clanChat(socket, { text }, ack) {
    const me = socket.data.user;
    const myClan = await this.store.getUserClan(me.id);
    if (!myClan) throw new ClanError('not_in_clan', 'তুমি কোনো ক্ল্যানে নেই');
    const rateErr = this.checkMsgRate(me.id);
    if (rateErr) {
      this.notice(socket, rateErr, 'warn');
      if (typeof ack === 'function') ack({ ok: false, error: 'rate_limit' });
      return;
    }
    const clean = cleanChatText(text, 300);
    if (!clean) {
      this.notice(socket, 'মেসেজ ১–৩০০ অক্ষরের হতে হবে', 'warn');
      if (typeof ack === 'function') ack({ ok: false, error: 'invalid_text' });
      return;
    }
    const msg = await this.store.addClanMessage(myClan.id, me.id, me.username, clean, 'chat');
    this.io.to(`clan:${myClan.id}`).emit('clan:message', msg);
    if (typeof ack === 'function') ack({ ok: true, message: msg });
  }

  async clanMessages(socket, _d, ack) {
    const me = socket.data.user;
    const myClan = await this.store.getUserClan(me.id);
    if (!myClan) {
      socket.emit('clan:messages', { messages: [] });
      if (typeof ack === 'function') ack({ ok: true, messages: [] });
      return;
    }
    const messages = await this.store.getClanMessages(myClan.id, 50);
    socket.emit('clan:messages', { messages });
    if (typeof ack === 'function') ack({ ok: true, messages });
  }

  async clanInvite(socket, { userId }) {
    const me = socket.data.user;
    const tid = Number(userId);
    const myClan = await this.store.getUserClan(me.id);
    if (!myClan) return this.notice(socket, 'তুমি কোনো ক্ল্যানে নেই', 'warn');
    if (await this.store.isBlocked(me.id, tid)) return this.notice(socket, 'আমন্ত্রণ পাঠানো যাবে না', 'warn');
    if (!(await this.store.areFriends(me.id, tid))) return this.notice(socket, 'শুধু বন্ধুকে ক্ল্যানে ডাকা যায়', 'warn');
    if (!this.isOnline(tid)) return this.notice(socket, 'বন্ধু এখন অনলাইনে নেই', 'warn');
    this.emitToUser(tid, 'clan:invited', { from: { id: me.id, username: me.username }, clan: myClan });
    this.notice(socket, 'ক্ল্যান আমন্ত্রণ পাঠানো হয়েছে', 'ok');
  }

  // ------------------------------------------------------------- match results
  async onMatchOver(room, winner, meta = null) {
    const mode = room.mode === 'rps' ? 'rps' : 'cricket';
    const format = room.format;
    const vsBot = room.players.some((p) => p.bot);
    const snap = meta?.snapshot ?? room.match?.snapshot?.() ?? null;
    const clog = meta?.cricketLog ?? room.cricketLog ?? null;
    const today = new Date().toISOString().slice(0, 10);

    const uids = room.players.map((p) => p.userId ?? p.socket?.data?.user?.id ?? null);
    const usersBefore = await Promise.all(uids.map((uid) => (uid ? this.store.findUserById(uid) : Promise.resolve(null))));

    const jobs = [];
    room.players.forEach((p, side) => {
      const uid = uids[side];
      const u = usersBefore[side];
      if (!uid || !u) return;

      const oppPlayer = room.players[1 - side];
      const oppUid = uids[1 - side];
      const oppUser = usersBefore[1 - side];

      const tKey = mode === 'rps' ? 'trophies_rps' : 'trophies_cricket';
      const oldTrophies = u[tKey] ?? 0;
      const oppTrophies = oppUser ? (oppUser[tKey] ?? 0) : oldTrophies;
      const result = winner === 'tie' ? 'tie' : winner === side ? 'win' : 'loss';

      let myScore = '';
      let oppScore = '';
      let myRuns = 0;
      let myOut = false;
      if (mode === 'cricket') {
        const b0 = clog?.batters?.[0];
        const b1 = clog?.batters?.[1];
        const r0 = clog?.runs?.[0] ?? snap?.scores?.[0] ?? 0;
        const r1 = clog?.runs?.[1] ?? snap?.scores?.[1] ?? 0;
        const o0 = Boolean(clog?.outs?.[0]);
        const o1 = Boolean(clog?.outs?.[1]);
        if (b0 === side) {
          myRuns = r0; myOut = o0;
          myScore = `${r0}${o0 ? '/1' : ''}`;
          oppScore = b1 === 1 - side ? `${r1}${o1 ? '/1' : ''}` : '0';
        } else if (b1 === side) {
          myRuns = r1; myOut = o1;
          myScore = `${r1}${o1 ? '/1' : ''}`;
          oppScore = b0 === 1 - side ? `${r0}${o0 ? '/1' : ''}` : '0';
        } else {
          myScore = '0'; oppScore = '0';
        }
      } else {
        const myW = snap?.wins?.[side] ?? 0;
        const oppW = snap?.wins?.[1 - side] ?? 0;
        myScore = String(myW);
        oppScore = String(oppW);
      }

      jobs.push((async () => {
        const recentPairCount = (!vsBot && oppUid)
          ? await this.store.countRecentPairMatches(uid, oppUid, 3600000)
          : 0;
        const botWinsToday = u.bot_wins_date === today ? (u.bot_wins_today ?? 0) : 0;
        const leftEarly = meta?.leftBy != null;

        const matchStats = {
          durationMs: meta?.durationMs ?? 0,
          autoPicks: meta?.autoPicks?.[side] ?? 0,
          totalTurns: meta?.totalTurns ?? 0,
          beforeFirstPlay: Boolean(meta?.beforeFirstPlay),
          scores: [clog?.runs?.[0] ?? snap?.scores?.[0] ?? 0, clog?.runs?.[1] ?? snap?.scores?.[1] ?? 0],
          target: snap?.target ?? ((clog?.runs?.[0] ?? 0) + 1),
          maxBalls: snap?.maxBalls ?? Infinity,
          balls2: clog?.balls?.[1] ?? 0,
          wonByChasing: clog?.batters?.[1] === side && result === 'win',
          unusedWickets: result === 'win' && !myOut ? 1 : 0,
          myRuns,
          myOut,
          myWins: snap?.wins?.[side] ?? 0,
          oppWins: snap?.wins?.[1 - side] ?? 0,
        };

        const calc = calculateTrophyDelta({
          mode,
          format,
          result,
          myTrophies: oldTrophies,
          oppTrophies,
          matchStats,
          vsBot,
          leftEarly,
          botWinsToday,
          recentPairCount,
          clanBattle: Boolean(room.clanBattle),
        });

        const countBotWin = vsBot && result === 'win' && !room.clanBattle && botWinsToday < BOT_DAILY_WIN_CAP;
        const updated = await this.store.applyMatchOutcome({
          userId: uid,
          mode,
          format,
          result,
          trophyDelta: calc.delta,
          breakdown: calc.breakdown,
          opponentId: oppUid,
          opponentName: oppPlayer?.name ?? (vsBot ? 'কম্পিউটার' : 'অজানা'),
          myScore,
          oppScore,
          vsBot,
          countBotWin,
          today,
        });

        if (updated) {
          this.emitToUser(uid, 'me', updated);
          const payload = {
            mode,
            result,
            delta: calc.delta,
            oldTrophies,
            newTrophies: updated[tKey],
            rankBefore: rankOf(oldTrophies),
            rankAfter: rankOf(updated[tKey]),
            breakdown: calc.breakdown,
            clanBattle: Boolean(room.clanBattle),
          };
          this.emitToUser(uid, 'match:result', payload);
          if (p.socket && !(this.online.get(uid)?.has(p.socket))) p.socket.emit('match:result', payload);
        }
      })());
    });
    await Promise.all(jobs);
  }
}
