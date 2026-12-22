import type {I18nKey} from '~/lib/i18n';

/** Tag de Shopify que marca la "portada" de un listado combinado (ver
 * combinedListings.server.ts) — createCoverProduct() lo pone al crearla,
 * junto con un segundo tag que dice qué etiqueta mostrar (ver
 * OPTION_PRESETS/badgeTagFor/badgeKeyFromTags más abajo). ProductCard lee
 * los dos para enseñar la etiqueta correcta en la tarjeta. Vive en un
 * módulo normal (no ".server") porque ProductCard se ejecuta también en
 * el cliente. */
export const COVER_PRODUCT_TAG = 'listado-combinado';

/** Lista fija de "Nombre de la opción" que se puede elegir al crear un
 * grupo (ver admin-interno.combinados.tsx) — cada una lleva su propia
 * etiqueta de categoría (ver badgeKey, una clave de ~/lib/i18n.tsx) para
 * que la portada avise de qué varía entre sus productos, no solo de que
 * "hay varios". Añadir un tipo nuevo de opción (p.ej. "Material") es
 * añadir una fila aquí + su traducción en i18n.tsx. */
export const OPTION_PRESETS: Array<{value: string; badgeKey: I18nKey}> = [
  {value: 'Longitud', badgeKey: 'variousSizes'},
  {value: 'Color', badgeKey: 'variousColors'},
  {value: 'Tamaño', badgeKey: 'variousDimensions'},
  {value: 'Capacidad', badgeKey: 'variousCapacities'},
  {value: 'Potencia', badgeKey: 'variousPowers'},
];

const DEFAULT_BADGE_KEY: I18nKey = 'variousSizes';

/** El tag que createCoverProduct() añade además de COVER_PRODUCT_TAG,
 * según el "Nombre de la opción" elegido al crear el grupo. */
export function badgeTagFor(optionName: string): string {
  const preset = OPTION_PRESETS.find((p) => p.value === optionName);
  return `${COVER_PRODUCT_TAG}:${preset?.badgeKey ?? DEFAULT_BADGE_KEY}`;
}

/** La clave de i18n a mostrar en la tarjeta (ver ProductCard.tsx), leída
 * de los tags del producto — o null si no es una portada. Las portadas
 * creadas antes de que existiera este segundo tag solo tienen
 * COVER_PRODUCT_TAG, así que caen en el valor por defecto ("Longitud"),
 * el caso que ya tenían todas hasta ahora. */
export function badgeKeyFromTags(tags: readonly string[] | null | undefined): I18nKey | null {
  if (!tags || !tags.includes(COVER_PRODUCT_TAG)) return null;
  const prefix = `${COVER_PRODUCT_TAG}:`;
  const tag = tags.find((t) => t.startsWith(prefix));
  const key = tag ? tag.slice(prefix.length) : DEFAULT_BADGE_KEY;
  return OPTION_PRESETS.some((p) => p.badgeKey === key) ? (key as I18nKey) : DEFAULT_BADGE_KEY;
}
