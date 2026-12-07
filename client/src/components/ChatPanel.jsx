import { useEffect, useRef, useState } from 'react';

function fmtTime(iso) {
  if (!iso) return '';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '';
  return d.toLocaleTimeString('bn-BD', { hour: '2-digit', minute: '2-digit' });
}

export default function ChatPanel({
  title,
  subtitle = '',
  messages = [],
  myId,
  onSend,
  onLoadMore,
  hasMore = false,
  loadingMore = false,
  typingText = '',
  onTyping,
  onReport,
  onClickUser,
  headerExtra = null,
  inviteCard = null,
  onAcceptInvite,
  onDismissInvite,
  emptyText = 'এখনো কোনো মেসেজ নেই। কথা শুরু করো!',
  onClose,
}) {
  const [text, setText] = useState('');
  const listRef = useRef(null);
  const typingTimer = useRef(null);

  useEffect(() => {
    const el = listRef.current;
    if (el) el.scrollTop = el.scrollHeight;
  }, [messages.length, inviteCard]);

  const send = (e) => {
    e.preventDefault();
    const clean = text.trim();
    if (!clean) return;
    onSend?.(clean);
    setText('');
    onTyping?.(false);
  };

  const handleChange = (val) => {
    setText(val);
    if (!onTyping) return;
    onTyping(Boolean(val.trim()));
    clearTimeout(typingTimer.current);
    typingTimer.current = setTimeout(() => onTyping(false), 1800);
  };

  return (
    <div className="chat-panel">
      {(title || onClose) && (
        <div className="chat-head">
          <div className="chat-title">
            <b>{title}</b>
            {subtitle && <small className="muted">{subtitle}</small>}
          </div>
          <div className="chat-actions">
            {headerExtra}
            {onClose && <button type="button" className="icon" onClick={onClose} title="বন্ধ করো">✕</button>}
          </div>
        </div>
      )}

      <div className="chat-list" ref={listRef}>
        {hasMore && (
          <button type="button" className="btn small ghost chat-more" disabled={loadingMore} onClick={onLoadMore}>
            {loadingMore ? 'লোড হচ্ছে…' : 'পুরনো মেসেজ দেখো'}
          </button>
        )}
        {messages.length === 0 && !inviteCard && <p className="muted chat-empty">{emptyText}</p>}

        {messages.map((m) => {
          if (m.kind === 'system') {
            return (
              <div key={m.id} className="chat-sys">
                <span>{m.text}</span>
              </div>
            );
          }
          const senderId = m.from ?? m.user_id;
          const mine = Number(senderId) === Number(myId);
          const senderName = m.fromName ?? m.username ?? '';
          return (
            <div key={m.id} className={`chat-row ${mine ? 'mine' : 'theirs'}`}>
              {!mine && senderName && (
                <button
                  type="button"
                  className="chat-sender"
                  onClick={() => onClickUser?.(senderName)}
                >
                  {senderName}
                </button>
              )}
              <div className="chat-bubble">
                <span>{m.text}</span>
                <div className="chat-meta">
                  <small>{fmtTime(m.at ?? m.created_at)}</small>
                  {!mine && onReport && (
                    <button
                      type="button"
                      className="chat-rep"
                      title="রিপোর্ট করো"
                      onClick={() => onReport(m)}
                    >
                      ⚑
                    </button>
                  )}
                </div>
              </div>
            </div>
          );
        })}

        {inviteCard && (
          <div className="chat-inv">
            <div>
              <b>{inviteCard.from?.username}</b> তোমাকে{' '}
              {inviteCard.mode === 'rps' ? 'রক পেপার সিজার' : 'হ্যান্ড ক্রিকেট'} খেলতে ডাকছে
              {inviteCard.clanBattle ? ' (ক্ল্যান ব্যাটল)' : ''}
            </div>
            <div className="grid2">
              <button type="button" className="btn small" onClick={onAcceptInvite}>যোগ দাও</button>
              <button type="button" className="btn small ghost" onClick={onDismissInvite}>পরে</button>
            </div>
          </div>
        )}
      </div>

      {typingText && <div className="chat-typing">{typingText}</div>}

      <form className="chat-form" onSubmit={send}>
        <input
          value={text}
          maxLength={300}
          placeholder="মেসেজ লেখো (সর্বোচ্চ ৩০০ অক্ষর)…"
          onChange={(e) => handleChange(e.target.value)}
        />
        <button type="submit" className="btn chat-send" disabled={!text.trim()}>পাঠাও</button>
      </form>
    </div>
  );
}
