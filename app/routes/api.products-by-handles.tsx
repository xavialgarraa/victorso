import type {Route} from './+types/api.products-by-handles';
import {PRODUCT_CARD_FRAGMENT} from '~/lib/fragments';

const MAX_HANDLES = 100;

/** Productos por handle, para la página de favoritos (/wishlist) — la
 * lista de favoritos vive en localStorage del navegador (ver
 * ~/lib/wishlist), así que no hay forma de resolverla en el loader del
 * lado del servidor; esta ruta la consulta desde el cliente una vez
 * conocidos los handles guardados.
 *
 * La Storefront API no admite filtrar `products(query:)` por handle (eso
 * solo existe en la Admin API) — un intento con `query: "handle:x"` lo
 * ignora en silencio y devuelve el catálogo sin filtrar. Por eso aquí se
 * pide cada producto por separado dentro de la MISMA consulta, usando un
 * alias por handle (p0, p1...) sobre el campo singular `product(handle:)`. */
export async function loader({context, request}: Route.LoaderArgs) {
  const url = new URL(request.url);
  const handles = (url.searchParams.get('handles') ?? '')
    .split(',')
    .map((h) => h.trim())
    .filter(Boolean)
    .slice(0, MAX_HANDLES);

  if (handles.length === 0) return {products: []};

  const variableDefs = handles.map((_, i) => `$h${i}: String!`).join(', ');
  const aliasedFields = handles.map((_, i) => `p${i}: product(handle: $h${i}) { ...ProductCard }`).join('\n');
  const variables = Object.fromEntries(handles.map((h, i) => [`h${i}`, h]));

  const query = `#graphql
    ${PRODUCT_CARD_FRAGMENT}
    query ProductsByHandles(${variableDefs}, $country: CountryCode, $language: LanguageCode)
      @inContext(country: $country, language: $language) {
      ${aliasedFields}
    }
  ` as const;

  const data = await context.storefront.query<Record<string, ProductCardResult | null>>(query, {variables});

  // Mismo orden en el que se guardaron, y sin los que ya no existen (p.ej.
  // un producto descatalogado que alguien tenía en favoritos).
  const products = handles
    .map((_, i) => data[`p${i}`])
    .filter((p): p is ProductCardResult => p != null);

  return {products};
}

type ProductCardResult = {id: string; handle: string; [key: string]: unknown};
