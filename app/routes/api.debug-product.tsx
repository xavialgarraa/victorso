// TEMPORAL — depurar por qué getProductCardByHandle falla para algunos
// productos del chat. Quitar este fichero en cuanto se encuentre la causa.
const Q = `#graphql
  query ChatProductByHandle($handle: String!, $country: CountryCode, $language: LanguageCode)
    @inContext(country: $country, language: $language) {
    product(handle: $handle) {
      title
      vendor
      description(truncateAt: 300)
      priceRange { minVariantPrice { amount currencyCode } }
      featuredImage { url(transform: {maxWidth: 200}) altText }
      selectedOrFirstAvailableVariant(ignoreUnknownOptions: true, selectedOptions: []) { availableForSale }
    }
  }
` as const;

export async function loader({request, context}: {request: Request; context: any}) {
  const handle = new URL(request.url).searchParams.get('handle') || '';
  try {
    const data = await context.storefront.query(Q as never, {variables: {handle}});
    return Response.json({ok: true, data});
  } catch (error) {
    return Response.json({
      ok: false,
      error: error instanceof Error ? error.message : String(error),
      stack: error instanceof Error ? error.stack : null,
      raw: JSON.parse(JSON.stringify(error)),
    });
  }
}
