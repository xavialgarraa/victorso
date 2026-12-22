import {adminQuery} from '~/lib/shopifyAdmin.server';
import {getDoc, setDoc} from '~/lib/firestore.server';
import {COVER_PRODUCT_TAG} from '~/lib/combinedListingsShared';

export type CatalogVariant = {
  productId: string;
  variantId: string;
  inventoryItemId: string;
  sku: string;
  title: string;
  vendor: string;
  status: string;
  price: number;
  inventoryQuantity: number;
  barcode: string;
};

type ProductsPage = {
  products: {
    pageInfo: {hasNextPage: boolean; endCursor: string | null};
    nodes: Array<{
      id: string;
      title: string;
      vendor: string;
      status: string;
      variants: {
        nodes: Array<{
          id: string;
          sku: string | null;
          barcode: string | null;
          price: string;
          inventoryQuantity: number | null;
          inventoryItem: {id: string};
        }>;
      };
    }>;
  };
};

// Sin el comentario "#graphql" a propósito — va contra la Admin API, no la
// Storefront API (ver nota igual en restockSubscribers.server.ts).
const CATALOG_QUERY = `
  query CatalogBarcodes($cursor: String) {
    products(first: 250, after: $cursor) {
      pageInfo { hasNextPage endCursor }
      nodes {
        id
        title
        vendor
        status
        variants(first: 50) {
          nodes {
            id
            sku
            barcode
            price
            inventoryQuantity
            inventoryItem { id }
          }
        }
      }
    }
  }
`;

// Recorrer TODO el catálogo paginando de 100 en 100 contra la Admin API
// es caro (varias idas y vueltas secuenciales) y antes se repetía en cada
// carga de /admin-interno/distribuidores, /proveedores, etc. — era la
// causa principal de que esas páginas tardaran varios segundos en
// cargar, sin ningún indicio de que estaban "trabajando" de verdad. Se
// cachea en Firestore un ratito (CATALOG_CACHE_TTL_MS): bastante corto
// para que un cambio de stock/precio hecho a mano en Shopify se note casi
// al momento, bastante largo para que entrar y salir del panel varias
// veces seguidas no repita el recorrido completo cada vez.
const CATALOG_CACHE_COLLECTION = 'shopify_catalog_cache';
const CATALOG_CACHE_DOC = 'by_barcode';
const CATALOG_CACHE_TTL_MS = 5 * 60 * 1000;

type CatalogCacheDoc = {variants: CatalogVariant[]; cachedAt: string};

/**
 * Trae TODO el catálogo (todas las marcas, no solo una) indexado por EAN.
 * El cruce con cualquier proveedor se hace siempre así — el proveedor y la
 * marca (Vendor) del producto son cosas distintas, un producto de una
 * marca puede venir de cualquier proveedor.
 */
export async function getShopifyCatalogByBarcode(env: Env): Promise<Map<string, CatalogVariant>> {
  const cached = await getDoc<CatalogCacheDoc>(env, CATALOG_CACHE_COLLECTION, CATALOG_CACHE_DOC);
  if (cached && Date.now() - new Date(cached.cachedAt).getTime() < CATALOG_CACHE_TTL_MS) {
    return new Map(cached.variants.map((v) => [v.barcode, v]));
  }

  const map = new Map<string, CatalogVariant>();
  let cursor: string | null = null;

  do {
    const data: ProductsPage = await adminQuery<ProductsPage>(env, CATALOG_QUERY, {cursor});

    for (const product of data.products.nodes) {
      for (const variant of product.variants.nodes) {
        const barcode = variant.barcode?.trim();
        if (!barcode) continue;
        map.set(barcode, {
          productId: product.id,
          variantId: variant.id,
          inventoryItemId: variant.inventoryItem.id,
          sku: variant.sku ?? '',
          title: product.title,
          vendor: product.vendor,
          status: product.status,
          price: Number(variant.price),
          inventoryQuantity: variant.inventoryQuantity ?? 0,
          barcode,
        });
      }
    }

    cursor = data.products.pageInfo.hasNextPage ? data.products.pageInfo.endCursor : null;
  } while (cursor);

  // Esperada a propósito: sin await, Oxygen puede cortar esta escritura a
  // medio terminar en cuanto se manda la respuesta y la caché nunca
  // llegaría a guardarse de verdad (pasó exactamente esto con la caché del
  // feed de Walkasse, ver distributorFeed.server.ts). Si aun así falla
  // (p. ej. el catálogo ha crecido tanto que ya no cabe en un documento de
  // Firestore), no tira abajo la página — solo se recorrerá entero otra
  // vez la próxima carga, como se hacía siempre.
  await setDoc(env, CATALOG_CACHE_COLLECTION, CATALOG_CACHE_DOC, {
    variants: Array.from(map.values()),
    cachedAt: new Date().toISOString(),
  } satisfies CatalogCacheDoc).catch((error) => console.error('[shopifyProducts] catalog cache write', error));

  return map;
}

/**
 * Igual que getShopifyCatalogByBarcode pero indexado por SKU — para el
 * cruce con StelOrder de los productos migrados desde LiveCommerce, donde
 * la clave de cruce es SKU de Shopify = `full-reference` de StelOrder (el
 * EAN en estos productos antiguos es poco fiable o no existe).
 */
export async function getShopifyCatalogBySku(env: Env): Promise<Map<string, CatalogVariant>> {
  const map = new Map<string, CatalogVariant>();
  let cursor: string | null = null;

  do {
    const data: ProductsPage = await adminQuery<ProductsPage>(env, CATALOG_QUERY, {cursor});

    for (const product of data.products.nodes) {
      for (const variant of product.variants.nodes) {
        const sku = variant.sku?.trim();
        if (!sku) continue;
        map.set(sku, {
          productId: product.id,
          variantId: variant.id,
          inventoryItemId: variant.inventoryItem.id,
          sku,
          title: product.title,
          vendor: product.vendor,
          status: product.status,
          price: Number(variant.price),
          inventoryQuantity: variant.inventoryQuantity ?? 0,
          barcode: variant.barcode?.trim() ?? '',
        });
      }
    }

    cursor = data.products.pageInfo.hasNextPage ? data.products.pageInfo.endCursor : null;
  } while (cursor);

  return map;
}

/** Ubicación (sucursal) donde se ajusta el stock. Asume una sola sucursal
 * activa — si en el futuro hay varias, habría que dejar elegir cuál. */
export async function getPrimaryLocationId(env: Env): Promise<string> {
  const data = await adminQuery<{locations: {nodes: Array<{id: string; name: string}>}}>(
    env,
    `query PrimaryLocation { locations(first: 1) { nodes { id name } } }`,
  );
  const location = data.locations.nodes[0];
  if (!location) {
    throw new Error('No se encontró ninguna ubicación/sucursal en Shopify.');
  }
  return location.id;
}

/** IDs de todas las colecciones (manuales o automáticas) a las que
 * pertenece un producto ahora mismo — para poder quitarlo de todas (y
 * recordar de cuáles, para devolverlo luego) cuando pasa a ser una
 * "variante" oculta de un listado combinado (ver combinedListings.server.ts). */
export async function getProductCollectionIds(env: Env, productId: string): Promise<string[]> {
  const result = await adminQuery<{product: {collections: {nodes: Array<{id: string}>}} | null}>(
    env,
    `query ProductCollections($id: ID!) {
      product(id: $id) { collections(first: 50) { nodes { id } } }
    }`,
    {id: productId},
  );
  return result.product?.collections.nodes.map((c) => c.id) ?? [];
}

/** Mete un producto en las mismas colecciones que otro — se usa para que la
 * "portada" de un listado combinado (ver combinedListings.server.ts)
 * aparezca en la misma categoría que el primer cable real del grupo.
 * (A diferencia de collectionRemoveProducts, collectionAddProducts no
 * devuelve un job — aplica en el momento.) */
export async function addProductToCollections(env: Env, productId: string, collectionIds: string[]): Promise<void> {
  for (const collectionId of collectionIds) {
    try {
      await adminQuery(
        env,
        `mutation($id: ID!, $productIds: [ID!]!) {
          collectionAddProducts(id: $id, productIds: $productIds) { userErrors { message } }
        }`,
        {id: collectionId, productIds: [productId]},
      );
    } catch (error) {
      console.error('[addProductToCollections]', collectionId, productId, error);
    }
  }
}

/** Copia las fotos de un producto a otro — se usa para que la "portada" de
 * un listado combinado (ver combinedListings.server.ts) enseñe las fotos
 * del primer producto real del grupo, aunque sea un producto aparte sin
 * ninguna foto propia. Borra las fotos que la portada tuviera antes (si
 * las hubiera) para no ir acumulando duplicados cada vez que se sincroniza. */
export async function syncProductImagesFrom(env: Env, targetProductId: string, sourceProductId: string): Promise<void> {
  const source = await adminQuery<{product: {images: {nodes: Array<{url: string}>}} | null}>(
    env,
    `query($id: ID!) { product(id: $id) { images(first: 10) { nodes { url } } } }`,
    {id: sourceProductId},
  );
  const urls = source.product?.images.nodes.map((n) => n.url) ?? [];
  if (urls.length === 0) return;

  const existing = await adminQuery<{product: {media: {nodes: Array<{id: string}>}} | null}>(
    env,
    `query($id: ID!) { product(id: $id) { media(first: 20) { nodes { id } } } }`,
    {id: targetProductId},
  );
  const existingIds = existing.product?.media.nodes.map((n) => n.id) ?? [];
  if (existingIds.length > 0) {
    await adminQuery(
      env,
      `mutation($productId: ID!, $mediaIds: [ID!]!) {
        productDeleteMedia(productId: $productId, mediaIds: $mediaIds) { deletedMediaIds }
      }`,
      {productId: targetProductId, mediaIds: existingIds},
    ).catch((error) => console.error('[syncProductImagesFrom] delete old media', targetProductId, error));
  }

  await adminQuery(
    env,
    `mutation($productId: ID!, $media: [CreateMediaInput!]!) {
      productCreateMedia(productId: $productId, media: $media) { mediaUserErrors { message } }
    }`,
    {productId: targetProductId, media: urls.map((url) => ({originalSource: url, mediaContentType: 'IMAGE'}))},
  );
}

async function getDefaultVariantId(env: Env, productId: string): Promise<string | null> {
  const result = await adminQuery<{product: {variants: {nodes: Array<{id: string}>}} | null}>(
    env,
    `query($id: ID!) { product(id: $id) { variants(first: 1) { nodes { id } } } }`,
    {id: productId},
  );
  return result.product?.variants.nodes[0]?.id ?? null;
}

/** Copia el precio de un producto a otro — mismo motivo que
 * syncProductImagesFrom: la "portada" de un listado combinado enseña el
 * precio del primer producto real del grupo, para que la tarjeta en la
 * categoría no salga a 0€. */
export async function syncProductPriceFrom(env: Env, targetProductId: string, sourceProductId: string): Promise<void> {
  const source = await adminQuery<{product: {variants: {nodes: Array<{price: string}>}} | null}>(
    env,
    `query($id: ID!) { product(id: $id) { variants(first: 1) { nodes { price } } } }`,
    {id: sourceProductId},
  );
  const price = source.product?.variants.nodes[0]?.price;
  if (!price) return;

  const variantId = await getDefaultVariantId(env, targetProductId);
  if (!variantId) return;

  await adminQuery(
    env,
    `mutation($productId: ID!, $variants: [ProductVariantsBulkInput!]!) {
      productVariantsBulkUpdate(productId: $productId, variants: $variants) { userErrors { message } }
    }`,
    {productId: targetProductId, variants: [{id: variantId, price}]},
  );
}

/** Crea el producto "portada" de un listado combinado (ver
 * combinedListings.server.ts): un producto normal, activo y publicado en
 * todos los canales, sin inventario rastreado (nunca se vende de verdad —
 * su ficha redirige sola al primer producto del grupo, ver
 * products.$handle.tsx) y sin fotos ni precio propios todavía — se
 * rellenan solos (ver syncProductImagesFrom/syncProductPriceFrom) en
 * cuanto se añade el primer producto real al grupo. */
export async function createCoverProduct(env: Env, title: string, vendor: string, badgeTag: string): Promise<{productId: string; handle: string}> {
  const created = await adminQuery<{
    productCreate: {
      product: {id: string; handle: string; variants: {nodes: Array<{id: string}>}} | null;
      userErrors: Array<{message: string}>;
    };
  }>(
    env,
    `mutation($input: ProductInput!) {
      productCreate(input: $input) {
        product { id handle variants(first: 1) { nodes { id } } }
        userErrors { field message }
      }
    }`,
    {input: {title, vendor, status: 'ACTIVE', tags: [COVER_PRODUCT_TAG, badgeTag]}},
  );
  const userErrors = created.productCreate.userErrors;
  if (userErrors.length > 0 || !created.productCreate.product) {
    throw new Error(`productCreate: ${userErrors.map((e) => e.message).join(', ') || 'sin producto devuelto'}`);
  }
  const product = created.productCreate.product;
  const variantId = product.variants.nodes[0]?.id;

  if (variantId) {
    await adminQuery(
      env,
      `mutation($productId: ID!, $variants: [ProductVariantsBulkInput!]!) {
        productVariantsBulkUpdate(productId: $productId, variants: $variants) { userErrors { message } }
      }`,
      {productId: product.id, variants: [{id: variantId, inventoryItem: {tracked: false}}]},
    ).catch((error) => console.error('[createCoverProduct] disable inventory tracking', error));
  }

  try {
    const publicationIds = await getAllPublicationIds(env);
    await adminQuery(
      env,
      `mutation($id: ID!, $input: [PublicationInput!]!) {
        publishablePublish(id: $id, input: $input) { userErrors { field message } }
      }`,
      {id: product.id, input: publicationIds.map((publicationId) => ({publicationId}))},
    );
  } catch (error) {
    console.error('[createCoverProduct] publish', product.id, error);
  }

  return {productId: product.id, handle: product.handle};
}

/** Pasa productos a borrador (p.ej. porque un proveedor los ha
 * descatalogado de su feed) — uno a uno, la Admin API no tiene una
 * mutación de productUpdate en lote. */
export async function draftProducts(env: Env, productIds: string[]): Promise<{applied: number; errors: string[]}> {
  const errors: string[] = [];
  let applied = 0;

  for (const id of productIds) {
    try {
      const result = await adminQuery<{productUpdate: {userErrors: Array<{message: string}>}}>(
        env,
        `mutation($input: ProductInput!) { productUpdate(input: $input) { userErrors { field message } } }`,
        {input: {id, status: 'DRAFT'}},
      );
      if (result.productUpdate.userErrors.length) {
        errors.push(`${id}: ${result.productUpdate.userErrors.map((e) => e.message).join(', ')}`);
      } else {
        applied++;
      }
    } catch (error) {
      errors.push(`${id}: ${error instanceof Error ? error.message : 'Error desconocido.'}`);
    }
  }

  return {applied, errors};
}

export type StockChangeInput = {inventoryItemId: string; quantity: number};
// compareAtPrice solo se manda cuando se pide explícitamente marcar el
// cambio como oferta (precio anterior tachado) — si se omite no se toca.
export type PriceChangeInput = {productId: string; variantId: string; price: number; compareAtPrice?: number};

function chunk<T>(items: T[], size: number): T[][] {
  const chunks: T[][] = [];
  for (let i = 0; i < items.length; i += size) chunks.push(items.slice(i, i + size));
  return chunks;
}

/** Ajusta el stock "disponible" de varios variantes de una sola vez
 * (hasta 100 por llamada, Shopify no deja más). */
export async function applyStockChanges(
  env: Env,
  locationId: string,
  changes: StockChangeInput[],
): Promise<{applied: number; errors: string[]}> {
  if (changes.length === 0) return {applied: 0, errors: []};
  const errors: string[] = [];
  let applied = 0;

  for (const batch of chunk(changes, 100)) {
    const data = await adminQuery<{
      inventorySetQuantities: {
        userErrors: Array<{field: string[]; message: string}>;
      };
    }>(
      env,
      `mutation SetQuantities($input: InventorySetQuantitiesInput!) {
        inventorySetQuantities(input: $input) {
          userErrors { field message }
        }
      }`,
      {
        input: {
          name: 'available',
          reason: 'correction',
          ignoreCompareQuantity: true,
          quantities: batch.map((c) => ({
            inventoryItemId: c.inventoryItemId,
            locationId,
            quantity: c.quantity,
          })),
        },
      },
    );

    const userErrors = data.inventorySetQuantities.userErrors;
    if (userErrors.length > 0) {
      errors.push(...userErrors.map((e) => e.message));
    } else {
      applied += batch.length;
    }
  }

  return {applied, errors};
}

/** Actualiza el precio de venta variante a variante (la mutation de Shopify
 * va por producto, no admite mezclar productos distintos en una llamada). */
export async function applyPriceChanges(
  env: Env,
  changes: PriceChangeInput[],
): Promise<{applied: number; errors: string[]}> {
  const errors: string[] = [];
  let applied = 0;

  for (const change of changes) {
    // Segunda barrera además del filtro en buildSyncSummary: nunca se
    // escribe un precio a 0€ o negativo en la tienda real, pase lo que
    // pase antes en la cadena.
    if (!Number.isFinite(change.price) || change.price < 0.01) {
      errors.push(`${change.variantId}: precio inválido (${change.price}), no se aplica.`);
      continue;
    }
    try {
      const data = await adminQuery<{
        productVariantsBulkUpdate: {
          userErrors: Array<{field: string[]; message: string}>;
        };
      }>(
        env,
        `mutation UpdatePrice($productId: ID!, $variants: [ProductVariantsBulkInput!]!) {
          productVariantsBulkUpdate(productId: $productId, variants: $variants) {
            userErrors { field message }
          }
        }`,
        {
          productId: change.productId,
          variants: [{
            id: change.variantId,
            price: change.price.toFixed(2),
            ...(change.compareAtPrice != null ? {compareAtPrice: change.compareAtPrice.toFixed(2)} : {}),
          }],
        },
      );

      const userErrors = data.productVariantsBulkUpdate.userErrors;
      if (userErrors.length > 0) {
        errors.push(`${change.variantId}: ${userErrors.map((e) => e.message).join(', ')}`);
      } else {
        applied++;
      }
    } catch (error) {
      errors.push(`${change.variantId}: ${error instanceof Error ? error.message : 'error desconocido'}`);
    }
  }

  return {applied, errors};
}

/** Busca una colección (custom collection) por título exacto o la crea si
 * no existe. Usar un solo Map como caché entre llamadas de un mismo lote
 * evita repetir la búsqueda por cada producto de la misma categoría. */
export async function getOrCreateCollection(
  env: Env,
  title: string,
  cache: Map<string, string>,
): Promise<string> {
  const cached = cache.get(title);
  if (cached) return cached;

  const found = await adminQuery<{collections: {nodes: Array<{id: string; title: string}>}}>(
    env,
    `query FindCollection($query: String!) {
      collections(first: 5, query: $query) { nodes { id title } }
    }`,
    {query: `title:'${title.replace(/'/g, "\\'")}'`},
  );
  const exact = found.collections.nodes.find((c) => c.title.toLowerCase() === title.toLowerCase());
  if (exact) {
    cache.set(title, exact.id);
    return exact.id;
  }

  const created = await adminQuery<{
    collectionCreate: {collection: {id: string} | null; userErrors: Array<{field: string[]; message: string}>};
  }>(
    env,
    `mutation CreateCollection($input: CollectionInput!) {
      collectionCreate(input: $input) {
        collection { id }
        userErrors { field message }
      }
    }`,
    {input: {title}},
  );
  const userErrors = created.collectionCreate.userErrors;
  if (userErrors.length > 0 || !created.collectionCreate.collection) {
    throw new Error(`No se pudo crear la colección "${title}": ${userErrors.map((e) => e.message).join(', ')}`);
  }
  const id = created.collectionCreate.collection.id;

  // Igual que con los productos: sin publicarla explícitamente en el
  // canal, la colección existe pero no aparece nunca en la tienda aunque
  // tenga productos activos dentro.
  try {
    const publicationIds = await getAllPublicationIds(env);
    await adminQuery(
      env,
      `mutation Publish($id: ID!, $input: [PublicationInput!]!) {
        publishablePublish(id: $id, input: $input) { userErrors { field message } }
      }`,
      {id, input: publicationIds.map((publicationId) => ({publicationId}))},
    );
  } catch (error) {
    console.error('[getOrCreateCollection] publish', id, error);
  }

  cache.set(title, id);
  return id;
}

export type NewProductInput = {
  title: string;
  descriptionHtml: string;
  vendor: string;
  barcode: string;
  sku: string;
  price: number;
  stock: number;
  images: string[];
  collectionIds: string[];
  productType: string;
  /** GID de la categoría oficial de la taxonomía de Shopify, o null si
   * ninguna encaja lo bastante bien como para forzarla. */
  taxonomyCategoryId: string | null;
};

/** "Online Store" — el canal de ventas que sirve victorso.es (Hydrogen usa
 * el mismo storefront que este canal, no uno aparte). Sin publicar el
 * producto aquí explícitamente se queda invisible aunque esté Activo — es
 * justo el bug que hizo que los primeros 15 de prueba no aparecieran.
 *
 * OJO: el canal "Hydrogen" (el que de verdad lee el storefront custom, no
 * "Online Store") NO aparece en `publications(first: N)` para esta app,
 * aunque exista y sea imprescindible — sin publicar ahí también, un
 * producto puede estar "Activo" y publicado en "Online Store" y aun así
 * no salir en la tienda real. Como no es descubrible vía esa query, se
 * saca del propio catálogo: cualquier producto ya bien configurado
 * (los que vinieron con la tienda) tiene ese canal en su
 * resourcePublications. */
let cachedPublicationIds: string[] | null = null;

async function getAllPublicationIds(env: Env): Promise<string[]> {
  if (cachedPublicationIds) return cachedPublicationIds;

  const [fromList, fromProduct] = await Promise.all([
    adminQuery<{publications: {nodes: Array<{id: string; name: string}>}}>(
      env,
      `query { publications(first: 20) { nodes { id name } } }`,
    ),
    adminQuery<{
      products: {nodes: Array<{resourcePublications: {nodes: Array<{publication: {id: string}}>}}>};
    }>(
      env,
      `query { products(first: 1, query: "status:active") { nodes { resourcePublications(first: 20) { nodes { publication { id } } } } } }`,
    ),
  ]);

  const ids = new Set<string>(fromList.publications.nodes.map((p) => p.id));
  const referenceProduct = fromProduct.products.nodes[0];
  if (referenceProduct) {
    for (const {publication} of referenceProduct.resourcePublications.nodes) {
      ids.add(publication.id);
    }
  }

  if (ids.size === 0) throw new Error('No se encontró ningún canal de publicación.');
  cachedPublicationIds = [...ids];
  return cachedPublicationIds;
}

/**
 * Crea un producto nuevo en Shopify a partir de un producto de StelOrder
 * que no existía todavía en el catálogo (a diferencia de applyStockChanges
 * / applyPriceChanges, que solo tocan productos ya existentes). Se crea en
 * borrador (DRAFT) a propósito — la primera carga masiva desde un ERP
 * nuevo puede traer nombres/imágenes/precios raros, y es mejor que alguien
 * los revise en el panel de Shopify antes de que se vean en la tienda real.
 */
export async function createShopifyProduct(
  env: Env,
  input: NewProductInput,
): Promise<{productId: string; variantId: string; inventoryItemId: string}> {
  const created = await adminQuery<{
    productCreate: {
      product: {
        id: string;
        variants: {nodes: Array<{id: string; inventoryItem: {id: string}}>};
      } | null;
      userErrors: Array<{field: string[]; message: string}>;
    };
  }>(
    env,
    `mutation CreateProduct($input: ProductInput!) {
      productCreate(input: $input) {
        product {
          id
          variants(first: 1) { nodes { id inventoryItem { id } } }
        }
        userErrors { field message }
      }
    }`,
    {
      input: {
        title: input.title,
        descriptionHtml: input.descriptionHtml,
        vendor: input.vendor,
        productType: input.productType,
        ...(input.taxonomyCategoryId ? {category: input.taxonomyCategoryId} : {}),
        status: 'DRAFT',
        collectionsToJoin: input.collectionIds,
      },
    },
  );

  const userErrors = created.productCreate.userErrors;
  if (userErrors.length > 0 || !created.productCreate.product) {
    throw new Error(`productCreate: ${userErrors.map((e) => e.message).join(', ') || 'sin producto devuelto'}`);
  }

  const product = created.productCreate.product;
  const defaultVariant = product.variants.nodes[0];
  if (!defaultVariant) {
    throw new Error('productCreate no devolvió la variante por defecto.');
  }

  const updated = await adminQuery<{
    productVariantsBulkUpdate: {
      productVariants: Array<{id: string; inventoryItem: {id: string}}>;
      userErrors: Array<{field: string[]; message: string}>;
    };
  }>(
    env,
    `mutation UpdateDefaultVariant($productId: ID!, $variants: [ProductVariantsBulkInput!]!) {
      productVariantsBulkUpdate(productId: $productId, variants: $variants) {
        productVariants { id inventoryItem { id } }
        userErrors { field message }
      }
    }`,
    {
      productId: product.id,
      variants: [
        {
          id: defaultVariant.id,
          price: input.price.toFixed(2),
          barcode: input.barcode,
          inventoryItem: {sku: input.sku, tracked: true},
        },
      ],
    },
  );
  const variantErrors = updated.productVariantsBulkUpdate.userErrors;
  if (variantErrors.length > 0) {
    throw new Error(`productVariantsBulkUpdate: ${variantErrors.map((e) => e.message).join(', ')}`);
  }
  const variant = updated.productVariantsBulkUpdate.productVariants[0] ?? defaultVariant;

  if (input.images.length > 0) {
    try {
      await adminQuery(
        env,
        `mutation CreateMedia($productId: ID!, $media: [CreateMediaInput!]!) {
          productCreateMedia(productId: $productId, media: $media) {
            mediaUserErrors { field message }
          }
        }`,
        {
          productId: product.id,
          media: input.images.slice(0, 5).map((url) => ({
            originalSource: url,
            mediaContentType: 'IMAGE',
          })),
        },
      );
    } catch (error) {
      // No bloquea la creación del producto — se puede subir la imagen a
      // mano luego, no merece la pena tirar todo el lote por esto.
      console.error('[createShopifyProduct] media', product.id, error);
    }
  }

  // Publicar en el canal ahora (aunque el producto esté en borrador) para
  // que, en cuanto alguien lo pase a Activo desde el panel, aparezca en la
  // tienda al momento sin tener que acordarse de este paso aparte.
  try {
    const publicationIds = await getAllPublicationIds(env);
    const publishResult = await adminQuery<{
      publishablePublish: {userErrors: Array<{field: string[]; message: string}>};
    }>(
      env,
      `mutation Publish($id: ID!, $input: [PublicationInput!]!) {
        publishablePublish(id: $id, input: $input) {
          userErrors { field message }
        }
      }`,
      {id: product.id, input: publicationIds.map((publicationId) => ({publicationId}))},
    );
    const publishErrors = publishResult.publishablePublish.userErrors;
    if (publishErrors.length > 0) {
      console.error('[createShopifyProduct] publish', product.id, publishErrors);
    }
  } catch (error) {
    // Tampoco bloquea la creación — sin esto el producto simplemente no
    // aparece hasta que alguien lo publique a mano desde Shopify.
    console.error('[createShopifyProduct] publish', product.id, error);
  }

  return {productId: product.id, variantId: variant.id, inventoryItemId: variant.inventoryItem.id};
}
