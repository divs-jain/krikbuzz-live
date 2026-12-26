// AI commentary and innings summaries, written in advance from the planned balls.
//
// When it calls the AI (only on the simulator leader, only while fans are connected, at most
// once per innings, also across restarts: a row in commentary_requests claims the innings):
//   - when an innings is planned (about 80 s before it starts),
//   - when an innings starts, or the first fan connects, if it has no call yet (then only
//     for its balls not bowled yet).
//   - After half the day's budget is used, only every third innings, to save some for later.
// One call returns a line for every ball plus a summary with 3 highlights.
//
// Every line is checked before use (checkLine): its numbers, player names and event words
// must fit that ball and earlier ones only. A line that fails, or is not ready when its ball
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
  return EVENT_WORDS.every(([words, fits]) => !words.test(line) || fits(balls[i]));
}

// Is this AI summary allowed? Numbers and names from this innings only.
export function checkSummary(summary, balls, facts) {
  if (!summary || typeof summary.text !== 'string' || !Array.isArray(summary.highlights)) return false;
  const parts = [summary.text, ...summary.highlights];
  if (summary.highlights.length !== 3 || parts.some((p) => typeof p !== 'string' || p.length === 0 || p.length > 240)) return false;
  const allowed = allowedNumbers(facts);
  const appeared = appearedBy(balls, balls.length - 1);
  return parts.every((p) =>
    numbersIn(p).every((n) => allowed.has(String(Number(n)))) && playersIn(p).every((name) => appeared.has(name)));
}

// A summary written by our code: score, top scorer, best bowler, and the 3 biggest moments.
export function templateSummary(balls, maxLegalBalls) {
  const state = replayInnings(balls, maxLegalBalls).at(-1);
  const last = balls.at(-1);
  const top = Object.values(state.batters).sort((a, b) => b.runs - a.runs || a.balls - b.balls)[0];
  const best = Object.values(state.bowlers).sort((a, b) => b.wickets - a.wickets || a.runs - b.runs)[0];
  const text =
    `${last.battingTeam} made ${state.runs}/${state.wickets} in ${formatOvers(state.legalBalls)} overs. ` +
    `Top scorer: ${top.name} ${top.runs} (${top.balls}). Best bowling: ${best.name} ${best.wickets}-${best.runs}.`;

  const weight = (b) => (b.isWicket ? 3 : b.runsBat === 6 ? 2 : b.runsBat === 4 ? 1 : 0);
  const moments = balls.filter((b) => weight(b) > 0).sort((a, b) => weight(b) - weight(a) || a.ballIndex - b.ballIndex).slice(0, 3)
    .sort((a, b) => a.ballIndex - b.ballIndex)
    .map((b) => {
      const at = `Over ${b.over - 1}.${b.ballInOver}`;
      if (b.isWicket) return `${at}: ${b.bowler} took the wicket of ${b.playerOut} (${b.wicketKind})`;
      return `${at}: ${b.striker} hit ${b.bowler} for ${b.runsBat === 6 ? 'six' : 'four'}`;
    });
  const extras = state.extras.wides + state.extras.noBalls + state.extras.byes;
  const fillers = [
    `Run rate ${runRate(state.runs, state.legalBalls).toFixed(2)}`,
    `Extras: ${extras}`,
    `${top.name} faced ${top.balls} balls`,
  ];
  while (moments.length < 3) moments.push(fillers[moments.length]);
  return { text, highlights: moments };
}

const SYSTEM = `You are a T20 cricket commentator. You get the facts of upcoming balls of one innings.
Write one short, lively line (under 120 characters) for each ball, and an innings summary with
exactly 3 highlights.
Rules: each line may use ONLY the facts of that ball and earlier balls. Never hint at what
happens on later balls. Use only numbers that appear in the facts, and only player names that
have appeared so far. Do not invent statistics.
Reply with JSON only: {"lines":[{"ball":<ball number>,"text":"..."}],
"summary":{"text":"...","highlights":["...","...","..."]}}`;

export class CommentaryService {
  constructor({ db, ai, simulator, budget, hasFans = () => false, timeoutMs = 20_000, log = console }) {
    Object.assign(this, { db, ai, simulator, budget, hasFans, timeoutMs, log });
    this.lines = new Map(); // "run/innings/ballIndex" -> checked AI line (private until bowled)
    this.summaries = new Map(); // "run/innings" -> checked AI summary (private until the innings ends)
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
    const summaryOk = checkSummary(reply.summary, balls, facts);
    if (summaryOk) this.summaries.set(`${runNo}/${innings}`, { text: reply.summary.text, highlights: reply.summary.highlights });
    await this.store(runNo, innings, rows, summaryOk ? reply.summary : null);
    this.log.info(`Commentary: ${good} of ${balls.length - first} AI lines kept for ${runNo}/${innings}`);
  }

  // Saved privately, so a new leader can use them after a handover.
  async store(runNo, innings, rows, summary) {
    const matchId = this.simulator.matchId;
    for (const [ballIndex, text] of rows) {
      await this.db.query(
        `INSERT INTO planned_commentary (match_id, run_no, innings, ball_index, text)
         VALUES ($1, $2, $3, $4, $5) ON CONFLICT DO NOTHING`,
        [matchId, runNo, innings, ballIndex, text]
      );
    }
    if (summary) {
      await this.db.query(
        `UPDATE commentary_requests SET summary = $4 WHERE match_id = $1 AND run_no = $2 AND innings = $3`,
        [matchId, runNo, innings, JSON.stringify({ text: summary.text, highlights: summary.highlights })]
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
    for (const r of sums.rows) this.summaries.set(`${r.run_no}/${r.innings}`, r.summary);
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
    const ai = this.summaries.get(`${last.runNo}/${last.innings}`);
    if (ai) return { ...ai, source: 'ai' };
    return { ...templateSummary(inningsBalls, this.maxLegalBalls()), source: 'template' };
  }

  // Remove memory of old loops (called when old loops are deleted).
  forgetBefore(runNo) {
    for (const map of [this.lines, this.summaries, this.decided]) {
      for (const key of map.keys()) if (Number(key.split('/')[0]) < runNo) map.delete(key);
    }
  }
}
