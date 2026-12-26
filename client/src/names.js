// Up to two capital letters for an avatar circle: "Priya Sharma" -> "PS", "fan1" -> "F".
export function initials(name = '') {
  const words = name.trim().split(/\s+/).filter(Boolean);
  return words.slice(0, 2).map((w) => w[0].toUpperCase()).join('') || '?';
}
