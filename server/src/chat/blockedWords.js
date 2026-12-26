// The blocked-word check: runs before AI moderation, so obvious abuse never spends an AI call,
// and decides alone when the AI is down. Whole words only, so cricket words and names that
// contain a bad word (Scunthorpe, Randiv, passing) are not blocked.

// English, plus common Hindi and Hinglish abuse (romanised). Written already normalised
// (see normalise below), so "asshole" is listed as "ashole".
const WORDS = [
  // English
  'fuck', 'fucker', 'fucking', 'fuckin', 'fuk', 'fuking', 'fukin', 'fck', 'fcking', 'fckin', 'fking', 'fuq', 'motherfucker', 'cunt', 'bitch', 'bastard',
  'ashole', 'slut', 'whore', 'retard', 'nigger', 'niga', 'fagot', 'dickhead', 'wanker',
  // Hindi and Hinglish
  'madarchod', 'madarchot', 'maderchod', 'behenchod', 'bhenchod', 'behnchod', 'benchod',
  'bhenchot', 'chutiya', 'chutiye', 'chutia', 'chut', 'bhosdike', 'bhosdi', 'bhosda', 'bsdk',
  'bkl', 'mkc', 'gandu', 'gaandu', 'gand', 'gaand', 'randi', 'randwa', 'harami', 'haramzada',
  'haramkhor', 'lund', 'lauda', 'lavda', 'loda', 'lodu', 'jhant', 'jhaatu', 'kutiya', 'kamina',
  'kamine', 'saala kutta', 'chodu',
].map(normalise);

// Phrases (checked on the normalised text with single spaces).
// Not "maa ki" or "behen ki" alone: "maa ki dua" (a mother's blessing) is harmless.
const PHRASES = ['teri maa ki', 'teri ma ki', 'maa chod', 'maa ka bhosda'].map(normalise);

// Long words are also checked with all spaces removed, to catch "c h u t i y a".
const LONG_WORDS = WORDS.filter((w) => w.length >= 6 && !w.includes(' '));

// Lowercase, undo common letter swaps, drop other symbols, and reduce repeated letters:
//   normalise('F*U*C*K!!') -> 'fuck'    normalise('Chuuutiyaaa') -> 'chutiya'
export function normalise(text) {
  return text
    .toLowerCase()
    .replace(/0/g, 'o').replace(/1|!/g, 'i').replace(/3/g, 'e').replace(/4|@/g, 'a')
    .replace(/5|\$/g, 's').replace(/7/g, 't')
    .replace(/[*._-]/g, '')
    .replace(/[^a-z\s]/g, ' ')
    .replace(/(.)\1+/g, '$1')
    .replace(/\s+/g, ' ')
    .trim();
}

export function hasBlockedWord(text) {
  const clean = normalise(text);
  const words = new Set(clean.split(' '));
  if (WORDS.some((w) => (w.includes(' ') ? ` ${clean} `.includes(` ${w} `) : words.has(w)))) return true;
  if (PHRASES.some((p) => ` ${clean} `.includes(` ${p} `))) return true;
  const joined = clean.replace(/ /g, '');
  return LONG_WORDS.some((w) => joined.includes(w));
}
