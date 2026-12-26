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
import { ALL_PLAYERS, ballFacts, eventOf, allowedNumbers, numbersIn, playersIn, replayInnings, formatOvers, runRate } from './facts.js';
import { toPublicBall } from '../matches/ballJson.js';

const TEMPLATES = JSON.parse(readFileSync(new URL('./templates.json', import.meta.url), 'utf8'));

// ── Templates ───────────────────────────────────────────────────────────────
// A template may use a fact only when that fact is true and worth saying for this ball.
// Each placeholder's value comes from the ball (b) or its fact sheet (f); null = can't use it.
const PLACEHOLDERS = {
  bowler: (b) => b.bowler,
  batter: (b) => b.striker,
  kind: (b) => b.wicketKind,
  score: (b, f) => f?.score ?? `${b.score.runs}/${b.score.wickets}`,
  batterRuns: (b, f) => f?.batterRuns ?? null,
  batterBalls: (b, f) => f?.batterBalls ?? null,
  streak: (b, f) => (f?.dotStreak >= 2 ? f.dotStreak : null),
  dotsBefore: (b, f) => (f?.dotsBefore >= 3 ? f.dotsBefore : null),
  partnership: (b, f) => (f?.partnershipRuns >= 10 ? f.partnershipRuns : null),
  needed: (b, f) => (f?.needed > 0 && f.ballsLeft > 0 ? f.needed : null),
  ballsLeft: (b, f) => (f?.needed > 0 && f.ballsLeft > 0 ? f.ballsLeft : null),
  rate: (b, f) => f?.requiredRate ?? null,
  overBoundaries: (b, f) => (f?.overBoundaries >= 2 ? f.overBoundaries : null),
  milestone: (b, f) => f?.milestone ?? null,
  bowlerWickets: (b, f) => (f?.bowlerWickets >= 2 ? f.bowlerWickets : null),
};
const BASIC = new Set(['bowler', 'batter', 'kind', 'score']); // usable without a fact sheet

// Fills a template, or returns null if one of its facts is missing for this ball.
export function fillTemplate(template, ball, f) {
  let missing = false;
  const text = template.replace(/\{(\w+)\}/g, (_, key) => {
    if (!f && !BASIC.has(key)) missing = true;
    const value = PLACEHOLDERS[key]?.(ball, f);
    if (value === null || value === undefined) missing = true;
    return String(value);
  });
  if (missing) return null;
  return text.replace(/\b1 balls\b/g, '1 ball'); // "from 1 balls" reads wrong
}

const usesFacts = (template) => [...template.matchAll(/\{(\w+)\}/g)].some(([, key]) => !BASIC.has(key));

// The "wording" of a line, ignoring names and numbers: two lines with the same wording look
// like a repeat to a fan. "SIX! Rao hits Das for six, 8/0" -> "six # hits # for six #"
const NAME_PARTS = [...new Set([...ALL_PLAYERS, ...ALL_PLAYERS.flatMap((n) => n.split(' ')),
  'Mumbai Meteors', 'Chennai Comets', 'Mumbai', 'Chennai', 'Meteors', 'Comets'])]
  .sort((a, b) => b.length - a.length);
const NAME_RE = new RegExp(`\\b(${NAME_PARTS.join('|')})\\b`, 'gi');
export function wordingKey(line) {
  return line.replace(NAME_RE, '#').replace(/\d+(\.\d+)?/g, '#').toLowerCase()
    .replace(/[^a-z#\s]/g, ' ').replace(/\s+/g, ' ').trim();
}

// Picks a template for a ball. history: the innings' balls up to and including this one (or
// null if not known, then only templates that need no facts). recent: wording keys of the
// last 10 lines shown, which the line must not repeat. Templates with facts come first.
// facts: ballFacts(history) if the caller already has them (saves replaying the innings).
export function pickTemplate(ball, { history = null, facts: given = null, recent = new Set(), maxLegalBalls = 30 } = {}) {
  const facts = history ? (given ?? ballFacts(history, maxLegalBalls)) : null;
  const f = facts?.at(-1) ?? null;
  const list = TEMPLATES[eventOf(ball)];
  // Worked out once for this ball, not once per template.
  const known = f ? { allowed: allowedNumbers(facts), appeared: appearedBy(history, history.length - 1) } : null;
  const usable = [];
  for (let k = 0; k < list.length; k++) {
    const template = list[((ball.seq ?? ball.ballIndex) + k) % list.length];
    const text = fillTemplate(template, ball, f);
    if (!text) continue;
    const ok = f ? checkLine(text, history, facts, history.length - 1, known) : basicLineOk(text, ball);
    if (ok) usable.push({ text, rich: usesFacts(template) });
  }
  const fresh = usable.filter((c) => !recent.has(wordingKey(c.text)));
  const choices = fresh.length ? fresh : usable;
  return (choices.find((c) => c.rich) ?? choices[0]).text;
}

// A template line for one ball when no fact sheet is available (a server without the lease).
export function templateLine(ball) {
  return pickTemplate(ball);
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
// known: { allowed, appeared } already worked out for this ball (optional, saves time).
export function checkLine(line, balls, facts, i, known = null) {
  if (typeof line !== 'string' || line.length === 0 || line.length > 160) return false;
  const allowed = known?.allowed ?? allowedNumbers(facts.slice(0, i + 1));
  if (numbersIn(line).some((n) => !allowed.has(String(Number(n))))) return false;
  const appeared = known?.appeared ?? appearedBy(balls, i);
  if (playersIn(line).some((name) => !appeared.has(name))) return false;
  if (mentionsMissingDetail(line)) return false;
  if (!EVENT_WORDS.every(([words, fits]) => !words.test(line) || fits(balls[i]))) return false;
  return LIVELY_WORDS.every(([words, fits]) => !words.test(line) || fits(balls[i], facts[i]));
}

// Words about what happens after this ball. False when the innings ended on it (all overs
// bowled, all out, or the target reached, even by a wide or a no-ball).
const NEXT_WORDS = /\b(next|again|to come|coming up|follows|one more ball)\b/i;
// The same check from the ball alone, for a line without a fact sheet.
function endsInnings(ball, maxLegalBalls = 30) {
  const s = ball.score;
  if (!s) return false;
  return (ball.target !== null && s.runs >= ball.target) || s.wickets >= 10 || s.legalBalls >= maxLegalBalls;
}

// Lively words, allowed only when this ball's facts support them (b: the ball, f: its facts).
const LIVELY_WORDS = [
  [NEXT_WORDS, (b, f) => !f.inningsOver],
  [/\b(pressure|squeez\w*|tight|stranglehold)\b/i, (b, f) => f.dotStreak >= 3 || f.dotsBefore >= 3 || Number(f.requiredRate) >= 12],
  [/\b(big hit|huge|massive|monster|launch\w*)\b/i, (b) => b.runsBat === 6],
  [/\b(fifty|half-century|milestone|landmark|brings up)\b/i, (b, f) => f.milestone !== null],
  [/\b(in a row|on the trot|consecutive|another dot|dot after dot)\b/i, (b, f) => f.dotStreak >= 2],
  [/\b(another boundary|back-to-back|boundaries)\b/i, (b, f) => f.overBoundaries >= 2 && (b.runsBat === 4 || b.runsBat === 6)],
  [/\b(partnership|stand)\b/i, (b, f) => f.partnershipRuns >= 10],
  [/\b(chase|chasing|target|needs?|needed|required|asking rate)\b/i, (b) => b.target !== null],
];

// For a line with no fact sheet: no banned or lively words, and the event words fit.
function basicLineOk(line, ball) {
  if (mentionsMissingDetail(line)) return false;
  if (NEXT_WORDS.test(line) && endsInnings(ball)) return false;
  if (!EVENT_WORDS.every(([words, fits]) => !words.test(line) || fits(ball))) return false;
  return LIVELY_WORDS.every(([words]) => !words.test(line));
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

// Up to 10 facts, each { text, weight, order }. weight: how our code ranks it when it picks.
// order: where it happened in the innings (ball index), so highlights show in match order;
// facts about the whole innings (top scorer, totals) come last.
export function summaryFacts(balls, maxLegalBalls) {
  const state = replayInnings(balls, maxLegalBalls).at(-1);
  const facts = [];
  const batters = Object.values(state.batters).filter((b) => b.balls > 0)
    .sort((a, b) => b.runs - a.runs || a.balls - b.balls);
  const bowlers = Object.values(state.bowlers).sort((a, b) => b.wickets - a.wickets || a.runs - b.runs);

  for (const b of balls.filter((x) => x.isWicket).slice(0, 4)) {
    facts.push({ text: `${at(b)}: ${b.bowler} dismissed ${b.playerOut} (${b.wicketKind})`, weight: 5, order: b.ballIndex });
  }
  for (const b of balls.filter((x) => x.runsBat === 6).slice(0, 3)) {
    facts.push({ text: `${at(b)}: ${b.striker} hit ${b.bowler} for six`, weight: 4, order: b.ballIndex });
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
    const o = overs.get(b.over) ?? { over: b.over, bowler: b.bowler, runs: 0, legal: 0, last: 0 };
    o.last = b.ballIndex;
    o.runs += b.runsBat + b.extraRuns;
    if (b.extraType !== 'wide' && b.extraType !== 'no_ball') o.legal += 1;
    overs.set(b.over, o);
  }
  const list = [...overs.values()];
  const dear = [...list].sort((a, b) => b.runs - a.runs || a.over - b.over)[0];
  if (dear) facts.push({ text: `Over ${dear.over}, bowled by ${dear.bowler}, cost ${count(dear.runs, 'run', 'runs')}`, weight: 3, order: dear.last });
  const maiden = list.find((o) => o.runs === 0 && o.legal === 6);
  if (maiden) facts.push({ text: `${maiden.bowler} bowled a maiden in over ${maiden.over}`, weight: 3, order: maiden.last });

  const fours = batters.reduce((n, b) => n + b.fours, 0);
  const sixes = batters.reduce((n, b) => n + b.sixes, 0);
  facts.push({ text: `${count(fours, 'four', 'fours')} and ${count(sixes, 'six', 'sixes')} in the innings`, weight: 1 });
  const e = state.extras;
  facts.push({ text: `Extras: ${e.wides + e.noBalls + e.byes} (${count(e.wides, 'wide', 'wides')}, ${count(e.noBalls, 'no-ball', 'no-balls')}, ${count(e.byes, 'bye', 'byes')})`, weight: 0 });
  return facts.slice(0, 10).map((f) => ({ order: Infinity, ...f }));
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
  const inMatchOrder = [...pick].sort((a, b) => facts[a].order - facts[b].order || a - b);
  return {
    text: summaryText(balls, maxLegalBalls),
    highlights: inMatchOrder.map((i) => facts[i].text),
    source: pick === aiPick ? 'ai' : 'template',
  };
}

// How each AI line starts, in rotation by ball, so lines don't all have the same shape.
const STYLES = ['event', 'batter', 'bowler', 'situation'];

// Extra rules for AI lines (on top of checkLine): no "Bowler to Batter" opening, and no team
// score or over number, which the page already shows.
const BOWLER_TO_BATTER = new RegExp(`^\\W*(${NAME_PARTS.join('|')})(\\s+(${NAME_PARTS.join('|')}))?\\s+to\\b`, 'i');
const SCORE_OR_OVER = [
  /\b\d+\s*\/\s*\d+\b/, // a score like 28/1
  /\b\d+\s+for\s+\d+\b/i, // 28 for 1
  /\b\d+\.\d\b/, // an over like 3.4 (a rate like 8.31 has two decimals)
  /\bovers?\s+\d+\b|\b\d+(st|nd|rd|th)?\s+overs?\b/i, // over 4, 4th over, 3 overs
];
// AI lines contain no numbers at all, as digits or words: a number the AI writes can be
// attached to the wrong player or total, and our check can't tell. Only "single", "four"
// and "six" are allowed, and only as this ball's own event. (Templates keep their numbers:
// our code fills them in.)
const NUMBER_WORDS = new RegExp('\\b(' + [
  'zero', 'nil', 'nought', 'one', 'two', 'three', 'four', 'five', 'six', 'seven', 'eight', 'nine', 'ten',
  'eleven', 'twelve', 'thirteen', 'fourteen', 'fifteen', 'sixteen', 'seventeen', 'eighteen', 'nineteen',
  'twenty', 'thirty', 'forty', 'fifty', 'sixty', 'seventy', 'eighty', 'ninety', 'hundred', 'thousand',
  'century', 'half-century', 'dozen', 'couple', 'pair', 'once', 'twice', 'thrice', 'double', 'triple',
  'treble', 'single', 'singles', 'fours', 'sixes', 'first', 'second', 'third', 'fourth', 'fifth',
  'sixth', 'seventh', 'eighth', 'ninth', 'tenth', 'hat-trick',
].join('|') + ')\\b', 'gi');
const EVENT_NUMBER_WORDS = {
  single: (b) => eventOf(b) === 'single',
  four: (b) => b.runsBat === 4,
  six: (b) => b.runsBat === 6,
};
// We don't know the players' pronouns, so AI lines use names instead.
const PRONOUNS = /\b(he|his|him|himself|she|her|hers|herself)\b/i;

export function hasNumber(line, ball) {
  if (/\d/.test(line)) return true;
  return [...line.matchAll(NUMBER_WORDS)].some(([word]) => !EVENT_NUMBER_WORDS[word.toLowerCase()]?.(ball));
}

export function checkAiLine(line, balls, facts, i) {
  if (!checkLine(line, balls, facts, i)) return false;
  if (BOWLER_TO_BATTER.test(line)) return false;
  if (SCORE_OR_OVER.some((re) => re.test(line))) return false;
  if (hasNumber(line, balls[i])) return false;
  return !PRONOUNS.test(line);
}

// The first three words of a line's wording (names and numbers ignored).
export const firstWords = (key) => key.split(' ').slice(0, 3).join(' ');

const SYSTEM = `You are a T20 cricket commentator. You get the facts of upcoming balls of one innings.
Write one short, lively line (under 120 characters) for each ball.
Rules for every line:
- Use ONLY the facts of that ball and earlier balls. Never hint at what happens on later balls.
- Use only player names that have appeared so far.
- Write NO numbers at all, neither digits nor words (no "two", "fifty", "second", "couple"...).
  The only exceptions: "single", "four" or "six" for what happened on that ball. Use the
  number facts to choose your words (a big chase, a long run of dots), never to quote them.
- Never use he, his, him, she or her: use the player's name.
- Do not mention anything that is not in the facts: no shot type (drive, cut, pull, flick...),
  no direction or field position (covers, point, third man, deep, the rope...), no fielders or
  keeper, no crowd, no pitch or ground, no kind of delivery (short, full, yorker, spin...), no
  umpire.
- Never open with "Bowler to Batter". Never give the team score (like 28/1) or the over number
  (like 3.4 or "over 4"): the page already shows them.
- Each ball has a "style" that says how its line starts:
  "event" = start with what happened (SIX!, Out!, Dot, Wide...),
  "batter" = start with the batter's name, "bowler" = start with the bowler's name,
  "situation" = start with the match situation (the chase, the streak, the partnership...).
- Each ball also has facts you can use: dotStreak (dots in a row), dotsBefore, overBoundaries
  (fours and sixes in this over), batterRuns/batterBalls, milestone (25 or 50 just reached),
  partnershipRuns/partnershipBalls, bowlerWickets, and in a chase needed, ballsLeft and
  requiredRate.
- Lively words only when the facts support them: "pressure" or "tight" needs dotStreak or
  dotsBefore of 3 or more, or requiredRate of 12 or more; "big hit", "huge" or "massive" needs
  a six; "fifty" or "milestone" needs a milestone; "in a row" needs dotStreak of 2 or more;
  "another boundary" needs overBoundaries of 2 or more; "partnership" needs partnershipRuns
  of 10 or more; "target", "needed" or "chase" only in a chase; when inningsOver is true, no
  "next", "again" or "to come" (nothing follows that ball). Don't say who faces the next ball.
- Vary your sentences: never start two lines the same way or reuse the same wording.
- Examples of the tone (copy the tone, not the words):
  "Dot after dot, and Joshi is keeping this quiet."
  "SIX! Reddy goes big."
  "Gupta gives away a wide, a free run for the chase."
  "Out! Joshi strikes, and Pillai is gone."
  "Just a single, but it eases the chase."
Then pick the 3 best highlights of the innings from "summaryFacts" by their number "n".
Reply with JSON only: {"lines":[{"ball":<ball number>,"text":"..."}],"highlights":[n,n,n]}`;

export class CommentaryService {
  constructor({ db, ai, simulator, budget, hasFans = () => false, timeoutMs = 20_000, oversPerInnings = 5, log = console }) {
    Object.assign(this, { db, ai, simulator, budget, hasFans, timeoutMs, oversPerInnings, log });
    this.lines = new Map(); // "run/innings/ballIndex" -> checked AI line (private until bowled)
    this.summaries = new Map(); // "run/innings" -> the AI's 3 fact numbers, 0-based (private until the innings ends)
    this.decided = new Map(); // "run/innings/ballIndex" -> the line shown for a bowled ball (decided once)
    this.inningsFacts = new Map(); // "run/innings" -> ballFacts of its bowled balls (worked out once, reused)
    this.recent = []; // wording keys of the last 10 lines shown, oldest first
    this.pending = Promise.resolve(); // background work, for tests to wait on

    simulator.on('planned', (position) => this.maybeGenerate(position));
    simulator.on('ball', (ball) => {
      if (ball.ballIndex !== 0) return;
      this.maybeGenerate({ runNo: ball.runNo, innings: ball.innings });
      if (ball.innings === 1) this.forgetBefore(ball.runNo - simulator.keepRuns + 1);
    });
    simulator.on('lead', () => this.loadStored());
  }

  // The simulator forgets the match when it loses the lead (after a handover), so remember the
  // number of overs while we can, and keep using it.
  maxLegalBalls() {
    const overs = this.simulator.match?.overs_per_innings;
    if (overs) this.oversPerInnings = overs;
    return this.oversPerInnings * 6;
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
      balls: facts.slice(first).map((f) => ({ ...f, style: STYLES[(f.ball - 1) % STYLES.length] })),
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
      if (!checkAiLine(item.text, balls, facts, i)) continue;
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
    if (line) return line;
    // A line may not repeat the wording of any of the last 10 lines shown.
    const recent = new Set(this.recent);
    const ai = this.lines.get(key);
    // An AI line also may not start like any of the last 5 lines.
    const starts = new Set(this.recent.slice(-5).map(firstWords));
    if (ai && !recent.has(wordingKey(ai)) && !starts.has(firstWords(wordingKey(ai)))) {
      line = { text: ai, source: 'ai' };
    } else {
      const history = this.historyFor(ball);
      const facts = history ? this.factsFor(history) : null;
      line = { text: pickTemplate(ball, { history, facts, recent, maxLegalBalls: this.maxLegalBalls() }), source: 'template' };
    }
    this.decided.set(key, line);
    this.recent.push(wordingKey(line.text));
    if (this.recent.length > 10) this.recent.shift();
    return line;
  }

  // The innings' balls up to and including this one, if this server has them all in memory
  // (the leader). Templates use it for facts such as the dot streak or the partnership.
  historyFor(ball) {
    if (!this.simulator.canServe()) return null;
    const history = this.simulator.balls.filter(
      (b) => b.runNo === ball.runNo && b.innings === ball.innings && b.ballIndex <= ball.ballIndex
    );
    const complete = history.length === ball.ballIndex + 1 && history.every((b, i) => b.ballIndex === i);
    return complete ? history : null;
  }

  // The facts of history (an innings' balls up to one ball). Working out facts replays the
  // innings from its first ball, so do it once per innings and reuse it: a replay of 580 balls
  // then costs one replay per innings, not one per ball. Each ball's facts use only that ball
  // and earlier ones, so the first n facts of the innings are the facts of its first n balls.
  factsFor(history) {
    const last = history.at(-1);
    const key = `${last.runNo}/${last.innings}`;
    let facts = this.inningsFacts.get(key);
    if (!facts || facts.length < history.length) {
      const stored = (this.simulator.balls ?? []).filter((b) => b.runNo === last.runNo && b.innings === last.innings);
      // Normally the stored innings (it has every ball so far). Without it (after a handover the
      // memory is empty), the balls we were given.
      facts = ballFacts(stored.length >= history.length ? stored : history, this.maxLegalBalls());
      this.inningsFacts.set(key, facts);
    }
    return facts.slice(0, history.length);
  }

  // Only once the innings has ended. inningsBalls: its bowled balls.
  summaryFor(inningsBalls) {
    const last = inningsBalls.at(-1);
    const pick = this.summaries.get(`${last.runNo}/${last.innings}`) ?? null;
    return buildSummary(inningsBalls, this.maxLegalBalls(), pick);
  }

  // Remove memory of old loops (called when old loops are deleted).
  forgetBefore(runNo) {
    for (const map of [this.lines, this.summaries, this.decided, this.inningsFacts]) {
      for (const key of map.keys()) if (Number(key.split('/')[0]) < runNo) map.delete(key);
    }
  }
}
