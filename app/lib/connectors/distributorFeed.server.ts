import {getDoc, listDocs, setDoc} from '~/lib/firestore.server';
import {fetchWalkasseFeed, type WalkasseProduct} from '~/lib/connectors/walkasse.server';
import {getSupplier, resolveFeedUrl} from '~/lib/connectors/suppliers.server';

/**
 * Catálogo normalizado de un distribuidor que solo habla FTP (Zentralmedia,
 * Midwich...). Como Oxygen no puede hablar FTP (ver sync.server.ts), un
 * script externo (GitHub Action, fuera de este runtime) descarga y parsea
 * el feed de cada uno y lo deja aquí, en Firestore — el panel solo lee.
 */
export type DistributorProduct = {
  supplierId: string;
  ean: string;
  sku: string;
  title: string;
  brand: string;
  category: string;
  description: string;
  imageUrl: string;
  price: number;
  stock: number;
};

const CHUNK_COLLECTION = 'distributor_feed_chunks';
const META_COLLECTION = 'distributor_feed_meta';
const SELECTION_COLLECTION = 'distributor_selection';
const HISTORY_COLLECTION = 'distributor_sync_history';

export type DistributorFeedMeta = {
  supplierId: string;
  updatedAt: string;
  totalCount: number;
  chunkCount: number;
};

/** Solo lectura, usada por el panel. El script externo escribe estos
 * documentos directamente contra la REST API de Firestore (ver
 * scripts/supplier-feeds/README.md) — no reutiliza este fichero porque
 * corre en Node normal, no en el runtime de Oxygen. */
export async function getDistributorFeedMeta(env: Env, supplierId: string): Promise<DistributorFeedMeta | null> {
  return getDoc<DistributorFeedMeta>(env, META_COLLECTION, supplierId);
}

/** Una ejecución del sync nocturno (ver scripts/supplier-feeds/sync-ftp-feeds.mjs),
 * con el diff contra el catálogo de la vez anterior — para el historial
 * del panel ("qué cambió cada día"). Si ese día falló (FTP caído,
 * formato distinto...) viene con ok:false y el mensaje de error, sin
 * las demás cifras. */
export type DistributorSyncHistoryDetails = {
  added: Array<{ean: string; title: string; sku: string}>;
  removed: Array<{ean: string; title: string; sku: string}>;
  changed: Array<{
    ean: string;
    title: string;
    sku: string;
    priceFrom: number | null;
    priceTo: number | null;
    stockFrom: number | null;
    stockTo: number | null;
  }>;
};

export type DistributorSyncHistoryEntry = {
  supplierId: string;
  ranAt: string;
  ok: boolean;
  error?: string;
  totalCount?: number;
  added?: number;
  removed?: number;
  priceChanged?: number;
  stockChanged?: number;
  // Opcional porque las ejecuciones de antes de añadir esto (ver
  // sync-ftp-feeds.mjs) solo tienen los totales de arriba, no el detalle
  // fila a fila.
  details?: DistributorSyncHistoryDetails;
};

/** Todo el historial de sincronización, de todos los proveedores a la vez
 * (más recientes primero). Para cuando hace falta el de varios
 * proveedores en la misma carga (ver /admin-interno/distribuidores) — así
 * se lee la colección entera UNA vez en vez de una vez por proveedor, que
 * es justo lo que la hacía más pesada de lo necesario al sumar Algam. */
export async function listAllDistributorSyncHistory(env: Env): Promise<DistributorSyncHistoryEntry[]> {
  const docs = await listDocs<DistributorSyncHistoryEntry>(env, HISTORY_COLLECTION);
  return docs.map((d) => d.data).sort((a, b) => (a.ranAt < b.ranAt ? 1 : -1));
}

/** Las últimas ejecuciones de un proveedor, más recientes primero. El
 * script externo ya solo conserva como mucho ~60 (ver HISTORY_KEEP
 * ahí), así que traerlas todas y cortar aquí es simple y suficiente. */
export async function listDistributorSyncHistory(
  env: Env,
  supplierId: string,
  limit = 14,
): Promise<DistributorSyncHistoryEntry[]> {
  const all = await listAllDistributorSyncHistory(env);
  return all.filter((h) => h.supplierId === supplierId).slice(0, limit);
}

type DistributorFeedChunk = {supplierId: string; chunkIndex: number; items: DistributorProduct[]};

/** Lee solo los chunks de ESTE proveedor, pidiéndolos uno a uno por su id
 * (que ya sabemos construir: "{supplierId}__{i}") en vez de listar y
 * filtrar la colección entera — antes, pedir el catálogo de cualquier
 * proveedor traía también los chunks de TODOS los demás (con Algam
 * sumado, ~100 documentos de sobra en cada carga de la página), lo que
 * engordaba cada petición sin necesidad y podía acercarse al límite de
 * tiempo/CPU de Oxygen en un arranque en frío. Si no hay meta (primer
 * proveedor nunca sincronizado, o falló el PATCH del meta a medio
 * escribir), se recurre a listar la colección como antes — más lento,
 * pero sigue funcionando en vez de devolver vacío.
 */
export async function listDistributorProducts(env: Env, supplierId: string): Promise<DistributorProduct[]> {
  const meta = await getDoc<DistributorFeedMeta>(env, META_COLLECTION, supplierId);
  if (meta && Number.isFinite(meta.chunkCount)) {
    const chunks = await Promise.all(
      Array.from({length: meta.chunkCount}, (_, i) =>
        getDoc<DistributorFeedChunk>(env, CHUNK_COLLECTION, `${supplierId}__${i}`),
      ),
    );
    return chunks.filter((c): c is DistributorFeedChunk => c !== null).flatMap((c) => c.items ?? []);
  }

  const chunks = await listDocs<DistributorFeedChunk>(env, CHUNK_COLLECTION);
  return chunks
    .filter((c) => c.data.supplierId === supplierId)
    .sort((a, b) => a.data.chunkIndex - b.data.chunkIndex)
    .flatMap((c) => c.data.items ?? []);
}

function walkasseToDistributorProduct(p: WalkasseProduct): DistributorProduct {
  return {
    supplierId: 'walkasse',
    ean: p.ean,
    sku: p.articulo,
    title: p.denominacion,
    brand: p.marca,
    category: '',
    description: p.descripcion,
    imageUrl: p.imagenUrl,
    price: p.precioVenta,
    stock: p.stock,
  };
}

// A diferencia de Zentralmedia/Midwich (solo FTP, necesitan el script
// externo + Firestore de por medio), Walkasse ya habla HTTP — Oxygen puede
// leer su feed directamente. Se cachea en Firestore un ratito corto en vez
// de descargarlo entero en cada carga: antes se pedía su CSV de verdad
// (fuera, por HTTP) cada vez que se entraba a CUALQUIER pestaña de
// /admin-interno/distribuidores, incluso sin tener Walkasse abierto — el
// resumen de arriba ("X marcados") de las tres pestañas lo necesita
// siempre — y eso añadía varios segundos de carga.
export const LIVE_SUPPLIER_IDS = new Set(['walkasse']);
const LIVE_FEED_CACHE_META_COLLECTION = 'distributor_live_feed_cache_meta';
const LIVE_FEED_CACHE_CHUNK_COLLECTION = 'distributor_live_feed_cache_chunks';
// Mientras se está viendo/filtrando la pestaña de Walkasse, la cuadrícula
// de productos (a diferencia del recuento de arriba, que va aparte y no
// bloquea nada — ver OverviewCount en la página) sí tiene que esperar a
// este feed para poder pintarse — cualquier clic (filtro, página) dentro
// de esa pestaña repite la espera si la caché ha caducado. 10 minutos en
// vez de 3 para que, durante una sesión normal entrando y saliendo del
// panel, esto pase mucho menos — el precio de Walkasse de todas formas
// nunca se aplica solo (hace falta pulsar "Actualizar precio" a mano), así
// que estar algo más desactualizado unos minutos no tiene coste real.
const LIVE_FEED_CACHE_TTL_MS = 10 * 60 * 1000;
// Mismo tamaño de trozo que CHUNK_COLLECTION (ver más abajo) — el feed de
// Walkasse completo (no solo lo marcado para la web) es demasiado grande
// para un único documento de Firestore (1 MiB), que es justo por lo que la
// primera versión de esta caché nunca llegaba a guardarse (fallaba en
// silencio en cada carga, sin que se notara desde fuera) y por lo que
// /admin-interno/distribuidores seguía tardando ~10s en cualquier pestaña.
const LIVE_FEED_CHUNK_SIZE = 80;

type LiveFeedCacheMeta = {cachedAt: string; chunkCount: number};
type LiveFeedCacheChunk = {supplierId: string; chunkIndex: number; items: DistributorProduct[]};

async function getCachedLiveFeed(env: Env, supplierId: string): Promise<DistributorProduct[] | null> {
  const meta = await getDoc<LiveFeedCacheMeta>(env, LIVE_FEED_CACHE_META_COLLECTION, supplierId);
  if (!meta || Date.now() - new Date(meta.cachedAt).getTime() >= LIVE_FEED_CACHE_TTL_MS) return null;
  return getCachedLiveFeedChunks(env, supplierId);
}

/** Igual que getCachedLiveFeed pero sin mirar la caducidad — para cuando el
 * feed en vivo ha fallado de verdad (ver catch en getDistributorProducts) y
 * lo único que queda es servir lo último que se guardó, por viejo que sea,
 * en vez de un error. */
async function getCachedLiveFeedAnyAge(env: Env, supplierId: string): Promise<DistributorProduct[] | null> {
  const meta = await getDoc<LiveFeedCacheMeta>(env, LIVE_FEED_CACHE_META_COLLECTION, supplierId);
  if (!meta) return null;
  return getCachedLiveFeedChunks(env, supplierId);
}

async function getCachedLiveFeedChunks(env: Env, supplierId: string): Promise<DistributorProduct[]> {
  const chunks = await listDocs<LiveFeedCacheChunk>(env, LIVE_FEED_CACHE_CHUNK_COLLECTION);
  return chunks
    .filter((c) => c.data.supplierId === supplierId)
    .sort((a, b) => a.data.chunkIndex - b.data.chunkIndex)
    .flatMap((c) => c.data.items ?? []);
}

async function setCachedLiveFeed(env: Env, supplierId: string, products: DistributorProduct[]): Promise<void> {
  const chunkCount = Math.max(1, Math.ceil(products.length / LIVE_FEED_CHUNK_SIZE));
  await Promise.all(
    Array.from({length: chunkCount}, (_, i) =>
      setDoc(env, LIVE_FEED_CACHE_CHUNK_COLLECTION, `${supplierId}_${i}`, {
        supplierId,
        chunkIndex: i,
        items: products.slice(i * LIVE_FEED_CHUNK_SIZE, (i + 1) * LIVE_FEED_CHUNK_SIZE),
      } satisfies LiveFeedCacheChunk),
    ),
  );
  await setDoc(env, LIVE_FEED_CACHE_META_COLLECTION, supplierId, {
    cachedAt: new Date().toISOString(),
    chunkCount,
  } satisfies LiveFeedCacheMeta);
}

/** Punto único de entrada para el panel: decide solo si el catálogo de un
 * proveedor se lee en vivo (HTTP, con caché corta) o desde la caché de
 * Firestore de siempre (FTP). */
export async function getDistributorProducts(env: Env, supplierId: string): Promise<DistributorProduct[]> {
  if (LIVE_SUPPLIER_IDS.has(supplierId)) {
    const cached = await getCachedLiveFeed(env, supplierId);
    if (cached) return cached;

    const config = await getSupplier(env, supplierId);
    if (!config) return [];
    try {
      const products = await fetchWalkasseFeed(resolveFeedUrl(config));
      const mapped = products.map(walkasseToDistributorProduct);

      // Esperada a propósito (no "fire and forget"): sin await, el runtime
      // de Oxygen puede cortar esta escritura a medio terminar en cuanto se
      // manda la respuesta — es justo lo que pasaba antes, por lo que la
      // caché nunca llegaba a guardarse pese a no haber ningún error.
      await setCachedLiveFeed(env, supplierId, mapped).catch((error) =>
        console.error('[distributorFeed] live feed cache write', error),
      );

      return mapped;
    } catch (error) {
      // El feed de Walkasse ha fallado de verdad (caído, timeout, feed
      // corrupto...). Esta función se llama también para el recuento de
      // "marcados para la web" de TODOS los proveedores en la cabecera de
      // /admin-interno/distribuidores, se esté viendo o no la pestaña de
      // Walkasse — antes, un fallo puntual de Walkasse tiraba abajo toda
      // esa página (ni Zentralmedia ni Midwich se podían ver). Mejor
      // servir la última caché que haya, por caducada que esté, que un 500.
      console.error('[distributorFeed] Walkasse feed fetch falló, sirviendo caché antigua si existe', error);
      const stale = await getCachedLiveFeedAnyAge(env, supplierId);
      return stale ?? [];
    }
  }
  return listDistributorProducts(env, supplierId);
}

export type SelectionConfig = {
  supplierId: string;
  selectedEans: string[];
  updatedAt: string;
  updatedBy: string;
  // EANs seleccionados que en algún momento se vieron conectados a
  // Shopify — para poder distinguir "seleccionado pero todavía no creado"
  // (se sigue proponiendo crear, es lo normal) de "estaba conectado y ha
  // desaparecido de Shopify" (alguien lo borró — ver
  // pruneDeletedFromSelection, que usa esto para desmarcarlo solo en vez
  // de volver a ofrecerlo como si fuera nuevo). Opcional porque las
  // selecciones guardadas antes de añadir esto no lo tienen.
  everConnectedEans?: string[];
};

export async function getSelection(env: Env, supplierId: string): Promise<SelectionConfig | null> {
  return getDoc<SelectionConfig>(env, SELECTION_COLLECTION, supplierId);
}

export async function saveSelection(
  env: Env,
  supplierId: string,
  selectedEans: string[],
  updatedBy: string,
  everConnectedEans?: string[],
): Promise<void> {
  await setDoc(env, SELECTION_COLLECTION, supplierId, {
    supplierId,
    selectedEans,
    updatedAt: new Date().toISOString(),
    updatedBy,
    ...(everConnectedEans ? {everConnectedEans} : {}),
  });
}

/**
 * Si un EAN seleccionado estuvo conectado a Shopify alguna vez y ya no lo
 * está, es que alguien lo ha eliminado de verdad (no que todavía no se ha
 * creado) — se quita solo de la selección en vez de seguir proponiéndolo
 * para "crear" como si fuera un producto nuevo. Se llama desde el loader
 * del panel, con el catálogo de Shopify ya en mano; si detecta algo que
 * limpiar (o nuevas conexiones que recordar para la próxima vez), lo
 * guarda — si no, no escribe nada.
 */
export async function pruneDeletedFromSelection(
  env: Env,
  supplierId: string,
  selection: SelectionConfig,
  currentlyConnectedEans: Set<string>,
): Promise<{selectedEans: Set<string>; removedEans: string[]}> {
  const everConnected = new Set(selection.everConnectedEans ?? []);
  const savedEans = new Set(selection.selectedEans);
  const removedEans: string[] = [];

  for (const ean of savedEans) {
    if (everConnected.has(ean) && !currentlyConnectedEans.has(ean)) {
      removedEans.push(ean);
    }
  }
  for (const ean of removedEans) savedEans.delete(ean);

  const nextEverConnected = new Set(everConnected);
  for (const ean of savedEans) {
    if (currentlyConnectedEans.has(ean)) nextEverConnected.add(ean);
  }

  const everConnectedChanged = nextEverConnected.size !== everConnected.size;
  if (removedEans.length > 0 || everConnectedChanged) {
    await saveSelection(
      env,
      supplierId,
      Array.from(savedEans),
      removedEans.length > 0 ? 'sistema (producto eliminado de Shopify)' : selection.updatedBy,
      Array.from(nextEverConnected),
    );
  }

  return {selectedEans: savedEans, removedEans};
}

