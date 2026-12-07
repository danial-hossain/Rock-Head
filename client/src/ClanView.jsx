import { useEffect, useState } from 'react';
import { socket } from './net.js';
import ChatPanel from './components/ChatPanel.jsx';
import { CLAN_COLORS, CLAN_ICONS, ClanBadge, MIN_CLAN_CREATE_TROPHIES, RankBadge, toBn } from './rank.jsx';

const ROLE_LABEL = { leader: 'লিডার', co_leader: 'কো-লিডার', elder: 'এল্ডার', member: 'সদস্য' };
const TYPE_LABEL = { open: 'ওপেন', invite: 'অনুরোধ সাপেক্ষ', closed: 'বন্ধ' };

export default function ClanView({
  user,
  social,
  initialClanId = null,
  onClose,
  onOpenAuth,
  onOpenProfile,
  onReport,
  fullPage = false,
}) {
  const [viewClan, setViewClan] = useState(null);
  const [clans, setClans] = useState(null);
  const [clanLoading, setClanLoading] = useState(true);
  const [clanError, setClanError] = useState('');
  const [messages, setMessages] = useState([]);
  const [tab, setTab] = useState(user?.clan || initialClanId ? 'members' : 'browse');
  const [query, setQuery] = useState('');
  const [openOnly, setOpenOnly] = useState(false);
  const [maxMin, setMaxMin] = useState('');
  const [inviteFriendId, setInviteFriendId] = useState('');
  const [battleMode, setBattleMode] = useState('cricket');

  // Create form
  const [name, setName] = useState('');
  const [desc, setDesc] = useState('');
  const [icon, setIcon] = useState('shield');
  const [color, setColor] = useState('#ffb533');
  const [type, setType] = useState('open');
  const [minTrophies, setMinTrophies] = useState('0');

  useEffect(() => {
    if (!user) return undefined;
    const onInfo = ({ clan }) => { setViewClan(clan); setClanLoading(false); setClanError(''); };
    const onUpdated = (clan) => {
      setClanLoading(false);
      if (!clan && viewClan?.id === user.clan?.id) setViewClan(null);
      else if (clan) setViewClan((cur) => (!cur || cur.id === clan.id || initialClanId === null ? clan : cur));
    };
    const onList = ({ clans: list }) => { setClans(list ?? []); setClanLoading(false); setClanError(''); };
    const onMsgs = ({ messages: ms }) => setMessages(ms ?? []);
    const onMsg = (m) => setMessages((prev) => (prev.some((x) => x.id === m.id) ? prev : [...prev.slice(-49), m]));

    socket.on('clan:info', onInfo);
    socket.on('clan:updated', onUpdated);
    socket.on('clan:list', onList);
    socket.on('clan:messages', onMsgs);
    socket.on('clan:message', onMsg);

    const onAck = (res) => {
      if (res?.ok) return;
      setClanLoading(false);
      setClanError('ক্ল্যান লোড করা যায়নি। আবার চেষ্টা করো।');
    };
    if (initialClanId) socket.emit('clan:info', { clanId: initialClanId }, onAck);
    else if (user.clan) {
      socket.emit('clan:info', {}, onAck);
      socket.emit('clan:messages');
    } else {
      socket.emit('clan:list', {}, onAck);
    }

    return () => {
      socket.off('clan:info', onInfo);
      socket.off('clan:updated', onUpdated);
      socket.off('clan:list', onList);
      socket.off('clan:messages', onMsgs);
      socket.off('clan:message', onMsg);
    };
  }, [user?.id, user?.clan?.id, initialClanId]);

  if (!user) {
    return (
      <div className={fullPage ? 'clan-page' : 'modal'} onClick={fullPage ? undefined : onClose}>
        <div className="card" onClick={(e) => e.stopPropagation()}>
          <div className="drawer-head"><h3>🛡️ ক্ল্যান</h3><button type="button" className="icon" onClick={onClose}>✕</button></div>
          <p className="muted">ক্ল্যান তৈরি করতে, যোগ দিতে এবং ক্ল্যান চ্যাট ব্যবহার করতে সাইন ইন করো।</p>
          <button type="button" className="btn" onClick={() => { onClose(); onOpenAuth?.(); }}>সাইন ইন করো</button>
        </div>
      </div>
    );
  }

  const search = (e) => {
    e?.preventDefault();
    setClanLoading(true);
    setClanError('');
    socket.emit('clan:search', { query, openOnly, maxMinTrophies: maxMin }, (res) => {
      if (!res?.ok) { setClanLoading(false); setClanError('ক্ল্যান খোঁজা যায়নি। আবার চেষ্টা করো।'); }
    });
  };

  const loadClans = () => {
    setTab('browse');
    setClanLoading(true);
    setClanError('');
    socket.emit('clan:list', {}, (res) => {
      if (!res?.ok) { setClanLoading(false); setClanError('ক্ল্যান লোড করা যায়নি। আবার চেষ্টা করো।'); }
    });
  };

  const openClan = (clanId) => {
    setTab('members');
    setClanLoading(true);
    setClanError('');
    socket.emit('clan:info', { clanId }, (res) => {
      if (!res?.ok) { setClanLoading(false); setClanError('ক্ল্যানের তথ্য লোড করা যায়নি। আবার চেষ্টা করো।'); }
    });
  };

  const create = (e) => {
    e.preventDefault();
    socket.emit('clan:create', {
      name: name.trim(),
      description: desc.trim(),
      badge: `${icon}:${color}`,
      type,
      minTrophies: Number(minTrophies) || 0,
    }, (res) => {
      if (res?.ok) setTab('members');
    });
  };

  const myMaxTrophies = Math.max(user.trophies_cricket || 0, user.trophies_rps || 0);
  const canCreate = myMaxTrophies >= MIN_CLAN_CREATE_TROPHIES && !user.clan;
  const inThisClan = Boolean(viewClan && user.clan?.id === viewClan.id);
  const myRole = inThisClan ? user.clan.role : null;
  const isLeader = myRole === 'leader';
  const isAdmin = myRole === 'leader' || myRole === 'co_leader';

  return (
    <div className={fullPage ? 'clan-page' : 'modal'} onClick={fullPage ? undefined : onClose}>
      <div className={`card clan-modal ${fullPage ? 'clan-card-page' : ''}`} onClick={(e) => e.stopPropagation()}>
        <div className="drawer-head">
          <h3>🛡️ ক্ল্যান</h3>
          <div className="chat-actions">
            {viewClan && tab === 'browse' && user.clan && (
              <button type="button" className="btn small ghost" onClick={() => { socket.emit('clan:info', {}); setTab('members'); }}>আমার ক্ল্যান</button>
            )}
            <button type="button" className="icon" onClick={onClose}>✕</button>
          </div>
        </div>

        <div className="seg clan-tabs">
          {user.clan ? (
            <>
              <button type="button" className={tab === 'members' ? 'on' : ''} onClick={() => { socket.emit('clan:info', {}); setTab('members'); }}>সদস্য</button>
              <button type="button" className={tab === 'chat' ? 'on' : ''} onClick={() => { socket.emit('clan:messages'); setTab('chat'); }}>চ্যাট</button>
              {isAdmin && (
                <button type="button" className={tab === 'requests' ? 'on' : ''} onClick={() => { socket.emit('clan:info', {}); setTab('requests'); }}>
                  অনুরোধ {viewClan?.requests?.length ? `(${toBn(viewClan.requests.length)})` : ''}
                </button>
              )}
              <button type="button" className={tab === 'browse' ? 'on' : ''} onClick={loadClans}>খুঁজুন</button>
            </>
          ) : (
            <>
              <button type="button" className={tab === 'browse' ? 'on' : ''} onClick={loadClans}>খুঁজুন / টপ</button>
              <button type="button" className={tab === 'create' ? 'on' : ''} onClick={() => setTab('create')}>নতুন ক্ল্যান</button>
              {viewClan && <button type="button" className={tab === 'members' ? 'on' : ''} onClick={() => setTab('members')}>দেখছি</button>}
            </>
          )}
        </div>

        {/* MY CLAN OR VIEWED CLAN */}
        {!viewClan && clanLoading && (tab === 'members' || tab === 'chat' || tab === 'requests') && <div className="state-box"><div className="spinner" /><p>ক্ল্যানের তথ্য লোড হচ্ছে…</p></div>}
        {!viewClan && clanError && (tab === 'members' || tab === 'chat' || tab === 'requests') && <div className="state-box error-state"><p>{clanError}</p><button className="btn small ghost" onClick={() => openClan(initialClanId || user.clan?.id)}>আবার চেষ্টা</button></div>}
        {viewClan && (tab === 'members' || tab === 'chat' || tab === 'requests') && (
          <>
            <div className="clan-hero">
              <ClanBadge badge={viewClan.badge} size="lg" />
              <div className="clan-hinfo">
                <div className="clan-htitle">
                  <b>{viewClan.name}</b>
                  <span className="clan-tag">{viewClan.tag}</span>
                </div>
                {viewClan.description && <small className="muted">{viewClan.description}</small>}
                <div className="clan-stats">
                  <span>🏆 {toBn(viewClan.totalTrophies)}</span>
                  <span>👥 {toBn(viewClan.memberCount)}/৩০</span>
                  <span>{TYPE_LABEL[viewClan.type]} · ন্যূনতম {toBn(viewClan.min_trophies)} 🏆</span>
                </div>
              </div>
              <div className="clan-hact">
                {inThisClan ? (
                  <button
                    type="button"
                    className="btn small ghost"
                    onClick={() => { if (window.confirm('সত্যিই ক্ল্যান ছাড়তে চাও?')) socket.emit('clan:leave'); }}
                  >
                    ছেড়ে দাও
                  </button>
                ) : !user.clan && viewClan.type === 'open' ? (
                  <button type="button" className="btn small" onClick={() => socket.emit('clan:join', { clanId: viewClan.id })}>যোগ দাও</button>
                ) : !user.clan && viewClan.type === 'invite' ? (
                  <button type="button" className="btn small alt" onClick={() => socket.emit('clan:request', { clanId: viewClan.id })}>অনুরোধ পাঠাও</button>
                ) : null}
              </div>
            </div>

            {tab === 'members' && (
              <div className="clan-body">
                {inThisClan && social?.friends?.length > 0 && (
                  <div className="clan-invbar">
                    <select value={inviteFriendId} onChange={(e) => setInviteFriendId(e.target.value)}>
                      <option value="">বন্ধুকে ক্ল্যানে ডাকো…</option>
                      {social.friends.filter((f) => f.online && f.clan?.id !== viewClan.id).map((f) => (
                        <option key={f.id} value={f.id}>{f.username}</option>
                      ))}
                    </select>
                    <button
                      type="button"
                      className="btn small"
                      disabled={!inviteFriendId}
                      onClick={() => { socket.emit('clan:invite', { userId: Number(inviteFriendId) }); setInviteFriendId(''); }}
                    >
                      আমন্ত্রণ
                    </button>
                  </div>
                )}

                {inThisClan && (
                  <div className="clan-bmode">
                    <small className="muted">ক্ল্যান ব্যাটল (ট্রফি বদলায় না):</small>
                    <div className="seg sm">
                      <button type="button" className={battleMode === 'cricket' ? 'on' : ''} onClick={() => setBattleMode('cricket')}>🏏 ক্রিকেট</button>
                      <button type="button" className={battleMode === 'rps' ? 'on' : ''} onClick={() => setBattleMode('rps')}>✊ RPS</button>
                    </div>
                  </div>
                )}

                <div className="clan-members">
                  {viewClan.members?.map((m) => {
                    const isSelf = m.id === user.id;
                    const canKick = (isLeader && !isSelf) || (myRole === 'co_leader' && (m.role === 'elder' || m.role === 'member'));
                    return (
                      <div key={m.id} className={`frow ${isSelf ? 'me' : ''}`}>
                        <span className={`av ${m.online ? 'on' : ''}`}>{m.username[0].toUpperCase()}</span>
                        <div className="fi">
                          <button type="button" className="name-btn" onClick={() => { onClose(); onOpenProfile?.(m.username); }}>
                            <b>{m.username}</b>
                          </button>
                          <small>
                            <span className={`role-tag ${m.role}`}>{ROLE_LABEL[m.role]}</span> · 🏆 {toBn(m.total_trophies)}
                          </small>
                        </div>
                        <RankBadge trophies={Math.max(m.trophies_cricket || 0, m.trophies_rps || 0)} size="sm" />
                        {inThisClan && !isSelf && m.online && (
                          <button
                            type="button"
                            className="btn small alt"
                            title="ফ্রেন্ডলি ক্ল্যান ব্যাটল"
                            onClick={() => {
                              socket.emit('clan:battle', { targetId: m.id, mode: battleMode, format: battleMode === 'rps' ? 'b3' : 'o2' });
                              onClose();
                            }}
                          >
                            ⚔️
                          </button>
                        )}
                        {isLeader && !isSelf && (
                          <select
                            className="role-sel"
                            value={m.role}
                            aria-label="পদ"
                            onChange={(e) => {
                              const r = e.target.value;
                              if (r === 'leader' && !window.confirm(`${m.username}-কে লিডার বানাবে?`)) return;
                              socket.emit('clan:promote', { clanId: viewClan.id, userId: m.id, role: r });
                            }}
                          >
                            <option value="member">সদস্য</option>
                            <option value="elder">এল্ডার</option>
                            <option value="co_leader">কো-লিডার</option>
                            <option value="leader">লিডার দিন</option>
                          </select>
                        )}
                        {canKick && (
                          <button
                            type="button"
                            className="icon sm"
                            title="কিক করো"
                            onClick={() => { if (window.confirm(`${m.username}-কে ক্ল্যান থেকে সরাবে?`)) socket.emit('clan:kick', { clanId: viewClan.id, userId: m.id }); }}
                          >
                            ✕
                          </button>
                        )}
                      </div>
                    );
                  })}
                </div>
              </div>
            )}

            {tab === 'chat' && inThisClan && (
              <div className="clan-chat-wrap">
                <ChatPanel
                  messages={messages}
                  myId={user.id}
                  onSend={(txt) => socket.emit('clan:chat', { text: txt })}
                  onClickUser={(uname) => { onClose(); onOpenProfile?.(uname); }}
                  onReport={(m) => onReport?.({ targetId: m.user_id, messageId: m.id })}
                  emptyText="ক্ল্যান চ্যাটে এখনো কোনো কথা হয়নি!"
                />
              </div>
            )}

            {tab === 'requests' && isAdmin && (
              <div className="clan-members">
                {(!viewClan.requests || viewClan.requests.length === 0) && <p className="muted">কোনো পেন্ডিং অনুরোধ নেই।</p>}
                {viewClan.requests?.map((r) => (
                  <div key={r.id} className="frow">
                    <span className="av">{r.username[0].toUpperCase()}</span>
                    <div className="fi">
                      <button type="button" className="name-btn" onClick={() => { onClose(); onOpenProfile?.(r.username); }}><b>{r.username}</b></button>
                      <small>🏏 {toBn(r.trophies_cricket)} · ✊ {toBn(r.trophies_rps)}</small>
                    </div>
                    <button type="button" className="btn small alt" onClick={() => socket.emit('clan:accept', { clanId: viewClan.id, userId: r.id })}>নাও</button>
                    <button type="button" className="btn small ghost" onClick={() => socket.emit('clan:reject', { clanId: viewClan.id, userId: r.id })}>না</button>
                  </div>
                ))}
              </div>
            )}
          </>
        )}

        {/* BROWSE / SEARCH */}
        {tab === 'browse' && (
          <div className="clan-body">
            <form className="join" onSubmit={search}>
              <input placeholder="ক্ল্যানের নাম বা #ট্যাগ" value={query} onChange={(e) => setQuery(e.target.value)} />
              <button type="submit" className="btn small">খুঁজো</button>
            </form>
            <div className="clan-filters">
              <label className="chk">
                <input type="checkbox" checked={openOnly} onChange={(e) => { setOpenOnly(e.target.checked); setClanLoading(true); setClanError(''); socket.emit('clan:search', { query, openOnly: e.target.checked, maxMinTrophies: maxMin }, (res) => { if (!res?.ok) { setClanLoading(false); setClanError('ক্ল্যান খোঁজা যায়নি। আবার চেষ্টা করো।'); } }); }} />
                <span>শুধু ওপেন</span>
              </label>
              <input
                type="number"
                min="0"
                placeholder="সর্বোচ্চ ন্যূনতম ট্রফি"
                value={maxMin}
                onChange={(e) => setMaxMin(e.target.value)}
                style={{ width: 150, padding: '8px 10px' }}
              />
            </div>

            <div className="clan-members">
              {clanLoading && <div className="state-box"><div className="spinner" /><p>ক্ল্যান খোঁজা হচ্ছে…</p></div>}
              {!clanLoading && clanError && <div className="state-box error-state"><p>{clanError}</p><button className="btn small ghost" onClick={loadClans}>আবার চেষ্টা</button></div>}
              {!clanLoading && !clanError && (clans ?? []).length === 0 && <p className="muted">কোনো ক্ল্যান পাওয়া যায়নি।</p>}
              {!clanLoading && !clanError && (clans ?? []).map((c, i) => (
                <div key={c.id} className="frow" style={{ cursor: 'pointer' }} onClick={() => openClan(c.id)}>
                  <span className="rk">{toBn(i + 1)}</span>
                  <ClanBadge badge={c.badge} size="md" />
                  <div className="fi">
                    <b>{c.name} <small className="muted">{c.tag}</small></b>
                    <small>{TYPE_LABEL[c.type]} · 👥 {toBn(c.memberCount)}/৩০ · ন্যূনতম {toBn(c.min_trophies)}</small>
                  </div>
                  <span className="delta">🏆 {toBn(c.totalTrophies)}</span>
                </div>
              ))}
            </div>
          </div>
        )}

        {/* CREATE */}
        {tab === 'create' && !user.clan && (
          <form className="clan-create" onSubmit={create}>
            {!canCreate && (
              <div className="alert">
                ক্ল্যান তৈরি করতে ক্রিকেট অথবা RPS-এ কমপক্ষে {toBn(MIN_CLAN_CREATE_TROPHIES)} ট্রফি (Silver র‍্যাংক) লাগবে। তোমার সর্বোচ্চ: {toBn(myMaxTrophies)} 🏆
              </div>
            )}
            <input placeholder="ক্ল্যানের নাম (৩–২০ অক্ষর)" minLength={3} maxLength={20} value={name} onChange={(e) => setName(e.target.value)} required />
            <input placeholder="বিবরণ (ঐচ্ছিক)" maxLength={160} value={desc} onChange={(e) => setDesc(e.target.value)} />
            <div className="badge-pick">
              <ClanBadge badge={`${icon}:${color}`} size="lg" />
              <div className="bp-opts">
                <div className="bp-row">
                  {CLAN_ICONS.map((ic) => (
                    <button key={ic.id} type="button" className={`btn small ${icon === ic.id ? '' : 'ghost'}`} onClick={() => setIcon(ic.id)}>{ic.label}</button>
                  ))}
                </div>
                <div className="bp-row">
                  {CLAN_COLORS.map((col) => (
                    <button key={col} type="button" className={`col-dot ${color === col ? 'on' : ''}`} style={{ background: col }} onClick={() => setColor(col)} aria-label={col} />
                  ))}
                </div>
              </div>
            </div>
            <div className="grid2">
              <select value={type} onChange={(e) => setType(e.target.value)}>
                <option value="open">ওপেন (সবাই যোগ দিতে পারবে)</option>
                <option value="invite">অনুরোধ সাপেক্ষ</option>
                <option value="closed">বন্ধ</option>
              </select>
              <input type="number" min="0" max="5000" placeholder="ন্যূনতম ট্রফি" value={minTrophies} onChange={(e) => setMinTrophies(e.target.value)} />
            </div>
            <button type="submit" className="btn" disabled={!canCreate || name.trim().length < 3}>ক্ল্যান তৈরি করো</button>
          </form>
        )}
      </div>
    </div>
  );
}
