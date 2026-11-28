// Rutas propias de la web — compartido entre api.chat.tsx (servidor) y
// chatMarkdown.tsx (cliente) para que los dos reconozcan exactamente los
// mismos enlaces internos, sin arrastrar JSX/react-router en el bundle del
// servidor.
export const INTERNAL_PATH_PREFIXES = [
  '/products/',
  '/collections/',
  '/brand/',
  '/blogs/',
  '/search',
  '/quienes-somos',
  '/instalaciones',
  '/marcas',
  '/cart',
];
const INTERNAL_PATH_SEGMENTS = INTERNAL_PATH_PREFIXES.map((p) => p.replace(/^\/|\/$/g, ''));

/**
 * A veces el modelo escribe el enlace mal formado — "https://products/x"
 * (antepone el esquema directo al primer segmento de la ruta, sin ningún
 * dominio real en medio) o "products/x" (sin la barra inicial). En ambos
 * casos new URL() se comería "products" como si fuera el host y la ruta se
 * perdería (el bug real: el enlace acababa en "https://products/..."), así
 * que se reconstruye a mano antes de nada.
 */
export function normalizeChatInternalUrl(url: string): string {
  const withScheme = /^https?:\/\/([^/]+)(\/.*)?$/i.exec(url);
  if (withScheme && INTERNAL_PATH_SEGMENTS.includes(withScheme[1].toLowerCase())) {
    return `/${withScheme[1]}${withScheme[2] ?? ''}`;
  }
  if (!/^https?:\/\//i.test(url) && !url.startsWith('/')) {
    const bare = /^([^/]+)(\/.*)?$/.exec(url);
    if (bare && INTERNAL_PATH_SEGMENTS.includes(bare[1].toLowerCase())) {
      return `/${bare[1]}${bare[2] ?? ''}`;
    }
  }
  return url;
}
