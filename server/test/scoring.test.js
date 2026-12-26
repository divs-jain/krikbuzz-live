// Pure scoring rules. No database.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  isLegal, formatOvers, runRate, newInningsState, applyBall, isInningsOver,
  batterStats, bowlerStats, resultText,
} from '../../shared/cricket/scoring.js';

const ORDER = ['Opener', 'Asha', 'Ben', 'Chandra', 'P5', 'P6', 'P7', 'P8', 'P9', 'P10', 'P11'];

// Short ways to write deliveries.
const runs = (n, bowler = 'Bowler') => ({ bowler, runsBat: n, extraType: null, extraRuns: 0, isWicket: false, wicketKind: null });
const wide = (bowler = 'Bowler') => ({ ...runs(0, bowler), extraType: 'wide', extraRuns: 1 });
const noBall = (bat, bowler = 'Bowler') => ({ ...runs(bat, bowler), extraType: 'no_ball', extraRuns: 1 });
const byes = (n, bowler = 'Bowler') => ({ ...runs(0, bowler), extraType: 'bye', extraRuns: n });
const out = (kind = 'bowled', bowler = 'Bowler') => ({ ...runs(0, bowler), isWicket: true, wicketKind: kind });

function fresh(target = null, maxLegalBalls = 30) {
  return newInningsState({ battingOrder: ORDER, target, maxLegalBalls });
}
function play(state, balls) {
  return balls.reduce(applyBall, state);
}

test('overs and run rate', () => {
  assert.equal(formatOvers(0), '0.0');
  assert.equal(formatOvers(17), '2.5');
  assert.equal(formatOvers(18), '3.0');
  assert.equal(runRate(20, 17), 7.06); // the example in CLAUDE.md
  assert.equal(runRate(0, 0), 0); // no legal balls yet: no division by zero
  assert.equal(runRate(28, 18), 9.33);
});

test('wides and no-balls are not legal balls; byes are', () => {
  assert.equal(isLegal(wide()), false);
  assert.equal(isLegal(noBall(0)), false);
  assert.equal(isLegal(byes(1)), true);
  assert.equal(isLegal(runs(4)), true);
  assert.equal(isLegal(out()), true);
});

// The example over from the plan. Start: 14/1 after 2.0 overs, Asha on strike, Ben at the other end.
test('example over, ball by ball', () => {
  let s = {
    ...fresh(),
    runs: 14, wickets: 1, legalBalls: 12,
    striker: 'Asha', nonStriker: 'Ben', nextBatter: 3,
    batters: {
      Opener: { name: 'Opener', runs: 5, balls: 6, fours: 1, sixes: 0, out: true, howOut: 'caught' },
      Asha: { name: 'Asha', runs: 6, balls: 4, fours: 0, sixes: 0, out: false, howOut: null },
      Ben: { name: 'Ben', runs: 0, balls: 0, fours: 0, sixes: 0, out: false, howOut: null }, // no balls faced yet
    },
  };
  const ben = () => s.batters.Ben;
  const step = (ball, expected) => {
    s = applyBall(s, ball);
    assert.deepEqual(
      { score: `${s.runs}/${s.wickets}`, overs: formatOvers(s.legalBalls), striker: s.striker, freeHit: s.freeHit },
      expected
    );
  };

  step(runs(1), { score: '15/1', overs: '2.1', striker: 'Ben', freeHit: false });   // odd run: swap
  step(wide(), { score: '16/1', overs: '2.1', striker: 'Ben', freeHit: false });    // not legal
  step(noBall(4), { score: '21/1', overs: '2.1', striker: 'Ben', freeHit: true });  // next is a free hit
  step(runs(0), { score: '21/1', overs: '2.2', striker: 'Ben', freeHit: false });   // the free hit
  step(byes(1), { score: '22/1', overs: '2.3', striker: 'Asha', freeHit: false });  // byes: swap
  step(out('bowled'), { score: '22/2', overs: '2.4', striker: 'Chandra', freeHit: false }); // new batter
  step(runs(2), { score: '24/2', overs: '2.5', striker: 'Chandra', freeHit: false });
  assert.equal(runRate(s.runs, s.legalBalls), 8.47);
  step(runs(4), { score: '28/2', overs: '3.0', striker: 'Ben', freeHit: false });   // over ends: swap
  assert.equal(runRate(s.runs, s.legalBalls), 9.33);

  // Ben faced 3 balls in this over: the no-ball, the free hit and the bye.
  // The wide he faced doesn't count. His runs: only the 4 off the no-ball (byes are not his runs).
  assert.deepEqual(ben(), { name: 'Ben', runs: 4, balls: 3, fours: 1, sixes: 0, out: false, howOut: null });
  assert.equal(s.batters.Asha.out, true);
  assert.equal(s.batters.Asha.howOut, 'bowled');
  // Bowler: 13 runs (the bye doesn't count), 1 wicket, 6 legal balls.
  assert.deepEqual(bowlerStats(s), [{ name: 'Bowler', overs: '1.0', runs: 13, wickets: 1 }]);
  assert.deepEqual(s.extras, { wides: 1, noBalls: 1, byes: 1 });
});

test('byes go to extras, not to the batter or the bowler', () => {
  const s = play(fresh(), [byes(2)]);
  assert.equal(s.runs, 2);
  assert.equal(s.batters.Opener.runs, 0);
  assert.equal(s.batters.Opener.balls, 1);
  assert.equal(s.bowlers.Bowler.runs, 0);
  assert.equal(s.striker, 'Opener'); // 2 byes: no swap
});

test('free hit carries over a wide, and a no-ball on a free hit gives another free hit', () => {
  let s = play(fresh(), [noBall(0)]);
  assert.equal(s.freeHit, true);
  s = applyBall(s, wide()); // a wide on the free hit: still a free hit
  assert.equal(s.freeHit, true);
  s = applyBall(s, noBall(1)); // a no-ball on the free hit: another free hit
  assert.equal(s.freeHit, true);
  s = applyBall(s, runs(0)); // a legal free hit: done
  assert.equal(s.freeHit, false);
  s = applyBall(s, wide()); // a wide that is NOT on a free hit: no free hit
  assert.equal(s.freeHit, false);
});

test('a wicket on the last ball of an over: the new batter goes to the other end', () => {
  const s = play(fresh(), [runs(0), runs(0), runs(0), runs(0), runs(0), out()]);
  assert.equal(s.striker, 'Asha'); // Asha was non-striker; the over-end swap puts her on strike
  assert.equal(s.nonStriker, 'Ben'); // Ben came in for Opener, then swapped ends
});

test('innings ends after 5 overs (30 legal balls)', () => {
  let s = fresh();
  for (let i = 0; i < 29; i++) s = applyBall(s, runs(1));
  s = applyBall(s, wide());
  assert.equal(isInningsOver(s), false); // a wide doesn't finish the innings
  s = applyBall(s, runs(1));
  assert.equal(formatOvers(s.legalBalls), '5.0');
  assert.equal(isInningsOver(s), true);
});

test('innings ends when all out (10 wickets) before 5 overs', () => {
  let s = fresh();
  for (let i = 0; i < 9; i++) s = applyBall(s, out('caught'));
  assert.equal(isInningsOver(s), false);
  s = applyBall(s, out('lbw'));
  assert.equal(s.wickets, 10);
  assert.equal(isInningsOver(s), true);
  assert.equal(formatOvers(s.legalBalls), '1.4');
  assert.equal(s.striker, null); // nobody left
  assert.equal(batterStats(s).length, 11);
});

test('a chase ends in the middle of an over when the target is reached', () => {
  let s = fresh(10); // need 10 to win
  s = play(s, [runs(4), runs(4)]);
  assert.equal(isInningsOver(s), false);
  s = applyBall(s, runs(1)); // 9: still one short
  assert.equal(isInningsOver(s), false);
  s = applyBall(s, wide()); // 10 off a wide: target reached, innings over
  assert.equal(s.runs, 10);
  assert.equal(formatOvers(s.legalBalls), '0.3');
  assert.equal(isInningsOver(s), true);
});

test('result text: win by runs, win by wickets, tie', () => {
  const base = { firstTeam: 'A', secondTeam: 'B' };
  assert.equal(resultText({ ...base, firstRuns: 50, secondRuns: 41, secondWickets: 10 }), 'A won by 9 runs');
  assert.equal(resultText({ ...base, firstRuns: 50, secondRuns: 49, secondWickets: 3 }), 'A won by 1 run');
  assert.equal(resultText({ ...base, firstRuns: 50, secondRuns: 51, secondWickets: 3 }), 'B won by 7 wickets');
  assert.equal(resultText({ ...base, firstRuns: 50, secondRuns: 52, secondWickets: 9 }), 'B won by 1 wicket');
  assert.equal(resultText({ ...base, firstRuns: 50, secondRuns: 50, secondWickets: 4 }), 'Match tied');
});

test('applyBall never changes the state it was given', () => {
  const before = fresh();
  const copy = structuredClone(before);
  applyBall(before, runs(4));
  assert.deepEqual(before, copy);
});
