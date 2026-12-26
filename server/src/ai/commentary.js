// AI commentary and innings summaries, written in advance from the planned balls.
//
// When it calls the AI (only on the simulator leader, only while fans are connected, at most
// once per innings, also across restarts: a row in commentary_requests claims the innings):
//   - when an innings is planned (about 80 s before it starts),
//   - when an innings starts, or the first fan connects, if it has no call yet (then only
//     for its balls not bowled yet).
//   - After half the day's budget is used, only every third innings, to save some for later.
// One call returns a line for every ball, plus the numbers of the 3 best summary facts.
//
// Every line is checked before use (checkLine): its numbers, player names and event words
// must fit that ball and earlier ones only, and it may not mention anything the ball data
// does not have (shot type, direction, fielders, crowd, pitch...).
// The summary is written by our code: its sentence and ~10 true facts. The AI only picks 3. A line that fails, or is not ready when its ball
// is bowled, is replaced by a template. Nothing is shown before its ball is bowled: lineFor()
// is only called for bowled balls, summaryFor() only when the innings has ended.

import { readFileSync } from 'node:fs';
import { MODELS } from './models.js';
import { AiUnavailable, parseJson } from './groq.js';
import { ballFacts, eventOf, allowedNumbers, numbersIn, playersIn, replayInnings, formatOvers, runRate } from './facts.js';
import { toPublicBall } from '../matches/ballJson.js';

const TEMPLATES = JSON.parse(readFileSync(new URL('./templates.json', import.meta.url), 'utf8'));

function fill(template, values) {
  return template.replace(/\{(\w+)\}/g, (_, key) => values[key] ?? '');
}

// A template line for one ball. The same ball always gets the same line.
export function templateLine(ball) {
  const list = TEMPLATES[eventOf(ball)];
  const pick = list[(ball.seq ?? ball.ballIndex) % list.length];
  return fill(pick, {
    bowler: ball.bowler, batter: ball.striker, kind: ball.wicketKind,
    score: `${ball.score.runs}/${ball.score.wickets}`,
  });
}

// Players who have appeared by ball i (batted, bowled or got out).
function appearedBy(balls, i) {
  const names = new Set();
  for (const b of balls.slice(0, i + 1)) {
    for (const name of [b.striker, b.nonStriker, b.bowler, b.playerOut]) if (name) names.add(name);
  }
  return names;
}

// Event words that must match what happened on this ball.
const EVENT_WORDS = [
  [/\b(out|wicket|dismissed|caught|lbw|stumped|departs)\b/i, (b) => b.isWicket],
  [/\bsix(es)?\b|\bmaximum\b/i, (b) => b.runsBat === 6],
  [/\bfour\b|\bboundary\b/i, (b) => b.runsBat === 4],
  [/\bwide\b/i, (b) => b.extraType === 'wide'],
  [/\bno[- ]?ball\b/i, (b) => b.extraType === 'no_ball'],
  [/\bfree[- ]hit\b/i, (b) => b.freeHit || b.extraType === 'no_ball'],
];

// Is this AI line about balls[i] allowed? Uses only facts of balls[0..i].
export function checkLine(line, balls, facts, i) {
  if (typeof line !== 'string' || line.length === 0 || line.length > 160) return false;
  const allowed = allowedNumbers(facts.slice(0, i + 1));
  if (numbersIn(line).some((n) => !allowed.has(String(Number(n))))) return false;
  const appeared = appearedBy(balls, i);
  if (playersIn(line).some((name) => !appeared.has(name))) return false;
  if (mentionsMissingDetail(line)) return false;
  return EVENT_WORDS.every(([words, fits]) => !words.test(line) || fits(balls[i]));
}

// Words about things our ball data does not contain: shot type, direction, fielders, the crowd,
// the pitch, the kind of delivery or the umpire. A line with any of them is invented detail.
// Whole words only, so "overs" or "wicket" never match "over" or "wick".
const NOT_IN_DATA = new RegExp(
  '\\b(' + [
    // shot types
    'drives?', 'driven', 'drove', 'driving', 'cuts?', 'cutting', 'pull(s|ed|ing)?', 'hook(s|ed)?',
    'sweep(s|ing)?', 'swept', 'flick(s|ed)?', 'glance[sd]?', 'edge[sd]?', 'nick(s|ed)?', 'slog(s|ged)?',
    'scoop(s|ed)?', 'loft(s|ed)?', 'dab(s|bed)?', 'nudge[sd]?', 'punch(es|ed)?', 'smash(es|ed)?',
    'heave[sd]?', 'tap(s|ped)?', 'push(es|ed)?', 'block(s|ed)?', 'defend(s|ed)?', 'defen[cs]e',
    'leaves?', 'paddle[sd]?', 'ramp(s|ed)?', 'uppercut', 'steer(s|ed)?', 'guide[sd]?', 'clip(s|ped)?',
    'whip(s|ped)?', 'shots?', 'miss(es|ed)?', 'beaten', 'beats?',
    // direction and field positions
    'covers?', 'point', 'mid-?wicket', 'mid-?on', 'mid-?off', 'long-?on', 'long-?off', 'third man',
    'fine leg', 'square', 'straight', '(leg|off|on)[- ]?side', 'deep', 'gaps?', 'ropes?', 'fence',
    'stands', 'sight ?screen', 'downtown', 'behind', 'outside off', 'pads',
    // fielders
    'fielders?', 'fielding', 'keeper', 'wicket-?keeper', 'slips?', 'gully', 'catch(es)?', 'dropped',
    'misfield(ed)?', 'throws?', 'dive[sd]?', 'diving',
    // crowd, ground, conditions, umpire
    'crowds?', 'fans', 'spectators', 'stadium', 'ground', 'outfield', 'pitch(es)?', 'surface', 'turf',
    'weather', 'rain', 'sun', 'dew', 'sky', 'umpires?',
    // kind of delivery
    'yorkers?', 'bouncers?', 'short', 'full', 'full toss', 'length', 'line', 'spin(s|ner)?', 'turn(s|ed)?',
    'seam', 'swing(s|ing)?', 'pace', 'slower', 'googly', 'cutter', 'overstep(s|ped)?', 'front foot',
  ].join('|') + ')\\b',
  'i'
);

export function mentionsMissingDetail(line) {
  return NOT_IN_DATA.test(line);
}

// ── Innings summary ─────────────────────────────────────────────────────────
// Our code writes the summary sentence and about 10 true facts from the balls. The AI only
// picks the best 3 facts by number; it writes no text. If it fails, our code picks.

const at = (b) => `Over ${b.over - 1}.${b.ballInOver}`;
const count = (n, one, many) => `${n} ${n === 1 ? one : many}`; // count(1, 'ball', 'balls') -> '1 ball'

// Up to 10 facts, each { text, weight } (weight: how our code ranks it when it picks).
export function summaryFacts(balls, maxLegalBalls) {
  const state = replayInnings(balls, maxLegalBalls).at(-1);
  const facts = [];
  const batters = Object.values(state.batters).filter((b) => b.balls > 0)
    .sort((a, b) => b.runs - a.runs || a.balls - b.balls);
  const bowlers = Object.values(state.bowlers).sort((a, b) => b.wickets - a.wickets || a.runs - b.runs);

  for (const b of balls.filter((x) => x.isWicket).slice(0, 4)) {
    facts.push({ text: `${at(b)}: ${b.bowler} dismissed ${b.playerOut} (${b.wicketKind})`, weight: 5 });
  }
  for (const b of balls.filter((x) => x.runsBat === 6).slice(0, 3)) {
    facts.push({ text: `${at(b)}: ${b.striker} hit ${b.bowler} for six`, weight: 4 });
  }
  if (batters[0]) {
    facts.push({ text: `${batters[0].name} top-scored with ${batters[0].runs} off ${count(batters[0].balls, 'ball', 'balls')}`, weight: 6 });
  }
  if (batters[1]) facts.push({ text: `${batters[1].name} made ${batters[1].runs} off ${count(batters[1].balls, 'ball', 'balls')}`, weight: 2 });
  if (bowlers[0]?.wickets > 0) {
    facts.push({ text: `${bowlers[0].name} took ${bowlers[0].wickets} for ${bowlers[0].runs}`, weight: 5 });
  }

  // Runs per over: the most expensive one, and a maiden if there was one.
  const overs = new Map();
  for (const b of balls) {
    const o = overs.get(b.over) ?? { over: b.over, bowler: b.bowler, runs: 0, legal: 0 };
    o.runs += b.runsBat + b.extraRuns;
    if (b.extraType !== 'wide' && b.extraType !== 'no_ball') o.legal += 1;
    overs.set(b.over, o);
  }
  const list = [...overs.values()];
  const dear = [...list].sort((a, b) => b.runs - a.runs || a.over - b.over)[0];
  if (dear) facts.push({ text: `Over ${dear.over}, bowled by ${dear.bowler}, cost ${count(dear.runs, 'run', 'runs')}`, weight: 3 });
  const maiden = list.find((o) => o.runs === 0 && o.legal === 6);
  if (maiden) facts.push({ text: `${maiden.bowler} bowled a maiden in over ${maiden.over}`, weight: 3 });

  const fours = batters.reduce((n, b) => n + b.fours, 0);
  const sixes = batters.reduce((n, b) => n + b.sixes, 0);
  facts.push({ text: `${count(fours, 'four', 'fours')} and ${count(sixes, 'six', 'sixes')} in the innings`, weight: 1 });
  const e = state.extras;
  facts.push({ text: `Extras: ${e.wides + e.noBalls + e.byes} (${count(e.wides, 'wide', 'wides')}, ${count(e.noBalls, 'no-ball', 'no-balls')}, ${count(e.byes, 'bye', 'byes')})`, weight: 0 });
  return facts.slice(0, 10);
}

// The summary sentence, always written by our code.
export function summaryText(balls, maxLegalBalls) {
  const state = replayInnings(balls, maxLegalBalls).at(-1);
  const last = balls.at(-1);
  let text = `${last.battingTeam} made ${state.runs}/${state.wickets} in ${formatOvers(state.legalBalls)} overs ` +
    `(run rate ${runRate(state.runs, state.legalBalls).toFixed(2)}).`;
  if (last.target !== null) {
    const short = last.target - state.runs;
    text += short <= 0
      ? ` They reached the target of ${last.target}.`
      : ` They finished ${short} ${short === 1 ? 'run' : 'runs'} short of the target of ${last.target}.`;
  }
  return text;
}

// Our code's pick: the 3 facts with the highest weight (earlier facts first on a tie).
export function codePick(facts) {
  return facts.map((f, i) => ({ ...f, i })).sort((a, b) => b.weight - a.weight || a.i - b.i).slice(0, 3)
    .map((f) => f.i).sort((a, b) => a - b);
}

// The AI's pick, checked: exactly 3 different fact numbers (1-based) that exist.
export function validPick(pick, factCount) {
  if (!Array.isArray(pick) || pick.length !== 3) return null;
  const idx = pick.map((n) => Number(n) - 1);
  if (idx.some((i) => !Number.isInteger(i) || i < 0 || i >= factCount)) return null;
  if (new Set(idx).size !== 3) return null;
  return idx.sort((a, b) => a - b);
}

// The whole summary. aiPick: 0-based fact indexes chosen by the AI, or null.
export function buildSummary(balls, maxLegalBalls, aiPick = null) {
  const facts = summaryFacts(balls, maxLegalBalls);
  const pick = aiPick && aiPick.every((i) => i < facts.length) ? aiPick : codePick(facts);
  return {
    text: summaryText(balls, maxLegalBalls),
    highlights: pick.map((i) => facts[i].text),
    source: pick === aiPick ? 'ai' : 'template',
  };
}

const SYSTEM = `You are a T20 cricket commentator. You get the facts of upcoming balls of one innings.
Write one short, lively line (under 120 characters) for each ball.
Rules for every line:
- Use ONLY the facts of that ball and earlier balls. Never hint at what happens on later balls.
- Use only numbers that appear in the facts, and only player names that have appeared so far.
- Do not mention anything that is not in the facts: no shot type (drive, cut, pull, flick...),
  no direction or field position (covers, point, third man, deep, the rope...), no fielders or
  keeper, no crowd, no pitch or ground, no kind of delivery (short, full, yorker, spin...), no
  umpire. Say who bowled, who batted, what happened, the runs and the score.
Then pick the 3 best highlights of the innings from "summaryFacts" by their number "n".
Reply with JSON only: {"lines":[{"ball":<ball number>,"text":"..."}],"highlights":[n,n,n]}`;

export class CommentaryService {
  constructor({ db, ai, simulator, budget, hasFans = () => false, timeoutMs = 20_000, log = console }) {
    Object.assign(this, { db, ai, simulator, budget, hasFans, timeoutMs, log });
    this.lines = new Map(); // "run/innings/ballIndex" -> checked AI line (private until bowled)
    this.summaries = new Map(); // "run/innings" -> the AI's 3 fact numbers, 0-based (private until the innings ends)
    this.decided = new Map(); // "run/innings/ballIndex" -> the line shown for a bowled ball (decided once)
    this.pending = Promise.resolve(); // background work, for tests to wait on

    simulator.on('planned', (position) => this.maybeGenerate(position));
    simulator.on('ball', (ball) => {
      if (ball.ballIndex !== 0) return;
      this.maybeGenerate({ runNo: ball.runNo, innings: ball.innings });
      if (ball.innings === 1) this.forgetBefore(ball.runNo - simulator.keepRuns + 1);
    });
    simulator.on('lead', () => this.loadStored());
  }

  maxLegalBalls() {
    return this.simulator.match.overs_per_innings * 6;
  }

  // The first fan connected: commentary for the innings being bowled (or about to start).
  onFirstFan() {
    const sim = this.simulator;
    const next = sim.upcoming?.[0];
    if (next) this.maybeGenerate({ runNo: next.run_no, innings: next.innings });
  }

  // Never awaited by the ball path: it only starts background work.
  maybeGenerate(position) {
    this.pending = this.pending
      .then(() => this.generateIfAllowed(position))
      .catch((err) => this.log.error(`Commentary: ${err.message}`));
    return this.pending;
  }

  async generateIfAllowed({ runNo, innings }) {
    const sim = this.simulator;
    if (!this.ai || !this.hasFans() || !sim.canServe()) return;
    const planned = sim.upcoming.filter((r) => r.run_no === runNo && r.innings === innings);
    if (planned.length === 0) return;

    // Half the day's budget used: only every third innings from now on.
    const model = MODELS.commentary;
    const used = await this.budget.usedToday(model.id);
    const overHalf = used.requests >= model.perDay / 2 || used.tokens >= model.tokensPerDay / 2;
    if (overHalf && (runNo * 2 + innings) % 3 !== 0) return;

    // At most one call per innings, even across restarts and servers.
    const claim = await this.db.query(
      `INSERT INTO commentary_requests (match_id, run_no, innings) VALUES ($1, $2, $3)
       ON CONFLICT DO NOTHING`,
      [sim.matchId, runNo, innings]
    );
    if (claim.rowCount === 0) return;
    await this.generate(runNo, innings, planned);
  }

  async generate(runNo, innings, planned) {
    const sim = this.simulator;
    const bowled = sim.balls.filter((b) => b.runNo === runNo && b.innings === innings);
    const balls = [...bowled, ...planned.map((r) => toPublicBall(r))]; // the whole innings, in order
    const facts = ballFacts(balls, this.maxLegalBalls());
    const first = bowled.length; // lines are needed from this ball on

    const user = JSON.stringify({
      battingTeam: balls[0].battingTeam,
      bowlingTeam: balls[0].bowlingTeam,
      target: balls[0].target,
      scoreBeforeTheseBalls: first > 0 ? facts[first - 1].score : '0/0',
      balls: facts.slice(first),
      // Our code's facts about the whole innings; the AI only picks 3 by number.
      summaryFacts: summaryFacts(balls, this.maxLegalBalls()).map((f, i) => ({ n: i + 1, text: f.text })),
    });
    let reply;
    try {
      const { text } = await this.ai.complete({
        model: MODELS.commentary, system: SYSTEM, user, maxTokens: 3000, timeoutMs: this.timeoutMs,
      });
      reply = parseJson(text);
    } catch (err) {
      if (err instanceof AiUnavailable) return this.log.info(`Commentary: templates for ${runNo}/${innings} (${err.message})`);
      throw err;
    }
    if (!reply) return;

    let good = 0;
    const rows = [];
    for (const item of Array.isArray(reply.lines) ? reply.lines : []) {
      const i = Number(item?.ball) - 1;
      if (!Number.isInteger(i) || i < first || i >= balls.length) continue;
      if (!checkLine(item.text, balls, facts, i)) continue;
      this.lines.set(`${runNo}/${innings}/${balls[i].ballIndex}`, item.text);
      rows.push([balls[i].ballIndex, item.text]);
      good += 1;
    }
    const pick = validPick(reply.highlights, summaryFacts(balls, this.maxLegalBalls()).length);
    if (pick) this.summaries.set(`${runNo}/${innings}`, pick);
    await this.store(runNo, innings, rows, pick);
    this.log.info(`Commentary: ${good} of ${balls.length - first} AI lines kept for ${runNo}/${innings}`);
  }

  // Saved privately, so a new leader can use them after a handover.
  async store(runNo, innings, rows, pick) {
    const matchId = this.simulator.matchId;
    for (const [ballIndex, text] of rows) {
      await this.db.query(
        `INSERT INTO planned_commentary (match_id, run_no, innings, ball_index, text)
         VALUES ($1, $2, $3, $4, $5) ON CONFLICT DO NOTHING`,
        [matchId, runNo, innings, ballIndex, text]
      );
    }
    if (pick) {
      await this.db.query(
        `UPDATE commentary_requests SET summary = $4 WHERE match_id = $1 AND run_no = $2 AND innings = $3`,
        [matchId, runNo, innings, JSON.stringify({ pick })]
      );
    }
  }

  // On taking the lead: load the saved AI lines and summaries of recent innings.
  async loadStored() {
    const sim = this.simulator;
    const fromRun = (sim.balls.at(-1)?.runNo ?? 1) - 1;
    const lines = await this.db.query(
      'SELECT run_no, innings, ball_index, text FROM planned_commentary WHERE match_id = $1 AND run_no >= $2',
      [sim.matchId, fromRun]
    );
    for (const r of lines.rows) this.lines.set(`${r.run_no}/${r.innings}/${r.ball_index}`, r.text);
    const sums = await this.db.query(
      'SELECT run_no, innings, summary FROM commentary_requests WHERE match_id = $1 AND run_no >= $2 AND summary IS NOT NULL',
      [sim.matchId, fromRun]
    );
    for (const r of sums.rows) {
      if (Array.isArray(r.summary.pick)) this.summaries.set(`${r.run_no}/${r.innings}`, r.summary.pick);
    }
  }

  // For a bowled ball only. Decided the first time it is asked, so the live feed, replays and
  // the scoreboard always show the same line for a ball.
  lineFor(ball) {
    const key = `${ball.runNo}/${ball.innings}/${ball.ballIndex}`;
    let line = this.decided.get(key);
    if (!line) {
      const ai = this.lines.get(key);
      line = ai ? { text: ai, source: 'ai' } : { text: templateLine(ball), source: 'template' };
      this.decided.set(key, line);
    }
    return line;
  }

  // Only once the innings has ended. inningsBalls: its bowled balls.
  summaryFor(inningsBalls) {
    const last = inningsBalls.at(-1);
    const pick = this.summaries.get(`${last.runNo}/${last.innings}`) ?? null;
    return buildSummary(inningsBalls, this.maxLegalBalls(), pick);
  }

  // Remove memory of old loops (called when old loops are deleted).
  forgetBefore(runNo) {
    for (const map of [this.lines, this.summaries, this.decided]) {
      for (const key of map.keys()) if (Number(key.split('/')[0]) < runNo) map.delete(key);
    }
  }
}
