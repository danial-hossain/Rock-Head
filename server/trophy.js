// Pure dynamic trophy calculation for Rock-Head.
// Server-authoritative: clients never supply trophy deltas.

export const FORMAT_WEIGHTS = {
  o1: 0.8,
  o2: 1.0,
  o5: 1.3,
  unl: 1.2,
  b3: 0.9,
  b5: 1.15,
};

const FORMAT_LABELS = {
  o1: '১ ওভার',
  o2: '২ ওভার',
  o5: '৫ ওভার',
  unl: 'আনলিমিটেড',
  b3: 'বেস্ট অফ ৩',
  b5: 'বেস্ট অফ ৫',
};

export const BOT_DAILY_WIN_CAP = 10;

const clamp = (v, lo, hi) => Math.max(lo, Math.min(hi, v));
const signedStr = (n) => (n > 0 ? `+${n}` : `${n}`);

export function calculateTrophyDelta({
  mode = 'cricket',
  format = 'o2',
  result = 'win',
  myTrophies = 0,
  oppTrophies = 0,
  matchStats = {},
  vsBot = false,
  leftEarly = false,
  botWinsToday = 0,
  recentPairCount = 0,
  clanBattle = false,
} = {}) {
  const safeTrophies = Math.max(0, Math.floor(Number(myTrophies) || 0));
  const safeOpp = Math.max(0, Math.floor(Number(oppTrophies) || 0));

  if (clanBattle) {
    return {
      delta: 0,
      rawDelta: 0,
      newTrophies: safeTrophies,
      breakdown: [{ label: 'ক্ল্যান ফ্রেন্ডলি ম্যাচ', value: '0' }],
    };
  }

  if (leftEarly && matchStats.beforeFirstPlay) {
    return {
      delta: 0,
      rawDelta: 0,
      newTrophies: safeTrophies,
      breakdown: [{ label: 'ম্যাচ শুরুর আগে বাতিল', value: '0' }],
    };
  }

  if (result === 'tie') {
    return {
      delta: 0,
      rawDelta: 0,
      newTrophies: safeTrophies,
      breakdown: [{ label: 'ম্যাচ ড্র', value: '0' }],
    };
  }

  const formatWeight = FORMAT_WEIGHTS[format] ?? 1.0;
  const totalTurns = Math.max(0, Number(matchStats.totalTurns) || 0);
  const autoPicks = Math.max(0, Number(matchStats.autoPicks) || 0);
  let autoRatio = totalTurns > 0 ? autoPicks / totalTurns : 0;
  if (mode === 'rps' && Number.isFinite(matchStats.durationMs) && matchStats.durationMs < 25000 && autoPicks > 0) {
    autoRatio = Math.max(autoRatio, 0.5);
  }

  let activityMult = 1.0;
  if (autoRatio >= 0.5) activityMult = result === 'win' ? 0.5 : 1.25;
  else if (autoRatio > 0) activityMult = result === 'win' ? 0.85 : 1.1;

  // Vs-Bot rules: max +6 on win (format weighted), -0 on loss, max 10 wins/day
  if (vsBot) {
    if (result !== 'win') {
      return {
        delta: 0,
        rawDelta: 0,
        newTrophies: safeTrophies,
        breakdown: [{ label: 'বট ম্যাচে হারলে ট্রফি কমে না', value: '0' }],
      };
    }
    if (botWinsToday >= BOT_DAILY_WIN_CAP) {
      return {
        delta: 0,
        rawDelta: 0,
        newTrophies: safeTrophies,
        breakdown: [{ label: 'দৈনিক ১০ বট জয়ের সীমা পূর্ণ', value: '0' }],
      };
    }
    const rawBot = clamp(Math.round(5 * formatWeight * activityMult), 1, 6);
    const breakdown = [
      { label: 'বট জয় বেস', value: '+5' },
      ...(formatWeight !== 1 ? [{ label: `ফরম্যাট (${FORMAT_LABELS[format] ?? format})`, value: `×${formatWeight}` }] : []),
      ...(activityMult !== 1 ? [{ label: 'অ্যাক্টিভিটি', value: `×${activityMult}` }] : []),
      { label: 'মোট', value: `+${rawBot} 🏆` },
    ];
    return {
      delta: rawBot,
      rawDelta: rawBot,
      newTrophies: safeTrophies + rawBot,
      breakdown,
    };
  }

  // Human vs Human
  const isWin = result === 'win';
  const base = isWin ? 20 : -16;
  const diff = safeOpp - safeTrophies;
  const strength = isWin
    ? clamp(diff / 25, -6, 12)
    : -clamp(-diff / 30, -8, 6);

  let perf = 1.0;
  let perfLabel = null;
  let flatBonus = 0;
  const flatNotes = [];

  if (mode === 'cricket') {
    const s1 = Number(matchStats.scores?.[0] ?? 0);
    const s2 = Number(matchStats.scores?.[1] ?? 0);
    const target = Number(matchStats.target ?? (s1 + 1));
    if (isWin) {
      let marginRatio = 0;
      if (matchStats.wonByChasing) {
        const mb = matchStats.maxBalls;
        const b2 = Number(matchStats.balls2 ?? 0);
        marginRatio = Number.isFinite(mb) && mb > 0 ? clamp((mb - b2) / mb, 0, 1) : 0.2;
      } else if (target > 0) {
        marginRatio = clamp((s1 - s2) / target, 0, 1);
      }
      const wicketBonus = format !== 'unl' ? Math.min(0.15, Math.max(0, Number(matchStats.unusedWickets) || 0) * 0.05) : 0;
      perf = +(1 + clamp(marginRatio, 0, 0.4) + wicketBonus).toFixed(2);
      if (perf >= 1.2) perfLabel = 'বড় ব্যবধানে জয়';
      else if (perf > 1.04) perfLabel = 'ভালো মার্জিন';
    } else {
      const closeness = target > 0 ? clamp(1 - Math.abs(s1 - s2) / target, 0, 1) : 0;
      perf = +(1 - clamp(closeness, 0, 0.35)).toFixed(2);
      if (perf <= 0.85) perfLabel = 'হাড্ডাহাড্ডি হার';
    }

    const myRuns = Number(matchStats.myRuns ?? 0);
    if (myRuns >= 30 && (format === 'o5' || format === 'unl')) {
      flatBonus += 3;
      flatNotes.push({ label: '৩০+ রান বোনাস', value: '+3' });
    }
    if (matchStats.myOut && myRuns === 0) {
      flatBonus -= 2;
      flatNotes.push({ label: 'ডাক (০ রান আউট)', value: '-2' });
    }
  } else {
    const myW = Number(matchStats.myWins ?? 0);
    const oppW = Number(matchStats.oppWins ?? 0);
    if (isWin) {
      if (oppW === 0) {
        perf = 1.25;
        perfLabel = 'ক্লিন সুইপ';
      } else if (myW - oppW === 1) {
        perf = 0.9;
        perfLabel = 'হাড্ডাহাড্ডি জয়';
      } else {
        perf = 1.05;
        perfLabel = 'জয় মার্জিন';
      }
    } else if (myW === 0) {
      perf = 1.2;
      perfLabel = 'ক্লিন সুইপ হার';
    } else if (oppW - myW === 1) {
      perf = 0.8;
      perfLabel = 'হাড্ডাহাড্ডি হার';
    }
  }

  let raw = Math.round((base + strength) * formatWeight * perf * activityMult) + flatBonus;
  raw = isWin ? clamp(raw, 4, 45) : clamp(raw, -40, -3);

  let boosted = false;
  if (recentPairCount >= 3 && raw > 0) {
    raw = Math.max(1, Math.round(raw * 0.25));
    boosted = true;
  }

  const delta = Math.max(-safeTrophies, raw);
  const newTrophies = Math.max(0, safeTrophies + delta);

  const strengthRounded = Math.round(strength);
  const breakdown = [
    { label: 'বেস', value: signedStr(base) },
    ...(strengthRounded !== 0 ? [{ label: 'প্রতিপক্ষ শক্তি', value: signedStr(strengthRounded) }] : []),
    ...(formatWeight !== 1 ? [{ label: `ফরম্যাট (${FORMAT_LABELS[format] ?? format})`, value: `×${formatWeight}` }] : []),
    ...(perfLabel && perf !== 1 ? [{ label: perfLabel, value: `×${perf}` }] : []),
    ...(activityMult !== 1 ? [{ label: 'অ্যাক্টিভিটি', value: `×${activityMult}` }] : []),
    ...flatNotes,
    ...(boosted ? [{ label: 'বুস্টিং লিমিট', value: '×0.25' }] : []),
    { label: 'মোট', value: `${signedStr(delta)} 🏆` },
  ];

  return {
    delta,
    rawDelta: raw,
    newTrophies,
    breakdown,
  };
}
