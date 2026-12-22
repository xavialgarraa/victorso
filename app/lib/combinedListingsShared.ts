/** Tag de Shopify que marca la "portada" de un listado combinado (ver
 * combinedListings.server.ts) — createCoverProduct() lo pone al crearla,
 * y ProductCard lo lee para enseñar la etiqueta "Varias medidas". Vive en
 * un módulo normal (no ".server") porque ProductCard se ejecuta también en
 * el cliente. */
export const COVER_PRODUCT_TAG = 'listado-combinado';
