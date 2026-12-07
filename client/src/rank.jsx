import { RANK_TIERS, MIN_CLAN_CREATE_TROPHIES, rankOf } from '../../server/rank.js';

export { RANK_TIERS, MIN_CLAN_CREATE_TROPHIES, rankOf };

const BN = '০১২৩৪৫৬৭৮৯';
export const toBn = (n) => String(n).replace(/\d/g, (d) => BN[d]);

function TierGlyph({ id, color, accent }) {
  switch (id) {
    case 'bronze':
      return (
        <>
          <path d="M16 3 L27 8 V16 C27 22.5 22 27 16 29 C10 27 5 22.5 5 16 V8 Z" fill={color} stroke={accent} strokeWidth="1.8" />
          <circle cx="16" cy="15.5" r="4.5" fill={accent} opacity="0.9" />
        </>
      );
    case 'silver':
      return (
        <>
          <path d="M16 2.5 L28 8 V16.5 C28 23 22.5 27.5 16 29.5 C9.5 27.5 4 23 4 16.5 V8 Z" fill={color} stroke={accent} strokeWidth="1.8" />
          <polygon points="16,9 18.5,14 24,14.5 19.8,18.2 21,23.5 16,20.5 11,23.5 12.2,18.2 8,14.5 13.5,14" fill={accent} />
        </>
      );
    case 'gold':
      return (
        <>
          <polygon points="16,2 28,9 26,23 16,30 6,23 4,9" fill={color} stroke={accent} strokeWidth="1.8" />
          <polygon points="16,7 19,13 25,13.5 20.5,17.5 22,23.5 16,20 10,23.5 11.5,17.5 7,13.5 13,13" fill={accent} />
        </>
      );
    case 'platinum':
      return (
        <>
          <polygon points="16,2 29,11 24,27 8,27 3,11" fill={color} stroke={accent} strokeWidth="1.8" />
          <polygon points="16,7 22,14 16,23 10,14" fill={accent} opacity="0.92" />
        </>
      );
    case 'diamond':
      return (
        <>
          <polygon points="16,2 29,12 16,30 3,12" fill={color} stroke={accent} strokeWidth="1.8" />
          <polygon points="16,6 23,12.5 16,24 9,12.5" fill={accent} opacity="0.88" />
        </>
      );
    case 'master':
      return (
        <>
          <path d="M4 22 L7 8 L13 14 L16 5 L19 14 L25 8 L28 22 Z" fill={color} stroke={accent} strokeWidth="1.7" strokeLinejoin="round" />
          <rect x="6" y="23" width="20" height="4.5" rx="2" fill={accent} />
        </>
      );
    default: // legend
      return (
        <>
          <polygon points="16,1.5 20,9 28.5,8.5 24,16 28.5,23.5 20,23 16,30.5 12,23 3.5,23.5 8,16 3.5,8.5 12,9" fill={color} stroke={accent} strokeWidth="1.6" />
          <circle cx="16" cy="16" r="5" fill={accent} />
        </>
      );
  }
}

export function RankBadge({ trophies = 0, tier: passedTier = null, size = 'sm', showLabel = false, bangla = false }) {
  const rk = passedTier || rankOf(trophies);
  const px = size === 'lg' ? 40 : size === 'md' ? 28 : 22;
  return (
    <span className={`rk-badge ${size}`} title={`${rk.label} (${rk.labelBn})`}>
      <svg width={px} height={px} viewBox="0 0 32 32" aria-hidden="true">
        <TierGlyph id={rk.id} color={rk.color} accent={rk.accent} />
      </svg>
      <span className="rk-div" style={{ color: rk.accent }}>{rk.division}</span>
      {showLabel && <span className="rk-lbl">{bangla ? rk.labelBn : rk.label}</span>}
    </span>
  );
}

export const CLAN_ICONS = [
  { id: 'shield', label: 'ঢাল' },
  { id: 'crown', label: 'মুকুট' },
  { id: 'flame', label: 'আগুন' },
  { id: 'sword', label: 'তলোয়ার' },
  { id: 'star', label: 'তারা' },
  { id: 'bolt', label: 'বিদ্যুৎ' },
];

export const CLAN_COLORS = ['#ffb533', '#3ec9a7', '#ff5d5d', '#4da6ff', '#b46cff', '#ff8a3d'];

export function ClanBadge({ badge = 'shield:#ffb533', size = 'md' }) {
  const [icon = 'shield', color = '#ffb533'] = String(badge || 'shield:#ffb533').split(':');
  const px = size === 'lg' ? 46 : size === 'sm' ? 22 : 32;
  return (
    <svg width={px} height={px} viewBox="0 0 32 32" className="clan-svg" aria-hidden="true">
      <path d="M16 2 L28 7 V16 C28 23 22.5 28 16 30 C9.5 28 4 23 4 16 V7 Z" fill="#101a2e" stroke={color} strokeWidth="2.2" />
      {icon === 'crown' && <path d="M8 20 L10 11 L14 15 L16 9 L18 15 L22 11 L24 20 Z" fill={color} />}
      {icon === 'flame' && <path d="M16 7 C19 11 22 14 21 19 C20.5 22 18.5 24 16 24 C13.5 24 11.5 22 11 19 C10.5 15.5 13 13 14 11 C14.5 13 15.5 13 16 7 Z" fill={color} />}
      {icon === 'sword' && <path d="M21 8 L23 10 L14 19 L16 21 L14 23 L12 21 L9 24 L8 23 L11 20 L9 18 L11 16 L13 18 Z" fill={color} />}
      {icon === 'star' && <polygon points="16,7 18.7,13 25,13.5 20.2,17.8 21.6,24 16,20.5 10.4,24 11.8,17.8 7,13.5 13.3,13" fill={color} />}
      {icon === 'bolt' && <polygon points="18,6 10,17 15.5,17 14,26 22,15 16.5,15" fill={color} />}
      {icon === 'shield' && <circle cx="16" cy="15.5" r="5" fill={color} />}
    </svg>
  );
}
