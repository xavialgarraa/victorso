/**
 * Corta un texto a un máximo de caracteres intentando acabar en un punto
 * de verdad en vez de a media palabra con "…" — para que una descripción
 * larga se lea como una frase completa en vez de un corte brusco. Solo
 * añade "…" cuando de verdad no cabía ninguna frase entera en el límite.
 */
export function truncateToSentence(text: string, maxLength: number): string {
  const trimmed = text.trim();
  if (trimmed.length <= maxLength) return trimmed;

  const slice = trimmed.slice(0, maxLength);
  // Último punto/exclamación/interrogación "de cierre de frase" (seguido
  // de espacio) dentro del límite — con un mínimo razonable para no
  // quedarnos con una frase ridículamente corta si la primera de verdad
  // es más larga que el límite.
  const sentenceEnd = Math.max(slice.lastIndexOf('. '), slice.lastIndexOf('! '), slice.lastIndexOf('? '));
  const minLength = Math.floor(maxLength * 0.4);
  if (sentenceEnd >= minLength) {
    return slice.slice(0, sentenceEnd + 1).trim();
  }

  // Sin ninguna frase completa que quepa: se corta por palabra entera
  // (nunca a media palabra) y el "…" solo se añade en este caso.
  const lastSpace = slice.lastIndexOf(' ');
  const wordCut = lastSpace > minLength ? slice.slice(0, lastSpace) : slice;
  return `${wordCut.trim()}…`;
}
