// The pure prediction rules (shared/predictions.js). No database.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  bucketFor, pointsFor, overRuns, endsOver, endsInnings, allowedTarget, nextPredictableOver, overStatus,
} from '../../shared/predictions.js';

// A public ball with only the fields the rules read.
function ball({ runNo = 1, innings = 1, over = 1, ballInOver = 1, runsBat = 0, extraType = null,
  extraRuns = 0, runs = 0, wickets = 0, legalBalls = 1, target = null } = {}) {
  return { runNo, innings, over, ballInOver, runsBat, extraType, extraRuns, target,
    score: { runs, wickets, legalBalls } };
}

test('bucketFor: the edges', () => {
  assert.deepEqual([0, 5, 6, 10, 11, 30].map(bucketFor), ['0-5', '0-5', '6-10', '6-10', '11+', '11+']);
});

test('pointsFor: all 9 combinations', () => {
  const runsFor = { '0-5': 3, '6-10': 8, '11+': 14 };
  const expected = {
    '0-5': { '0-5': 10, '6-10': 3, '11+': 0 },
    '6-10': { '0-5': 3, '6-10': 10, '11+': 3 },
    '11+': { '0-5': 0, '6-10': 3, '11+': 10 },
  };
  for (const predicted of Object.keys(expected)) {
    for (const actual of Object.keys(runsFor)) {
      assert.equal(pointsFor(predicted, runsFor[actual]), expected[predicted][actual], `${predicted} vs ${actual}`);
    }
  }
});

test('overRuns counts extras: wides, no-balls and byes', () => {
  const balls = [
    ball({ runsBat: 4 }),
    ball({ extraType: 'wide', extraRuns: 1 }),
    ball({ extraType: 'no_ball', extraRuns: 1, runsBat: 2 }),
    ball({ extraType: 'bye', extraRuns: 2 }),
  ];
  assert.equal(overRuns(balls), 10);
});

test('endsOver: the 6th legal ball, not a wide after 5; and any ball that ends the innings', () => {
  assert.equal(endsOver(ball({ ballInOver: 6 }), 30), true);
  assert.equal(endsOver(ball({ ballInOver: 5, extraType: 'wide', extraRuns: 1 }), 30), false);
  assert.equal(endsOver(ball({ ballInOver: 3, wickets: 10 }), 30), true); // all out mid-over
  assert.equal(endsOver(ball({ ballInOver: 2, runs: 50, target: 50 }), 30), true); // target reached
  assert.equal(endsInnings(ball({ legalBalls: 30, ballInOver: 6 }), 30), true);
});

test('allowedTarget: later overs of the loop, never a started one', () => {
  const last = ball({ innings: 1, over: 2, ballInOver: 3, runNo: 4 });
  assert.deepEqual(allowedTarget(last, 1, 3, 5), { runNo: 4 });
  assert.deepEqual(allowedTarget(last, 2, 1, 5), { runNo: 4 }); // innings 2 of this loop
  assert.deepEqual(allowedTarget(last, 1, 2, 5), { error: 'This over has already started' });
  assert.deepEqual(allowedTarget(last, 1, 1, 5), { error: 'This over has already started' });
  assert.deepEqual(allowedTarget(null, 1, 1, 5), { runNo: 1 }); // nothing bowled yet
});

test('allowedTarget: next loop innings 1 over 1 only in the last over of innings 2', () => {
  const inOver4 = ball({ runNo: 4, innings: 2, over: 4, ballInOver: 2, target: 60 });
  assert.equal(allowedTarget(inOver4, 1, 1, 5).error, 'This over has already started');
  const inOver5 = ball({ runNo: 4, innings: 2, over: 5, ballInOver: 2, target: 60 });
  assert.deepEqual(allowedTarget(inOver5, 1, 1, 5), { runNo: 5 });
  assert.equal(allowedTarget(inOver5, 1, 2, 5).error, 'This over has already started');
  const chaseDone = ball({ runNo: 4, innings: 2, over: 3, ballInOver: 2, runs: 60, target: 60 });
  assert.deepEqual(allowedTarget(chaseDone, 1, 1, 5), { runNo: 5 });
  assert.equal(allowedTarget(chaseDone, 2, 4, 5).error, 'This over will not be bowled');
});

test('allowedTarget: overs after an ended innings are refused, but the plan is never used', () => {
  const allOut = ball({ innings: 1, over: 3, ballInOver: 4, wickets: 10 });
  assert.equal(allowedTarget(allOut, 1, 4, 5).error, 'This over will not be bowled');
  assert.deepEqual(allowedTarget(allOut, 2, 1, 5), { runNo: 1 });
  // Still batting in over 3: over 5 is accepted even if the (secret) plan ends the innings early.
  assert.deepEqual(allowedTarget(ball({ innings: 1, over: 3, wickets: 9 }), 1, 5, 5), { runNo: 1 });
});

test('nextPredictableOver: the over after the last ball\'s over', () => {
  assert.deepEqual(nextPredictableOver(null, 5), { runNo: 1, innings: 1, over: 1 });
  assert.deepEqual(nextPredictableOver(ball({ over: 2 }), 5), { runNo: 1, innings: 1, over: 3 });
  assert.deepEqual(nextPredictableOver(ball({ over: 5 }), 5), { runNo: 1, innings: 2, over: 1 });
  assert.deepEqual(nextPredictableOver(ball({ innings: 2, over: 5, target: 40 }), 5), { runNo: 2, innings: 1, over: 1 });
  assert.deepEqual(nextPredictableOver(ball({ over: 2, wickets: 10 }), 5), { runNo: 1, innings: 2, over: 1 });
  // Every offered over is one the server accepts.
  for (const last of [ball({ over: 2 }), ball({ over: 5 }), ball({ innings: 2, over: 5, target: 40 }), ball({ over: 2, wickets: 10 })]) {
    const next = nextPredictableOver(last, 5);
    assert.deepEqual(allowedTarget(last, next.innings, next.over, 5), { runNo: next.runNo });
  }
});

test('overStatus: finished, short, void and future overs', () => {
  const over1 = [1, 2, 3, 4, 5, 6].map((n) => ball({ over: 1, ballInOver: n, legalBalls: n, runsBat: 1 }));
  assert.equal(overStatus(over1, { runNo: 1, innings: 1, over: 1 }, 5), 'finished');
  assert.equal(overStatus(over1.slice(0, 4), { runNo: 1, innings: 1, over: 1 }, 5), 'future');
  assert.equal(overStatus(over1, { runNo: 1, innings: 1, over: 2 }, 5), 'future');

  const allOut = [...over1, ball({ over: 2, ballInOver: 1, wickets: 10, legalBalls: 7 })];
  assert.equal(overStatus(allOut, { runNo: 1, innings: 1, over: 2 }, 5), 'finished'); // short over
  assert.equal(overStatus(allOut, { runNo: 1, innings: 1, over: 3 }, 5), 'void');
  assert.equal(overStatus(allOut, { runNo: 1, innings: 2, over: 1 }, 5), 'future');

  const later = [...allOut, ball({ innings: 2, over: 1 })];
  assert.equal(overStatus(later, { runNo: 1, innings: 1, over: 4 }, 5), 'void');
  assert.equal(overStatus(later, { runNo: 0, innings: 1, over: 1 }, 5), 'void'); // balls already deleted
});
