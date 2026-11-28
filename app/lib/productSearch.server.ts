import type {HydrogenContext} from '@shopify/hydrogen';

const SEARCH_QUERY = `#graphql
  query ChatProductSearch($term: String!, $first: Int!, $country: CountryCode, $language: LanguageCode)
    @inContext(country: $country, language: $language) {
    search(query: $term, types: [PRODUCT], first: $first, unavailableProducts: LAST) {
      nodes {
        ... on Product {
          title
          handle
          vendor
          description(truncateAt: 300)
          priceRange {
            minVariantPrice {
              amount
              currencyCode
            }
          }
          featuredImage {
            url(transform: {maxWidth: 200})
            altText
          }
          selectedOrFirstAvailableVariant(ignoreUnknownOptions: true, selectedOptions: []) {
            availableForSale
          }
        }
      }
    }
  }
` as const;

export type ProductSearchResult = {
  title: string;
  vendor: string;
  description: string;
  price: string;
  currency: string;
  available: boolean;
  url: string;
  image: string | null;
};

/** Busca productos reales del catálogo (Storefront API) para que el
 * asistente de chat pueda recomendar con datos ciertos en vez de
 * inventarlos. */
export async function searchProductsForChat(
  storefront: HydrogenContext['storefront'],
  {query, maxPrice}: {query: string; maxPrice?: number},
): Promise<ProductSearchResult[]> {
  const {search} = await storefront.query(SEARCH_QUERY, {
    variables: {term: query, first: 10},
  });

  let products = search.nodes as Array<{
    title: string;
    handle: string;
    vendor: string;
    description: string;
    priceRange: {minVariantPrice: {amount: string; currencyCode: string}};
    featuredImage: {url: string; altText: string | null} | null;
    selectedOrFirstAvailableVariant: {availableForSale: boolean} | null;
  }>;

  if (typeof maxPrice === 'number') {
    products = products.filter(
      (p) => parseFloat(p.priceRange.minVariantPrice.amount) <= maxPrice,
    );
  }

  return products.slice(0, 6).map((p) => ({
    title: p.title,
    vendor: p.vendor,
    description: p.description,
    price: p.priceRange.minVariantPrice.amount,
    currency: p.priceRange.minVariantPrice.currencyCode,
    available: p.selectedOrFirstAvailableVariant?.availableForSale ?? true,
    url: `/products/${p.handle}`,
    image: p.featuredImage?.url ?? null,
  }));
}

const PRODUCT_BY_HANDLE_QUERY = `#graphql
  query ChatProductByHandle($handle: String!, $country: CountryCode, $language: LanguageCode)
    @inContext(country: $country, language: $language) {
    product(handle: $handle) {
      title
      vendor
      description(truncateAt: 300)
      priceRange {
        minVariantPrice {
          amount
          currencyCode
        }
      }
      featuredImage {
        url(transform: {maxWidth: 200})
        altText
      }
      selectedOrFirstAvailableVariant(ignoreUnknownOptions: true, selectedOptions: []) {
        availableForSale
      }
    }
  }
` as const;

/** Mismo resultado que searchProductsForChat, pero para UN producto del que
 * ya se sabe el handle — hace falta porque cada mensaje del chat es una
 * petición nueva a este servidor con su propio "seenProducts" vacío (ver
 * api.chat.tsx): si el asistente menciona en esta respuesta un producto que
 * solo buscó en un turno ANTERIOR de la conversación (lo recuerda por el
 * texto, sin volver a llamar a search_products), ese producto no está en el
 * mapa de esta petición y la tarjeta no se podría generar sin este
 * respaldo. */
export async function getProductCardByHandle(
  storefront: HydrogenContext['storefront'],
  handle: string,
): Promise<ProductSearchResult | null> {
  try {
    const {product} = await storefront.query(PRODUCT_BY_HANDLE_QUERY, {variables: {handle}});
    if (!product) return null;
    return {
      title: product.title,
      vendor: product.vendor,
      description: product.description,
      price: product.priceRange.minVariantPrice.amount,
      currency: product.priceRange.minVariantPrice.currencyCode,
      available: product.selectedOrFirstAvailableVariant?.availableForSale ?? true,
      url: `/products/${handle}`,
      image: product.featuredImage?.url ?? null,
    };
  } catch (error) {
    console.error('[chat] getProductCardByHandle error:', error);
    return null;
  }
}
