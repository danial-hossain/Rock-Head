import { useEffect, useState } from 'react';
import { RankBadge, toBn } from './rank.jsx';

export default function Leaderboard({ me, onOpenProfile, overlay = false, onClose }) {
  const [tab, setTab] = useState('cricket');
  const [rows, setRows] = useState([]);
  const [offset, setOffset] = useState(0);
  const [hasMore, setHasMore] = useState(false);
  const [myRank, setMyRank] = useState(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [retry, setRetry] = useState(0);

  useEffect(() => {
    let alive = true;
    setRows([]);
    setOffset(0);
    setHasMore(false);
    setMyRank(null);
    setLoading(true);
    setError('');
    const params = new URLSearchParams({ mode: tab, limit: '50' });
    if (me?.id) params.set('userId', String(me.id));
    fetch(`/api/leaderboard?${params}`)
      .then((r) => {
        if (!r.ok) throw new Error('leaderboard');
        return r.json();
      })
      .then((d) => {
        if (!alive) return;
        setRows(Array.isArray(d.players) ? d.players : []);
        setHasMore(Boolean(d.hasMore));
        setMyRank(d.myRank ?? null);
      })
      .catch(() => { if (alive) setError('লিডারবোর্ড লোড করা যায়নি। আবার চেষ্টা করো।'); })
      .finally(() => { if (alive) setLoading(false); });
    return () => { alive = false; };
  }, [tab, me?.id, retry]);

  const loadMore = () => {
    if (loading || !hasMore) return;
    const nextOffset = offset + 50;
    setLoading(true);
    setError('');
    const params = new URLSearchParams({ mode: tab, limit: '50', offset: String(nextOffset) });
    if (me?.id) params.set('userId', String(me.id));
    fetch(`/api/leaderboard?${params}`)
      .then((r) => {
        if (!r.ok) throw new Error('leaderboard');
        return r.json();
      })
      .then((d) => {
        setRows((current) => [...current, ...(Array.isArray(d.players) ? d.players : [])]);
        setOffset(nextOffset);
        setHasMore(Boolean(d.hasMore));
        setMyRank(d.myRank ?? null);
      })
      .catch(() => setError('আরও খেলোয়াড় লোড করা যায়নি। আবার চেষ্টা করো।'))
      .finally(() => setLoading(false));
  };

  return (
    <div className={overlay ? 'modal leaderboard-modal' : undefined} onClick={overlay ? onClose : undefined}>
    <section className={`page-section leaderboard-page ${overlay ? 'lb-overlay' : ''}`} onClick={overlay ? (e) => e.stopPropagation() : undefined}>
      <header className="section-heading"><div><p className="eyebrow">GLOBAL RANKINGS</p><h2>লিডারবোর্ড</h2></div>
        {overlay && <button className="icon" type="button" onClick={onClose} aria-label="বন্ধ">✕</button>}
      </header>
      <div className="seg lb-tabs">
        <button type="button" className={tab === 'cricket' ? 'on' : ''} onClick={() => setTab('cricket')}>হ্যান্ড ক্রিকেট</button>
        <button type="button" className={tab === 'rps' ? 'on' : ''} onClick={() => setTab('rps')}>রক পেপার সিজার</button>
      </div>
      <div className="lb-list" aria-live="polite">
        {loading && rows.length === 0 && <div className="state-box"><div className="spinner" /><p>র‍্যাংকিং লোড হচ্ছে…</p></div>}
        {!loading && !error && rows.length === 0 && <div className="state-box"><p>এই মোডে এখনো কেউ র‍্যাংকে নেই। প্রথম ম্যাচ খেলেই তালিকায় ওঠো!</p></div>}
        {error && <div className="state-box error-state"><p>{error}</p><button className="btn small ghost" onClick={() => { setLoading(true); setRetry((n) => n + 1); }}>আবার চেষ্টা</button></div>}
        {rows.map((u, i) => {
          const position = i + 1;
          return (
            <div key={u.id} className={`lbrow ${me?.id === u.id ? 'me' : ''}`}>
              <span className={`rk r${position <= 3 ? position : 0}`}>{['🥇', '🥈', '🥉'][position - 1] ?? toBn(position)}</span>
              <button type="button" className="lb-player" onClick={() => onOpenProfile?.(u.username)}>
                <b>{u.username}</b>
                {u.clan?.tag && <small className="clan-tag">{u.clan.tag}</small>}
              </button>
              <RankBadge trophies={u.trophies} tier={u.tier} size="sm" />
              <span className="lb-trophies">{toBn(u.trophies)} 🏆</span>
            </div>
          );
        })}
      </div>
      {hasMore && <button className="btn ghost lb-more" disabled={loading} onClick={loadMore}>{loading ? 'লোড হচ্ছে…' : 'আরও দেখো'}</button>}
      {me && <div className="lb-pinned">তোমার র‍্যাংক: <b>{myRank?.rank ? `#${toBn(myRank.rank)}` : 'এখনো তালিকায় নেই'}</b></div>}
      <p className="muted small">র‍্যাংক ট্রফির ভিত্তিতে নির্ধারিত।</p>
    </section>
    </div>
  );
}
