import { useEffect, useState } from 'react';
import { socket } from './net.js';
import { ClanBadge, RankBadge, toBn } from './rank.jsx';

function relTime(iso) {
  if (!iso) return '';
  const diff = Math.max(0, Math.floor((Date.now() - new Date(iso).getTime()) / 1000));
  if (diff < 60) return 'এইমাত্র';
  if (diff < 3600) return `${toBn(Math.floor(diff / 60))}মি আগে`;
  if (diff < 86400) return `${toBn(Math.floor(diff / 3600))}ঘ আগে`;
  return `${toBn(Math.floor(diff / 86400))}দিন আগে`;
}

function fmtDate(iso) {
  if (!iso) return '—';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '—';
  return d.toLocaleDateString('bn-BD', { year: 'numeric', month: 'short', day: 'numeric' });
}

export default function ProfileModal({
  username,
  me,
  social,
  blockedIds = [],
  onClose,
  onOpenProfile,
  onOpenClan,
  onOpenDm,
  onChallenge,
  onLogout,
  fullPage = false,
}) {
  const [profile, setProfile] = useState(null);
  const [history, setHistory] = useState([]);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState('');
  const [retry, setRetry] = useState(0);
  const [expandedId, setExpandedId] = useState(null);
  const [editing, setEditing] = useState(false);
  const [bio, setBio] = useState('');

  useEffect(() => {
    let alive = true;
    setLoading(true);
    setLoadError('');
    setExpandedId(null);
    setEditing(false);
    Promise.all([
      fetch(`/api/profile/${encodeURIComponent(username)}`).then((r) => {
        if (!r.ok) throw new Error('profile');
        return r.json();
      }),
      fetch(`/api/history/${encodeURIComponent(username)}?limit=20`).then((r) => {
        if (!r.ok) throw new Error('history');
        return r.json();
      }),
    ])
      .then(([p, h]) => {
        if (!alive) return;
        setProfile(p?.profile ?? null);
        setBio(p?.profile?.bio ?? '');
        setHistory(h?.history ?? []);
        setLoading(false);
      })
      .catch(() => { if (alive) { setLoadError('প্রোফাইল বা ম্যাচের ইতিহাস লোড করা যায়নি। আবার চেষ্টা করো।'); setLoading(false); } });
    return () => { alive = false; };
  }, [username, retry]);

  const isMe = me && profile && me.id === profile.id;
  const isFriend = Boolean(profile && social?.friends?.some((f) => f.id === profile.id));
  const isBlocked = Boolean(profile && blockedIds.includes(profile.id));

  const totalMatches = profile?.games ?? 0;
  const totalWins = profile?.wins ?? 0;
  const totalLosses = (profile?.losses_cricket ?? 0) + (profile?.losses_rps ?? 0);
  const totalTies = (profile?.ties_cricket ?? 0) + (profile?.ties_rps ?? 0);
  const winPct = Math.round((100 * totalWins) / Math.max(1, totalMatches));

  const saveBio = (e) => {
    e.preventDefault();
    socket.emit('profile:bio', { bio });
    setProfile((p) => (p ? { ...p, bio: bio.trim() } : p));
    setEditing(false);
  };

  return (
    <div className={fullPage ? 'profile-page' : 'modal'} onClick={fullPage ? undefined : onClose}>
      <div className={`card prof-modal ${fullPage ? 'profile-card-page' : ''}`} onClick={(e) => e.stopPropagation()}>
        <div className="drawer-head">
          <h3>প্রোফাইল</h3>
          <button type="button" className="icon" onClick={onClose}>✕</button>
        </div>

        {loading && <div className="state-box"><div className="spinner" /><p>প্রোফাইল ও ম্যাচের ইতিহাস লোড হচ্ছে…</p></div>}
        {!loading && loadError && <div className="state-box error-state"><p>{loadError}</p><button className="btn small ghost" onClick={() => { setLoading(true); setRetry((n) => n + 1); }}>আবার চেষ্টা</button></div>}
        {!loading && !loadError && !profile && <p className="muted">খেলোয়াড় খুঁজে পাওয়া যায়নি।</p>}

        {!loading && !loadError && profile && (
          <>
            <div className="prof-head">
              <span className={`av lg ${profile.online ? 'on' : ''}`}>{profile.username[0].toUpperCase()}</span>
              <div className="prof-id">
                <div className="prof-name">
                  <b>{profile.username}</b>
                  {profile.online && <span className="pill-on">অনলাইন</span>}
                </div>
                {profile.clan && (
                  <button
                    type="button"
                    className="clan-pill"
                    onClick={() => { onClose(); onOpenClan?.(profile.clan.id); }}
                  >
                    <ClanBadge badge={profile.clan.badge} size="sm" />
                    <span>{profile.clan.name}</span>
                    <small>{profile.clan.tag}</small>
                  </button>
                )}
                <small className="muted">যোগদান: {fmtDate(profile.created_at)}</small>
              </div>
            </div>

            {editing ? (
              <form className="join" onSubmit={saveBio}>
                <input maxLength={140} placeholder="নিজের সম্পর্কে কিছু লেখো…" value={bio} onChange={(e) => setBio(e.target.value)} />
                <button type="submit" className="btn small">সেভ</button>
              </form>
            ) : (
              profile.bio && <p className="prof-bio">{profile.bio}</p>
            )}

            <div className="prof-actions">
              {isMe ? (
                <>
                  <button type="button" className="btn small ghost" onClick={() => setEditing((v) => !v)}>
                    {editing ? 'বাতিল' : '✏️ সম্পাদনা'}
                  </button>
                  <button type="button" className="btn small ghost" onClick={() => { onClose(); onLogout?.(); }}>
                    ⎋ লগআউট
                  </button>
                </>
              ) : me ? (
                <>
                  {!isFriend && !isBlocked && (
                    <button type="button" className="btn small" onClick={() => socket.emit('friend:request', { username: profile.username })}>
                      👥 বন্ধু যোগ করো
                    </button>
                  )}
                  {isFriend && (
                    <>
                      <button type="button" className="btn small alt" onClick={() => { onClose(); onOpenDm?.(profile); }}>
                        💬 মেসেজ
                      </button>
                      {profile.online && (
                        <button type="button" className="btn small" onClick={() => { onClose(); onChallenge?.(profile); }}>
                          ⚔️ চ্যালেঞ্জ
                        </button>
                      )}
                    </>
                  )}
                  <button
                    type="button"
                    className="btn small ghost"
                    onClick={() => socket.emit(isBlocked ? 'user:unblock' : 'user:block', { targetId: profile.id })}
                  >
                    {isBlocked ? 'আনব্লক' : '🚫 ব্লক'}
                  </button>
                </>
              ) : null}
            </div>

            <div className="grid2">
              <div className="rank-card">
                <div className="rc-top">
                  <span>🏏 হ্যান্ড ক্রিকেট</span>
                  {profile.rankCricket && <small>#{toBn(profile.rankCricket)}</small>}
                </div>
                <div className="rc-mid">
                  <RankBadge trophies={profile.trophies_cricket} tier={profile.tierCricket} size="lg" showLabel />
                </div>
                <div className="rc-troph">🏆 {toBn(profile.trophies_cricket)} · সর্বোচ্চ {toBn(profile.peak_trophies_cricket)}</div>
                <small className="muted">
                  {toBn(profile.wins_cricket)} জয় · {toBn(profile.losses_cricket)} হার · {toBn(profile.ties_cricket)} ড্র
                </small>
              </div>

              <div className="rank-card">
                <div className="rc-top">
                  <span>✊ রক পেপার সিজার</span>
                  {profile.rankRps && <small>#{toBn(profile.rankRps)}</small>}
                </div>
                <div className="rc-mid">
                  <RankBadge trophies={profile.trophies_rps} tier={profile.tierRps} size="lg" showLabel />
                </div>
                <div className="rc-troph">🏆 {toBn(profile.trophies_rps)} · সর্বোচ্চ {toBn(profile.peak_trophies_rps)}</div>
                <small className="muted">
                  {toBn(profile.wins_rps)} জয় · {toBn(profile.losses_rps)} হার · {toBn(profile.ties_rps)} ড্র
                </small>
              </div>
            </div>

            <div className="stat-strip">
              <div><b>{toBn(totalMatches)}</b><small>ম্যাচ</small></div>
              <div><b>{toBn(totalWins)}</b><small>জয়</small></div>
              <div><b>{toBn(totalLosses)}</b><small>পরাজয়</small></div>
              <div><b>{toBn(totalTies)}</b><small>ড্র</small></div>
              <div><b>{toBn(winPct)}%</b><small>জয়%</small></div>
              <div><b>{toBn(profile.cur_streak ?? 0)}/{toBn(profile.best_streak ?? 0)}</b><small>স্ট্রিক/সেরা</small></div>
            </div>

            <div className="hist-head">
              <h4>সাম্প্রতিক ২০ ম্যাচ</h4>
              <small className="muted">ব্রেকডাউন দেখতে ট্যাপ করো</small>
            </div>
            {history.length === 0 && <p className="muted">এখনো কোনো ম্যাচ খেলা হয়নি।</p>}
            <div className="hist-list">
              {history.map((m) => {
                const open = expandedId === m.id;
                const dSign = m.trophy_delta > 0 ? `+${toBn(m.trophy_delta)}` : toBn(m.trophy_delta);
                return (
                  <div key={m.id} className={`hist-row ${m.result}`} onClick={() => setExpandedId(open ? null : m.id)}>
                    <div className="hist-main">
                      <span className="hist-ic">{m.mode === 'rps' ? '✊' : '🏏'}</span>
                      <div className="hist-info">
                        <div>
                          <b>{m.result === 'win' ? 'জয়' : m.result === 'loss' ? 'হার' : 'ড্র'}</b>{' '}
                          <span>বনাম </span>
                          {m.vs_bot ? (
                            <span>{m.opponent_name}</span>
                          ) : (
                            <button
                              type="button"
                              className="linkbtn inl"
                              onClick={(e) => { e.stopPropagation(); onOpenProfile?.(m.opponent_name); }}
                            >
                              {m.opponent_name}
                            </button>
                          )}
                        </div>
                        <small className="muted">
                          স্কোর {m.my_score || '0'} – {m.opp_score || '0'} · {relTime(m.created_at)}
                        </small>
                      </div>
                      <span className={`delta ${m.trophy_delta > 0 ? 'pos' : m.trophy_delta < 0 ? 'neg' : ''}`}>
                        {dSign} 🏆
                      </span>
                    </div>
                    {open && Array.isArray(m.breakdown_json) && m.breakdown_json.length > 0 && (
                      <div className="hist-bd">
                        {m.breakdown_json.map((b, i) => (
                          <span key={i} className="bd-chip">{b.label} <b>{b.value}</b></span>
                        ))}
                      </div>
                    )}
                  </div>
                );
              })}
            </div>
          </>
        )}
      </div>
    </div>
  );
}
