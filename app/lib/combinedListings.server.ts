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

export type CombinedListingGroup = {
  /** Nombre de la opción que ve el cliente, p.ej. "Longitud". */
  optionName: string;
  items: CombinedListingItem[];
};

export async function listCombinedListings(env: Env): Promise<FirestoreDoc<CombinedListingGroup>[]> {
  return listDocs<CombinedListingGroup>(env, COMBINED_LISTINGS_COLLECTION);
}

/** El grupo (si lo hay) al que pertenece un producto, buscando entre todos
 * los grupos — la colección es pequeña (un puñado de grupos), así que
 * recorrerla entera en cada ficha de producto no es un problema real. */
export async function getCombinedListingForProduct(
  env: Env,
  productId: string,
): Promise<FirestoreDoc<CombinedListingGroup> | null> {
  const groups = await listCombinedListings(env);
  return groups.find((g) => (g.data.items ?? []).some((item) => item.productId === productId)) ?? null;
}
