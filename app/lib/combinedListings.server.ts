import {listDocs, type FirestoreDoc} from '~/lib/firestore.server';

/**
 * "Listados combinados" caseros: Shopify Combined Listings (agrupar varios
 * productos reales — cada uno con su propio precio y stock — bajo un único
 * selector de opción, p.ej. longitud de cable) solo está disponible en
 * Shopify Plus. En el plan Basic de esta tienda no existe ninguna vía
 * nativa para eso, así que esto lo sustituye: un grupo guardado en Firestore
 * que enlaza productos YA EXISTENTES por su id — nunca copia ni fija su
 * precio/stock, el selector de la ficha siempre pide el precio en vivo a
 * Shopify (ver products.$handle.tsx), así que si el precio cambia en el
 * producto real, se nota solo.
 *
 * Para que en la categoría/colección solo se vea "un tipo de cable" (y no
 * una ficha por cada medida): los productos reales del grupo NO se tocan en
 * Shopify, se quedan en sus colecciones de siempre — es el listado de
 * colección en la propia web (ver collections.$handle.tsx/collections.all.tsx)
 * el que no los enseña, porque getGroupedProductIds() dice que están dentro
 * de un grupo. El grupo tiene una "portada": un producto aparte, creado solo
 * al crear el grupo (ver createCoverProduct en shopifyProducts.server.ts),
 * que se deja visible en su categoría con el nombre genérico del tipo de
 * cable; visitar su ficha redirige sola a la del primer producto por orden
 * (ver products.$handle.tsx).
 */

export const COMBINED_LISTINGS_COLLECTION = 'combined_listings';

export type CombinedListingItem = {
  productId: string;
  handle: string;
  title: string;
  /** Lo que ve el cliente en el botón del selector, p.ej. "1 m". */
  value: string;
  order: number;
};

export type CombinedListingCover = {
  productId: string;
  handle: string;
  title: string;
};

export type CombinedListingGroup = {
  /** Nombre de la opción que ve el cliente, p.ej. "Longitud". */
  optionName: string;
  items: CombinedListingItem[];
  /** El producto "portada": el que se ve en la categoría representando a
   * todo el grupo. Su propia ficha nunca se enseña — redirige sola al
   * primer producto del grupo por orden. */
  cover?: CombinedListingCover;
};

export async function listCombinedListings(env: Env): Promise<FirestoreDoc<CombinedListingGroup>[]> {
  return listDocs<CombinedListingGroup>(env, COMBINED_LISTINGS_COLLECTION);
}

/** El grupo (si lo hay) al que pertenece un producto como variante,
 * buscando entre todos los grupos — la colección es pequeña (un puñado de
 * grupos), así que recorrerla entera en cada ficha de producto no es un
 * problema real. */
export async function getCombinedListingForProduct(
  env: Env,
  productId: string,
): Promise<FirestoreDoc<CombinedListingGroup> | null> {
  const groups = await listCombinedListings(env);
  return groups.find((g) => (g.data.items ?? []).some((item) => item.productId === productId)) ?? null;
}

/** El grupo (si lo hay) cuya "portada" es este producto — para redirigir
 * su ficha al primer producto real del grupo. */
export async function getCombinedListingForCover(
  env: Env,
  productId: string,
): Promise<FirestoreDoc<CombinedListingGroup> | null> {
  const groups = await listCombinedListings(env);
  return groups.find((g) => g.data.cover?.productId === productId) ?? null;
}

/** Todos los ids de producto que están, ahora mismo, dentro de algún grupo —
 * para que el listado de una colección (ver collections.$handle.tsx /
 * collections.all.tsx) los quite de la vista sin tener que tocar nada en
 * Shopify: el producto se queda en su colección de siempre, solo que la web
 * no lo enseña porque la "portada" ya representa a todo el grupo. */
export async function getGroupedProductIds(env: Env): Promise<Set<string>> {
  const groups = await listCombinedListings(env);
  const ids = new Set<string>();
  for (const g of groups) {
    for (const item of g.data.items ?? []) ids.add(item.productId);
  }
  return ids;
}
