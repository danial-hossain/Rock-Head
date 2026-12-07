// Pure rank tier calculation shared by server and client.

export const MIN_CLAN_CREATE_TROPHIES = 300; // Silver III or higher

export const RANK_TIERS = [
  { id: 'bronze',   name: 'Bronze',   bn: 'ব্রোঞ্জ',     min: 0,    max: 299,  color: '#cd7f32', accent: '#f3b27a' },
  { id: 'silver',   name: 'Silver',   bn: 'সিলভার',     min: 300,  max: 699,  color: '#b8c4d4', accent: '#eef4ff' },
  { id: 'gold',     name: 'Gold',     bn: 'গোল্ড',      min: 700,  max: 1199, color: '#f5b82e', accent: '#ffe999' },
  { id: 'platinum', name: 'Platinum', bn: 'প্ল্যাটিনাম', min: 1200, max: 1799, color: '#3ec9a7', accent: '#a8f7e4' },
  { id: 'diamond',  name: 'Diamond',  bn: 'ডায়মন্ড',    min: 1800, max: 2499, color: '#4da6ff', accent: '#b8dcff' },
  { id: 'master',   name: 'Master',   bn: 'মাস্টার',    min: 2500, max: 3499, color: '#b46cff', accent: '#e2c4ff' },
  { id: 'legend',   name: 'Legend',   bn: 'লেজেন্ড',    min: 3500, max: null, color: '#ff5263', accent: '#ffd166' },
];

const DIVISIONS = ['III', 'II', 'I'];

export function rankOf(trophies) {
  const t = Math.max(0, Math.floor(Number(trophies) || 0));
  let tierIndex = 0;
  for (let i = 0; i < RANK_TIERS.length; i++) {
    const tier = RANK_TIERS[i];
    if (t >= tier.min && (tier.max === null || t <= tier.max)) {
      tierIndex = i;
      break;
    }
  }
  const tier = RANK_TIERS[tierIndex];
  let divIndex;
  if (tier.max === null) {
    // Legend: 3500-3999 (III), 4000-4499 (II), 4500+ (I)
    divIndex = Math.min(2, Math.floor((t - tier.min) / 500));
  } else {
    const span = tier.max - tier.min + 1;
    divIndex = Math.min(2, Math.floor(((t - tier.min) * 3) / span));
  }
  const division = DIVISIONS[divIndex];
  const index = tierIndex * 3 + divIndex; // 0 .. 20 monotonic rank index
  return {
    id: tier.id,
    name: tier.name,
    bn: tier.bn,
    division,
    label: `${tier.name} ${division}`,
    labelBn: `${tier.bn} ${division}`,
    color: tier.color,
    accent: tier.accent,
    min: tier.min,
    max: tier.max,
    tierIndex,
    divIndex,
    index,
  };
}
