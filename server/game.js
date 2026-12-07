// Pure game rules for Rock-Head. No timers, no sockets: easy to test.
// side 0 = host (calls HEAD or TAIL in the toss, default HEAD), side 1 = guest (gets the other).

export const CRICKET_FORMATS = {
  o1: { label: '1 ওভার', balls: 6 },
  o2: { label: '2 ওভার', balls: 12 },
  o5: { label: '5 ওভার', balls: 30 },
  unl: { label: 'আনলিমিটেড বল', balls: Infinity },
};
export const RPS_FORMATS = { b3: { label: 'বেস্ট অফ ৩', wins: 2 }, b5: { label: 'বেস্ট অফ ৫', wins: 3 } };

// wickets per innings (cricket): the innings ends when this many batters are out
export const WICKET_CHOICES = [1, 2, 3, 5];
export const validWickets = (w) => WICKET_CHOICES.includes(Number(w));
export const normWickets = (w) => (validWickets(w) ? Number(w) : 1);

export const defaultFormat = (mode) => (mode === 'rps' ? 'b3' : 'o2');
export const validFormat = (mode, f) => (mode === 'rps' ? f in RPS_FORMATS : f in CRICKET_FORMATS);

const other = (s) => 1 - s;
const RPS_BEATS = { R: 'S', S: 'P', P: 'R' };

export class Match {
  constructor({ mode = 'cricket', format, wickets } = {}) {
    this.mode = mode;
    this.format = validFormat(mode, format) ? format : defaultFormat(mode);
    this.maxWickets = mode === 'rps' ? null : normWickets(wickets);
    this.reset();
  }

  reset() {
    this.picks = [null, null];
    this.winner = null; // 0, 1 or 'tie'
    this.last = null;
    if (this.mode === 'rps') {
      this.phase = 'round';
      this.round = 1;
      this.wins = [0, 0];
      this.need = RPS_FORMATS[this.format].wins;
    } else {
      this.phase = 'toss';
      this.callBy = null; // side that made the call (first come, first served)
      this.hostCall = 'head'; // what the host calls in the toss (guest gets the other)
      this.toss = null; // { sum, result, winner }
      this.chooser = null;
      this.innings = 1;
      this.batter = null;
      this.runs = 0;
      this.balls = 0;
      this.wickets = 0;
      this.scores = [null, null]; // innings 1 and 2 scores
      this.target = null;
      this.maxBalls = CRICKET_FORMATS[this.format].balls;
    }
  }

  validPick(v) {
    if (this.mode === 'rps') return v === 'R' || v === 'P' || v === 'S';
    if (!Number.isInteger(v)) return false;
    return this.phase === 'toss' ? v >= 1 && v <= 6 : v >= 0 && v <= 6;
  }

  randomPick(rng = Math.random) {
    if (this.mode === 'rps') return 'RPS'[Math.floor(rng() * 3)];
    return this.phase === 'toss' ? 1 + Math.floor(rng() * 6) : Math.floor(rng() * 7);
  }

  lock(side, v) {
    if (this.phase === 'tosschoice' || this.phase === 'over') return false;
    if (!this.validPick(v) || this.picks[side] !== null) return false;
    this.picks[side] = v;
    return true;
  }

  bothLocked() { return this.picks[0] !== null && this.picks[1] !== null; }

  autoFill(rng = Math.random) {
    for (const s of [0, 1]) if (this.picks[s] === null) this.picks[s] = this.randomPick(rng);
  }

  // Resolve the current turn using this.picks (call autoFill first if needed).
  resolve() {
    const p = this.picks;
    this.picks = [null, null];
    if (this.mode === 'rps') return this.#resolveRps(p);
    if (this.phase === 'toss') return this.#resolveToss(p);
    return this.#resolveBall(p);
  }

  // Whoever calls first takes HEAD or TAIL; the other side automatically gets the opposite.
  call(side, v) {
    if (this.mode !== 'cricket' || this.phase !== 'toss' || this.callBy !== null) return false;
    if ((side !== 0 && side !== 1) || (v !== 'head' && v !== 'tail')) return false;
    this.callBy = side;
    this.hostCall = side === 0 ? v : (v === 'head' ? 'tail' : 'head');
    return true;
  }

  #resolveToss(p) {
    const sum = p[0] + p[1];
    const result = sum % 2 === 1 ? 'head' : 'tail'; // 1:Head 2:Tail 3:Head ...
    const winner = result === this.hostCall ? 0 : 1;
    this.toss = { sum, result, winner };
    this.chooser = winner;
    this.phase = 'tosschoice';
    return (this.last = { type: 'toss', picks: p, sum, result, winner });
  }

  choose(side, what) {
    if (this.phase !== 'tosschoice' || side !== this.chooser) return false;
    if (what !== 'bat' && what !== 'bowl') return false;
    this.batter = what === 'bat' ? side : other(side);
    this.phase = 'ball';
    return true;
  }

  #resolveBall(p) {
    const bowler = other(this.batter);
    const bat = p[this.batter];
    const bowl = p[bowler];
    const out = bat === bowl;
    const res = { type: 'ball', picks: p, batter: this.batter, innings: this.innings, out, runs: out ? 0 : bat };
    this.balls += 1;
    if (out) this.wickets += 1; else this.runs += bat;

    let inningsOver = false;
    if (this.wickets >= this.maxWickets) inningsOver = true;
    if (this.balls >= this.maxBalls) inningsOver = true;
    if (this.innings === 2 && this.runs >= this.target) inningsOver = true;

    if (inningsOver) {
      this.scores[this.innings - 1] = this.runs;
      res.inningsOver = true;
      if (this.innings === 1) {
        this.target = this.runs + 1;
        this.innings = 2;
        this.batter = bowler;
        this.runs = 0; this.balls = 0; this.wickets = 0;
      } else {
        const first = other(this.batter); // batted first
        const s1 = this.scores[0];
        const s2 = this.scores[1];
        this.winner = s2 >= this.target ? this.batter : s2 === s1 ? 'tie' : first;
        this.phase = 'over';
        res.matchOver = true;
      }
    }
    return (this.last = res);
  }

  #resolveRps(p) {
    let outcome = 'draw';
    if (p[0] !== p[1]) outcome = RPS_BEATS[p[0]] === p[1] ? 0 : 1;
    const res = { type: 'rps', picks: p, outcome, round: this.round };
    if (outcome !== 'draw') {
      this.wins[outcome] += 1;
      this.round += 1;
      if (this.wins[outcome] >= this.need) {
        this.winner = outcome;
        this.phase = 'over';
        res.matchOver = true;
      }
    }
    return (this.last = res);
  }

  snapshot() {
    const base = { mode: this.mode, format: this.format, phase: this.phase, winner: this.winner };
    if (this.mode === 'rps') {
      return { ...base, round: this.round, wins: [...this.wins], need: this.need };
    }
    return {
      ...base,
      toss: this.toss,
      hostCall: this.hostCall,
      callBy: this.callBy,
      chooser: this.chooser,
      innings: this.innings,
      batter: this.batter,
      runs: this.runs,
      balls: this.balls,
      wickets: this.wickets,
      maxWickets: this.maxWickets,
      maxBalls: Number.isFinite(this.maxBalls) ? this.maxBalls : null,
      scores: [...this.scores],
      target: this.target,
    };
  }
}
