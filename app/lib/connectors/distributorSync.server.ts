import type {HydrogenContext} from '@shopify/hydrogen';
import {getSelection, type DistributorProduct} from '~/lib/connectors/distributorFeed.server';
import {
  classifyDistributorProducts,
  getDistributorCategories,
  type DistributorCategory,
} from '~/lib/connectors/distributorCategories.server';
import {getAIProductDescription} from '~/lib/connectors/productDescriptionAI.server';
import {normalizeVendorName} from '~/lib/brands';
import {buildProductDescriptionHtml} from '~/lib/productDescriptionTemplate';
import {
  applyStockChanges,
  createShopifyProduct,
  getPrimaryLocationId,
  getShopifyCatalogByBarcode,
  type CatalogVariant,
} from '~/lib/shopifyProducts.server';

export type DistributorSyncSummary = {
  supplierId: string;
  totalSelected: number;
  toCreate: Array<{product: DistributorProduct; category: DistributorCategory}>;
  toUpdateStock: Array<{product: DistributorProduct; catalogVariant: CatalogVariant; stockFrom: number; stockTo: number}>;
  toUpdatePrice: Array<{product: DistributorProduct; catalogVariant: CatalogVariant; priceFrom: number; priceTo: number}>;
  unchanged: number;
};

// Comparación de precios en céntimos — dos floats que en la práctica son el
// mismo precio pueden diferir en la última cifra decimal por redondeos del
// propio feed del distribuidor, y eso no debe marcarse como "cambio".
function pricesDiffer(a: number, b: number): boolean {
  return Math.abs(a - b) >= 0.01;
}

/**
 * Igual que buildStelOrderSyncSummary pero para los productos marcados a
 * mano en /admin-interno/distribuidores (ver distributorFeed.server.ts) —
 * solo lee, no escribe nada en Shopify. El cruce es siempre por EAN.
 */
export async function buildDistributorSyncSummary(
  env: Env,
  supplierId: string,
  allProducts: DistributorProduct[],
  // Necesario para clasificar por categoría (lee el menú "Categorías" de
  // Shopify — ver getDistributorCategories). Puede omitirse solo cuando
  // skipCategoryClassification es true.
  storefront: HydrogenContext['storefront'] | null,
  // La vigilancia de precio automática (ver api.sync-trigger.tsx) solo
  // necesita toUpdatePrice — pasar esto a true evita clasificar por IA los
  // "toCreate" (coste y tiempo de más, dos veces al día, para una lista que
  // esa llamada ni mira). El botón "Comparar con Shopify" del panel sí lo
  // necesita, así que por defecto se sigue clasificando como siempre.
  {skipCategoryClassification = false}: {skipCategoryClassification?: boolean} = {},
): Promise<DistributorSyncSummary> {
  const [selection, catalog] = await Promise.all([
    getSelection(env, supplierId),
    getShopifyCatalogByBarcode(env),
  ]);

  const selectedEans = new Set(selection?.selectedEans ?? []);
  const selected = allProducts.filter((p) => selectedEans.has(p.ean));

  const toCreateRaw: DistributorProduct[] = [];
  const toUpdateStock: DistributorSyncSummary['toUpdateStock'] = [];
  const toUpdatePrice: DistributorSyncSummary['toUpdatePrice'] = [];
  let unchanged = 0;

  for (const product of selected) {
    const catalogVariant = catalog.get(product.ean);
    if (!catalogVariant) {
      toCreateRaw.push(product);
      continue;
    }
    const stockChanged = catalogVariant.inventoryQuantity !== product.stock;
    const priceChanged = pricesDiffer(catalogVariant.price, product.price);
    if (stockChanged) {
      toUpdateStock.push({
        product,
        catalogVariant,
        stockFrom: catalogVariant.inventoryQuantity,
        stockTo: product.stock,
      });
    }
    if (priceChanged) {
      toUpdatePrice.push({
        product,
        catalogVariant,
        priceFrom: catalogVariant.price,
        priceTo: product.price,
      });
    }
    if (!stockChanged && !priceChanged) unchanged++;
  }

  let categorized = new Map<string, DistributorCategory>();
  if (!skipCategoryClassification && toCreateRaw.length > 0) {
    if (!storefront) throw new Error('Falta "storefront" para clasificar por categoría.');
    const categories = await getDistributorCategories(storefront);
    categorized = await classifyDistributorProducts(env, toCreateRaw, categories);
  }
  const toCreate = toCreateRaw.map((product) => ({
    product,
    category: categorized.get(product.ean) ?? 'Otros',
  }));

  return {supplierId, totalSelected: selected.length, toCreate, toUpdateStock, toUpdatePrice, unchanged};
}

// Igual límite que StelOrder: crear todo de golpe se pasaría del tiempo
// máximo de un request en Oxygen.
export const DISTRIBUTOR_CREATE_BATCH_SIZE = 15;

export type ApplyDistributorCreationsResult = {
  created: number;
  errors: Array<{name: string; message: string}>;
};

// Solo se usa en el caso límite de que la IA no esté disponible (sin
// ANTHROPIC_API_KEY) Y el distribuidor no mande ninguna descripción propia
// — getAIProductDescription ya cubre el resto de casos envolviendo con la
// misma plantilla (ver productDescriptionTemplate.ts), así que este
// también la usa en vez de un <p> suelto.
function descriptionToHtml(description: string): string {
  return buildProductDescriptionHtml({intro: description, features: [], specs: [], videos: []});
}

/** Crea en Shopify hasta DISTRIBUTOR_CREATE_BATCH_SIZE productos de la
 * lista "toCreate" que devuelve buildDistributorSyncSummary. Se crean en
 * borrador (igual que StelOrder) para que alguien los revise antes de que
 * se vean en la tienda real. */
export async function applyDistributorCreations(
  env: Env,
  items: Array<{product: DistributorProduct; category: DistributorCategory}>,
): Promise<ApplyDistributorCreationsResult> {
  const batch = items.slice(0, DISTRIBUTOR_CREATE_BATCH_SIZE);
  const errors: ApplyDistributorCreationsResult['errors'] = [];
  let created = 0;

  if (batch.length === 0) return {created, errors};

  const locationId = await getPrimaryLocationId(env);

  for (const {product, category} of batch) {
    try {
      // "category" ya no decide la colección — solo se usa como contexto
      // para que la IA escriba mejor la descripción (ver más abajo).
      // Víctor categoriza siempre a mano en Shopify después de crear el
      // producto (ver CATEGORIAS.md).
      const collectionIds: string[] = [];
      const vendor = normalizeVendorName(product.brand || 'Victor So Professional');

      // Antes se usaba el texto del distribuidor tal cual (a veces muy
      // escueto, a veces en catalán/inglés) — ahora pasa por la misma IA
      // que StelOrder (ver productDescriptionAI.server.ts), cacheada por
      // EAN para no regenerarla si este lote falla a medias y se repite.
      const {html: aiDescription} = await getAIProductDescription(env, product.ean, {
        title: product.title,
        vendor,
        category,
        originalText: product.description || null,
      });

      const result = await createShopifyProduct(env, {
        title: product.title,
        descriptionHtml: aiDescription || descriptionToHtml(product.description || product.title),
        vendor,
        barcode: product.ean,
        sku: product.sku,
        price: product.price,
        stock: product.stock,
        images: product.imageUrl ? [product.imageUrl] : [],
        collectionIds,
        productType: '',
        taxonomyCategoryId: null,
      });

      if (product.stock > 0) {
        await applyStockChanges(env, locationId, [
          {inventoryItemId: result.inventoryItemId, quantity: product.stock},
        ]);
      }

      created++;
    } catch (error) {
      errors.push({
        name: product.title,
        message: error instanceof Error ? error.message : 'Error desconocido.',
      });
    }
  }

  return {created, errors};
}
