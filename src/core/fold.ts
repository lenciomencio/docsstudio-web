/** Folds one character for searching: case and accents ignored (č→c, Ä→a, đ→d), always one UTF-16 unit long. */
export function foldChar(c: string): string {
  const l = c.toLowerCase();
  if (l === 'đ') return 'd';
  const f = l.normalize('NFD').replace(/\p{M}/gu, '');
  return f.length === 1 ? f : l.length === 1 ? l : c;
}
/** Same length as the input, so positions map 1:1 back to the original text. */
export const foldText = (s: string) => s.split('').map(foldChar).join('');
