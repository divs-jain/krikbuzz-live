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

// Abuse in Hindi script (Devanagari), written already normalised (see normaliseHindi below).
const HINDI_WORDS = [
  'मादरचोद', 'मादरचोत', 'बहनचोद', 'बहेनचोद', 'भेनचोद', 'भैनचोद', 'भेंचोद', 'चूतिया', 'चुतिया', 'चूतिये', 'चुतिये',
  'चूत', 'भोसडीके', 'भोसडी', 'भोसडा', 'गांडू', 'गाण्डू', 'गांड', 'गाण्ड', 'रंडी', 'रण्डी', 'हरामी', 'हरामजादा',
  'हरामजादे', 'हरामखोर', 'लंड', 'लौडा', 'लवडा', 'लोडा', 'लौडे', 'झाटू', 'झांट', 'कुतिया', 'कमीना', 'कमीने', 'चोदू',
  'कुत्ते', 'साले',
].map(normaliseHindi);
const HINDI_PHRASES = ['तेरी मां की', 'तेरी मा की', 'मां चोद', 'मां का भोसडा', 'साला कुत्ता'].map(normaliseHindi);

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

// Hindi script: the same letters can be typed in several ways, so we keep only one of each:
// ड़ and ड (the dot below, called nukta, is removed), माँ and मां (ँ becomes ं).
// Everything that is not a Devanagari letter becomes a space. 'चू-तिया!' -> 'चूतिया'
export function normaliseHindi(text) {
  return text
    .normalize('NFD')
    .replace(/[\u093C\u200C\u200D]/g, '') // nukta, and the invisible joiners
    .replace(/\u0901/g, '\u0902') // ँ -> ं
    .replace(/[-*._]/g, '')
    .replace(/[^\u0900-\u0963\u0966-\u097F]+/g, ' ') // keep letters, drop । and ॥
    .replace(/\s+/g, ' ')
    .trim();
}

// Letters typed one by one with spaces, like "f u c k you" or "c h u t i y a", are joined back
// into one word: "fuck you". Only runs of 3 or more single letters are joined, so ordinary
// words next to each other are never joined: "we are tardy" does not become "wearetardy".
function joinSpacedLetters(clean) {
  return clean.replace(/\b[a-z](?: [a-z]\b){2,}/g, (run) => run.replace(/ /g, ''));
}

const hasWord = (clean, words, phrases) => {
  const padded = ` ${clean} `;
  const set = new Set(clean.split(' '));
  return words.some((w) => (w.includes(' ') ? padded.includes(` ${w} `) : set.has(w)))
    || phrases.some((p) => padded.includes(` ${p} `));
};

export function hasBlockedWord(text) {
  const clean = joinSpacedLetters(normalise(text));
  if (hasWord(clean, WORDS, PHRASES)) return true;
  return hasWord(normaliseHindi(text), HINDI_WORDS, HINDI_PHRASES);
}
