// The ball generator: checks the cricket rules hold on many random innings.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { generateInnings } from '../src/cricket/generate.js';
import { makeRandom } from '../src/cricket/random.js';
import { getTeam } from '../../shared/cricket/teams.js';
import { newInningsState, applyBall, isInningsOver, isLegal } from '../../shared/cricket/scoring.js';

const meteors = getTeam('Mumbai Meteors');
const comets = getTeam('Chennai Comets');

function innings(seed, target = null) {
  return generateInnings({
    battingTeam: meteors, bowlingTeam: comets, target, maxLegalBalls: 30, random: makeRandom(seed),
  });
}

test('the same seed gives the same innings', () => {
  assert.deepEqual(innings(42), innings(42));
  assert.notDeepEqual(innings(42), innings(43));
});

test('1,000 random innings all follow the rules', () => {
  for (let seed = 1; seed <= 1000; seed++) {
    const target = seed % 2 === 0 ? 20 + (seed % 60) : null; // half are chases
    const { balls, finalState } = innings(seed, target);
    const where = `seed ${seed}`;

    // The innings ends exactly when a rule says so, not earlier and not later.
    assert.ok(isInningsOver(finalState), where);
    assert.ok(finalState.legalBalls <= 30, where);
    assert.ok(finalState.wickets <= 10, where);
    if (target !== null && finalState.runs >= target) {
      // The chase stopped on the ball that reached the target.
      assert.ok(balls.at(-2).scoreRuns < target, where);
    }

    // Replaying the balls through applyBall gives every saved score.
    let state = newInningsState({ battingOrder: meteors.battingOrder, target, maxLegalBalls: 30 });
    balls.forEach((ball, i) => {
      assert.equal(isInningsOver(state), false, `${where}: ball after the innings ended`);
      assert.equal(ball.ballIndex, i, where);
      assert.equal(ball.striker, state.striker, where);
      assert.equal(ball.freeHit, state.freeHit, where);
      if (ball.freeHit) assert.equal(ball.isWicket, false, `${where}: wicket on a free hit`);
      state = applyBall(state, ball);
      assert.equal(ball.scoreRuns, state.runs, where);
      assert.equal(ball.scoreWickets, state.wickets, where);
      assert.equal(ball.scoreLegalBalls, state.legalBalls, where);
    });

    // Each over has one bowler, never the same bowler in two overs in a row, and 6 legal balls
    // (only the last over may have fewer).
    const overs = new Map();
    for (const ball of balls) {
      if (!overs.has(ball.over)) overs.set(ball.over, []);
      overs.get(ball.over).push(ball);
    }
    const overList = [...overs.values()];
    overList.forEach((overBalls, i) => {
      assert.equal(new Set(overBalls.map((b) => b.bowler)).size, 1, where);
      if (i > 0) assert.notEqual(overBalls[0].bowler, overList[i - 1][0].bowler, where);
      const legal = overBalls.filter(isLegal).length;
      if (i < overList.length - 1) assert.equal(legal, 6, where);
      else assert.ok(legal <= 6, where);
    });
  }
});

test('free hits happen and carry over wides (seen in generated innings)', () => {
  let carried = 0;
  for (let seed = 1; seed <= 3000; seed++) {
    const { balls } = innings(seed);
    balls.forEach((ball, i) => {
      if (ball.freeHit && ball.extraType === 'wide') {
        assert.equal(balls[i + 1]?.freeHit ?? true, true, `seed ${seed}`);
        carried += 1;
      }
    });
  }
  assert.ok(carried > 0, 'expected at least one wide on a free hit in 3,000 innings');
});
