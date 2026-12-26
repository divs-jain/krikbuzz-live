// Random numbers for the ball generator.

// makeRandom(seed) returns a function like Math.random (numbers from 0 up to 1),
// but the same seed always gives the same sequence, so tests can repeat an innings exactly.
// This is "mulberry32", a well-known tiny generator; the bit operations just mix the number.
export function makeRandom(seed) {
  let a = seed >>> 0;
  return function random() {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

// Picks one value. options is a list of [value, weight]; a bigger weight is picked more often.
// Example: pickWeighted(random, [['dot', 33], ['four', 11]]) gives 'dot' 3 times as often.
export function pickWeighted(random, options) {
  const total = options.reduce((sum, [, weight]) => sum + weight, 0);
  let r = random() * total;
  for (const [value, weight] of options) {
    r -= weight;
    if (r < 0) return value;
  }
  return options[options.length - 1][0];
}
