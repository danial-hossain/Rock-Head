// Accounts, friends, presence and room invites on top of the store.
import crypto from 'node:crypto';
import { TakenError } from './store.js';

const USERNAME_RE = /^[A-Za-z0-9_]{3,16}$/;
const sha = (s) => crypto.createHash('sha256').update(s).digest('hex');
const scrypt = (pw, salt) =>
  new Promise((res, rej) => crypto.scrypt(pw, salt, 64, (e, k) => (e ? rej(e) : res(k.toString('hex')))));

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
    this.verifyGoogle = null; // set by index.js when GOOGLE_CLIENT_ID is configured
  }

  isOnline(id) { return (this.online.get(id)?.size ?? 0) > 0; }
  isBusy(id) { return [...(this.online.get(id) ?? [])].some((s) => s.data.room); }
  notice(socket, text, kind = 'info') { socket.emit('notice', { text, kind }); }

  attach(socket) {
    const guard = (fn, needAuth = true) => async (d = {}) => {
      try {
        if (needAuth && !socket.data.user) return this.notice(socket, 'আগে লগইন করো', 'warn');
        await fn(d);
      } catch (e) {
        console.error('social error', e);
        this.notice(socket, 'কিছু একটা ভুল হয়েছে, আবার চেষ্টা করো', 'error');
      }
    };
    socket.on('auth:register', guard((d) => this.register(socket, d), false));
    socket.on('auth:login', guard((d) => this.login(socket, d), false));
    socket.on('auth:resume', guard((d) => this.resume(socket, d), false));
    socket.on('auth:google', guard((d) => this.google(socket, d), false));
    socket.on('auth:logout', guard(() => this.logout(socket), false));
    socket.on('friend:list', guard(() => this.sendFriends(socket)));
    socket.on('friend:request', guard((d) => this.request(socket, d)));
    socket.on('friend:accept', guard((d) => this.respond(socket, d, true)));
    socket.on('friend:decline', guard((d) => this.respond(socket, d, false)));
    socket.on('friend:remove', guard((d) => this.remove(socket, d)));
    socket.on('friend:invite', guard((d) => this.invite(socket, d)));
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

  // Google Identity Services ID token -> find or create the account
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
    socket.emit('auth:ok', { user, token });
    await this.sendFriends(socket);
    await this.broadcastPresence(user.id);
  }

  async logout(socket) {
    if (socket.data.token) await this.store.deleteSession(sha(socket.data.token));
    const id = socket.data.user?.id;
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

  async invite(socket, { id }) {
    const me = socket.data.user;
    const room = socket.data.room;
    id = Number(id);
    if (!room || room.status !== 'lobby' || room.full) return this.notice(socket, 'আগে একটা রুম খোলো (বন্ধুর সাথে খেলো)', 'warn');
    if (!(await this.store.areFriends(me.id, id))) return this.notice(socket, 'সে তোমার বন্ধু নয়', 'warn');
    const targets = [...(this.online.get(id) ?? [])];
    if (!targets.length) return this.notice(socket, 'বন্ধু এখন অনলাইনে নেই', 'warn');
    for (const s of targets) s.emit('invite', { from: { id: me.id, username: me.username }, code: room.code, mode: room.mode, format: room.format });
    this.notice(socket, 'আমন্ত্রণ পাঠানো হয়েছে', 'ok');
  }

  // ------------------------------------------------------------- results
  async onMatchOver(room, winner) {
    const jobs = [];
    room.players.forEach((p, side) => {
      const uid = p.socket?.data?.user?.id;
      if (!uid) return;
      jobs.push(
        this.store.recordResult(uid, winner === side, room.mode).then((u) => {
          if (u) for (const s of this.online.get(uid) ?? []) s.emit('me', u);
        }),
      );
    });
    await Promise.all(jobs);
  }
}
