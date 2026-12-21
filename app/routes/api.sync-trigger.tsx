import type {Route} from './+types/api.sync-trigger';
import {fetchWalkasseFeed} from '~/lib/connectors/walkasse.server';
import {buildSyncSummary, summaryToRunDetails, walkasseToSupplierRows} from '~/lib/connectors/sync.server';
import {listSuppliers, logSyncRun, resolveFeedUrl} from '~/lib/connectors/suppliers.server';
import {applyStockChanges, getPrimaryLocationId, getShopifyCatalogByBarcode} from '~/lib/shopifyProducts.server';
import {applyStelOrderCreations, buildStelOrderSyncSummary} from '~/lib/connectors/stelorderSync.server';
import {buildStelOrderSkuSyncSummary, skuSyncSummaryToRunDetails} from '~/lib/connectors/stelorderSkuSync.server';
import {getDistributorProducts} from '~/lib/connectors/distributorFeed.server';
import {buildDistributorSyncSummary} from '~/lib/connectors/distributorSync.server';
import {safeCompare} from '~/lib/safeCompare.server';
import {sendSyncFailureEmail, sendPriceChangesPendingEmail, sendDistributorPriceWatchEmail} from '~/lib/email.server';
import {
  applyPriceWatchDecisions,
  decidePriceWatchNotifications,
  listPriceWatchStates,
} from '~/lib/priceWatchState.server';

// Los dos distribuidores que solo hablan FTP (ver scripts/supplier-feeds/,
// corren en el runner self-hosted con IP fija de Oracle) — a diferencia de
// StelOrder/Walkasse arriba, aquí NUNCA se aplica nada solo, ni precio ni
// stock: Víctor pidió explícitamente que esto sea solo un aviso, la
// aplicación real sigue siendo siempre a mano desde /admin-interno/distribuidores.
const DISTRIBUTOR_PRICE_WATCH_SUPPLIERS = [
  {id: 'zentralmedia', name: 'Zentralmedia'},
  {id: 'midwich', name: 'Midwich'},
  {id: 'algamiberica', name: 'Algam Ibérica'},
];

/**
 * StelOrder no tiene "supplier" en Firestore (no es un feed por URL como
 * Walkasse) — se activa automáticamente si hay STELORDER_API_KEY. Actualiza
 * stock de lo que ya existe, y CREA en Shopify (siempre en borrador) lo que
 * Victor haya marcado "web" en StelOrder desde la última vez — así no hace
 * falta entrar al panel cada vez que marca algo nuevo. Solo se limita a
 * STELORDER_CREATE_BATCH_SIZE por ejecución (igual que el botón manual del
 * panel), para no pasarse del límite de tiempo de un request; si marca más
 * de las que caben en una pasada, el resto se crean en la siguiente.
 */
async function runStelOrderAutoSync(env: Env) {
  const summary = await buildStelOrderSyncSummary(env);
  const locationId = await getPrimaryLocationId(env);
  const changes = summary.toUpdateStock.map((r) => ({
    inventoryItemId: r.catalogVariant.inventoryItemId,
    quantity: r.stockTo,
  }));
  const stockResult = await applyStockChanges(env, locationId, changes);
  const creationResult = await applyStelOrderCreations(env, summary.toCreate);
  return {summary, stockResult, creationResult};
}

/**
 * Endpoint pensado para que lo llame un cron EXTERNO (Oxygen no soporta
 * cron jobs — ver el Cloudflare Worker de ejemplo que arma esto solo).
 * Nunca aplica cambios de PRECIO — se quedan siempre pendientes de que
 * alguien los confirme a mano en el panel (/admin-interno/proveedores,
 * /admin-interno/stelorder), aunque este endpoint los detecte. El stock sí
 * se aplica solo, y para StelOrder también se crean automáticamente (en
 * borrador) los productos nuevos marcados "web".
 *
 * Protegido por un secreto compartido (no por sesión de Firebase, porque
 * quien llama aquí es una máquina, no una persona con navegador).
 */
export async function action({request, context}: Route.ActionArgs) {
  const authHeader = request.headers.get('Authorization') || '';
  const expected = `Bearer ${context.env.SYNC_TRIGGER_SECRET || ''}`;
  if (!context.env.SYNC_TRIGGER_SECRET || !safeCompare(authHeader, expected)) {
    throw new Response('No autorizado', {status: 401});
  }

  const suppliers = await listSuppliers(context.env);
  const results: Array<Record<string, unknown>> = [];
  // Dominio fijo, no derivado de request.url: este endpoint es público (solo
  // protegido por el secreto) y el Host de la petición no es de fiar para
  // construir un enlace que luego se manda por email al admin.
  // TODO (migración a victorso.com): cambiar este dominio.
  const adminUrl = new URL('/admin-interno/proveedores', 'https://www.victorso.es').toString();
  const storeHandle = context.env.PUBLIC_STORE_DOMAIN.replace(/\.myshopify\.com$/, '');

  if (context.env.STELORDER_API_KEY) {
    const startedAt = new Date().toISOString();
    try {
      const {summary, stockResult, creationResult} = await runStelOrderAutoSync(context.env);
      await logSyncRun(context.env, {
        supplierId: 'stelorder',
        supplierName: 'StelOrder',
        type: 'auto-apply',
        triggeredBy: 'cron',
        startedAt,
        finishedAt: new Date().toISOString(),
        totalFeedRows: summary.totalEligible,
        matchedCount: summary.toUpdateStock.length + summary.priceChanges.length + summary.unchanged,
        changedCount: summary.toUpdateStock.length + creationResult.created,
        unmatchedCount: Math.max(0, summary.toCreate.length - creationResult.created),
        stockApplied: stockResult.applied,
        priceApplied: 0,
        pendingPriceChanges: summary.priceChanges.length,
        errors: [...stockResult.errors, ...creationResult.errors.map((e) => `${e.name}: ${e.message}`)],
      });
      results.push({
        id: 'stelorder',
        ok: true,
        stockApplied: stockResult.applied,
        created: creationResult.created,
        pendingNewProducts: Math.max(0, summary.toCreate.length - creationResult.created),
        pendingPriceChanges: summary.priceChanges.length,
        errors: [...stockResult.errors, ...creationResult.errors.map((e) => `${e.name}: ${e.message}`)],
      });
      if (summary.priceChanges.length > 0) {
        // Mismo recordatorio de 7 días con silencio automático que la
        // vigilancia de precio de distribuidores (ver priceWatchState.server.ts)
        // — sin esto, un precio que Víctor decide no tocar se repetiría en
        // el correo cada noche para siempre. Esto SOLO afecta al correo: el
        // panel (/admin-interno/proveedores) sigue mostrando siempre el
        // diff en vivo, tenga o no correo esa noche.
        const stelorderStates = await listPriceWatchStates(context.env, 'stelorder');
        const stelorderItems = summary.priceChanges.map((r) => ({
          ean: r.product.barcode,
          priceFrom: r.priceFrom,
          priceTo: r.priceTo,
        }));
        const stelorderDecisions = decidePriceWatchNotifications(stelorderItems, stelorderStates, new Date());
        const stelorderDecisionByEan = new Map(stelorderDecisions.map((d) => [d.ean, d]));
        await applyPriceWatchDecisions(context.env, 'stelorder', stelorderItems, stelorderDecisions, stelorderStates, new Date());

        const stelorderToNotify = summary.priceChanges.filter(
          (r) => stelorderDecisionByEan.get(r.product.barcode)?.action !== 'silence',
        );
        if (stelorderToNotify.length > 0) {
          await sendPriceChangesPendingEmail(context.env, {
            supplierName: 'StelOrder',
            storeHandle,
            rows: stelorderToNotify.map((r) => ({
              title: r.catalogVariant.title || r.product.name,
              productId: r.catalogVariant.productId,
              priceFrom: r.priceFrom,
              priceTo: r.priceTo,
            })),
            adminUrl,
          }).catch((e) => console.error('[api/sync-trigger] stelorder price-pending email', e));
        }
      }
    } catch (error) {
      const message = error instanceof Error ? error.message : 'Error desconocido.';
      console.error('[api/sync-trigger] stelorder', error);
      results.push({id: 'stelorder', ok: false, error: message});
      await sendSyncFailureEmail(context.env, {supplierName: 'StelOrder', error: message}).catch((e) =>
        console.error('[api/sync-trigger] stelorder failure email', e),
      );
    }
  }

  // Productos migrados de LiveCommerce (cruce por SKU = full-reference de
  // StelOrder, no por EAN) — ver stelorderSkuSync.server.ts. Solo stock,
  // nunca precio.
  if (context.env.STELORDER_API_KEY) {
    const startedAt = new Date().toISOString();
    try {
      const summary = await buildStelOrderSkuSyncSummary(context.env);
      const locationId = await getPrimaryLocationId(context.env);
      const changes = summary.rows
        .filter((r) => r.status === 'matched' && r.stockChange)
        .map((r) => {
          const row = r as Extract<typeof r, {status: 'matched'}>;
          return {inventoryItemId: row.inventoryItemId, quantity: row.stockChange!.to};
        });
      const stockResult = await applyStockChanges(context.env, locationId, changes);

      await logSyncRun(context.env, {
        supplierId: 'stelorder-sku',
        supplierName: 'StelOrder (por SKU)',
        type: 'auto-apply',
        triggeredBy: 'cron',
        startedAt,
        finishedAt: new Date().toISOString(),
        totalFeedRows: summary.totalShopifySkus,
        matchedCount: summary.matchedCount,
        changedCount: summary.stockChangedCount,
        unmatchedCount: summary.unmatchedCount,
        stockApplied: stockResult.applied,
        priceApplied: 0,
        pendingPriceChanges: summary.pendingPriceChanges,
        errors: stockResult.errors,
        details: skuSyncSummaryToRunDetails(summary),
      });
      results.push({
        id: 'stelorder-sku',
        ok: true,
        stockApplied: stockResult.applied,
        pendingPriceChanges: summary.pendingPriceChanges,
        errors: stockResult.errors,
      });
      if (summary.pendingPriceChanges > 0) {
        // Mismo recordatorio de 7 días que StelOrder y la vigilancia de
        // distribuidores — ver comentario en el bloque de StelOrder más
        // arriba. Aquí no hay EAN (cruce por SKU), se usa el SKU como clave.
        const skuPriceRows = (summary.rows.filter((r) => r.status === 'matched' && r.priceChange) as Array<
          Extract<(typeof summary.rows)[number], {status: 'matched'}>
        >);
        const skuStates = await listPriceWatchStates(context.env, 'stelorder-sku');
        const skuItems = skuPriceRows.map((r) => ({ean: r.sku, priceFrom: r.priceChange!.from, priceTo: r.priceChange!.to}));
        const skuDecisions = decidePriceWatchNotifications(skuItems, skuStates, new Date());
        const skuDecisionBySku = new Map(skuDecisions.map((d) => [d.ean, d]));
        await applyPriceWatchDecisions(context.env, 'stelorder-sku', skuItems, skuDecisions, skuStates, new Date());

        const skuToNotify = skuPriceRows.filter((r) => skuDecisionBySku.get(r.sku)?.action !== 'silence');
        if (skuToNotify.length > 0) {
          await sendPriceChangesPendingEmail(context.env, {
            supplierName: 'StelOrder (por SKU)',
            storeHandle,
            rows: skuToNotify.map((r) => ({
              title: r.title,
              productId: r.productId,
              priceFrom: r.priceChange!.from,
              priceTo: r.priceChange!.to,
            })),
            adminUrl,
          }).catch((e) => console.error('[api/sync-trigger] stelorder-sku price-pending email', e));
        }
      }
    } catch (error) {
      const message = error instanceof Error ? error.message : 'Error desconocido.';
      console.error('[api/sync-trigger] stelorder-sku', error);
      results.push({id: 'stelorder-sku', ok: false, error: message});
      await sendSyncFailureEmail(context.env, {supplierName: 'StelOrder (por SKU)', error: message}).catch((e) =>
        console.error('[api/sync-trigger] stelorder-sku failure email', e),
      );
    }
  }

  const distributorAdminUrl = new URL('/admin-interno/distribuidores', 'https://www.victorso.es').toString();
  for (const {id, name} of DISTRIBUTOR_PRICE_WATCH_SUPPLIERS) {
    const startedAt = new Date().toISOString();
    try {
      const products = await getDistributorProducts(context.env, id);
      const summary = await buildDistributorSyncSummary(context.env, id, products, null, {skipCategoryClassification: true});

      // Sin esto, el aviso compararía cada noche el precio de HOY del
      // distribuidor contra el de Shopify — y si Víctor decide no tocar
      // el precio, ese mismo hueco generaría un correo idéntico cada
      // noche para siempre. decidePriceWatchNotifications compara contra
      // el precio del distribuidor la última vez que se avisó: si no ha
      // cambiado, es un recordatorio (hasta PRICE_WATCH_GRACE_DAYS días)
      // y después se silencia solo, asumiendo que ya ha decidido no
      // cambiarlo.
      const now = new Date();
      const priceWatchItems = summary.toUpdatePrice.map((r) => ({
        ean: r.product.ean,
        priceFrom: r.priceFrom,
        priceTo: r.priceTo,
      }));
      const priceWatchStates = await listPriceWatchStates(context.env, id);
      const decisions = decidePriceWatchNotifications(priceWatchItems, priceWatchStates, now);
      const decisionByEan = new Map(decisions.map((d) => [d.ean, d]));
      await applyPriceWatchDecisions(context.env, id, priceWatchItems, decisions, priceWatchStates, now);

      const toNotify = summary.toUpdatePrice.filter((r) => decisionByEan.get(r.product.ean)?.action !== 'silence');
      const increases = toNotify.filter((r) => r.priceTo > r.priceFrom);
      const decreases = toNotify.filter((r) => r.priceTo < r.priceFrom);

      await logSyncRun(context.env, {
        supplierId: id,
        supplierName: name,
        type: 'price-watch',
        triggeredBy: 'cron',
        startedAt,
        finishedAt: new Date().toISOString(),
        totalFeedRows: summary.totalSelected,
        matchedCount: summary.totalSelected - summary.toCreate.length,
        changedCount: summary.toUpdatePrice.length,
        unmatchedCount: 0,
        stockApplied: 0,
        priceApplied: 0,
        pendingPriceChanges: summary.toUpdatePrice.length,
        errors: [],
        details: {
          changed: summary.toUpdatePrice.map((r) => {
            const decision = decisionByEan.get(r.product.ean);
            return {
              ean: r.product.ean,
              title: r.catalogVariant.title || r.product.title,
              sku: r.product.sku,
              supplierRef: r.product.sku,
              stockFrom: null,
              stockTo: null,
              priceFrom: r.priceFrom,
              priceTo: r.priceTo,
              priceYesterday: decision?.action === 'notify-new' ? null : decision?.distributorPriceYesterday ?? null,
              notifyStatus: decision?.action,
            };
          }),
          unchanged: [],
          unmatched: [],
          priceWarnings: [],
          orphaned: [],
        },
      });

      results.push({
        id,
        ok: true,
        watchOnly: true,
        priceIncreases: increases.length,
        priceDecreases: decreases.length,
        silenced: summary.toUpdatePrice.length - toNotify.length,
      });

      if (toNotify.length > 0) {
        await sendDistributorPriceWatchEmail(context.env, {
          supplierName: name,
          storeHandle,
          increases: increases.map((r) => ({
            title: r.catalogVariant.title,
            productId: r.catalogVariant.productId,
            priceFrom: r.priceFrom,
            priceTo: r.priceTo,
            priceYesterday: decisionByEan.get(r.product.ean)?.distributorPriceYesterday ?? null,
            isNew: decisionByEan.get(r.product.ean)?.action === 'notify-new',
          })),
          decreases: decreases.map((r) => ({
            title: r.catalogVariant.title,
            productId: r.catalogVariant.productId,
            priceFrom: r.priceFrom,
            priceTo: r.priceTo,
            priceYesterday: decisionByEan.get(r.product.ean)?.distributorPriceYesterday ?? null,
            isNew: decisionByEan.get(r.product.ean)?.action === 'notify-new',
          })),
          adminUrl: distributorAdminUrl,
        }).catch((e) => console.error('[api/sync-trigger]', id, 'price-watch email', e));
      }
    } catch (error) {
      const message = error instanceof Error ? error.message : 'Error desconocido.';
      console.error('[api/sync-trigger] price-watch', id, error);
      results.push({id, ok: false, error: message});
      await sendSyncFailureEmail(context.env, {supplierName: name, error: message}).catch((e) =>
        console.error('[api/sync-trigger] price-watch failure email', id, e),
      );
    }
  }

  for (const {id, config} of suppliers) {
    if (!config.active) {
      results.push({id, skipped: true, reason: 'Proveedor inactivo.'});
      continue;
    }
    // Solo hay conector real para Walkasse hoy — ver connectors/walkasse.server.ts.
    if (id !== 'walkasse') {
      results.push({id, skipped: true, reason: 'Sin conector automático implementado para este proveedor.'});
      continue;
    }

    const startedAt = new Date().toISOString();
    try {
      const feedUrl = resolveFeedUrl(config);
      const [feed, catalog] = await Promise.all([
        fetchWalkasseFeed(feedUrl),
        getShopifyCatalogByBarcode(context.env),
      ]);
      const summary = buildSyncSummary(walkasseToSupplierRows(feed), catalog, ['walkasse']);
      const locationId = await getPrimaryLocationId(context.env);

      const stockChanges = summary.rows
        .filter((r) => r.status === 'matched' && r.changes.stock)
        .map((r) => {
          const row = r as Extract<typeof r, {status: 'matched'}>;
          return {inventoryItemId: row.inventoryItemId, quantity: row.changes.stock!.to};
        });
      const priceChangeRows = summary.rows.filter(
        (r) => r.status === 'matched' && r.changes.price,
      ) as Array<Extract<(typeof summary.rows)[number], {status: 'matched'}>>;
      const pendingPriceChanges = priceChangeRows.length;

      const stockResult = await applyStockChanges(context.env, locationId, stockChanges);

      await logSyncRun(context.env, {
        supplierId: id,
        supplierName: config.name,
        type: 'auto-apply',
        triggeredBy: 'cron',
        startedAt,
        finishedAt: new Date().toISOString(),
        totalFeedRows: summary.totalFeedRows,
        matchedCount: summary.matchedCount,
        changedCount: summary.changedCount,
        unmatchedCount: summary.unmatchedCount,
        stockApplied: stockResult.applied,
        priceApplied: 0,
        pendingPriceChanges,
        errors: stockResult.errors,
        details: summaryToRunDetails(summary),
      });

      results.push({
        id,
        ok: true,
        stockApplied: stockResult.applied,
        pendingPriceChanges,
        errors: stockResult.errors,
      });
      if (pendingPriceChanges > 0) {
        // Mismo recordatorio de 7 días que StelOrder — ver comentario en
        // ese bloque más arriba.
        const walkasseStates = await listPriceWatchStates(context.env, id);
        const walkasseItems = priceChangeRows.map((r) => ({
          ean: r.ean,
          priceFrom: r.changes.price!.from,
          priceTo: r.changes.price!.to,
        }));
        const walkasseDecisions = decidePriceWatchNotifications(walkasseItems, walkasseStates, new Date());
        const walkasseDecisionByEan = new Map(walkasseDecisions.map((d) => [d.ean, d]));
        await applyPriceWatchDecisions(context.env, id, walkasseItems, walkasseDecisions, walkasseStates, new Date());

        const walkasseToNotify = priceChangeRows.filter((r) => walkasseDecisionByEan.get(r.ean)?.action !== 'silence');
        if (walkasseToNotify.length > 0) {
          await sendPriceChangesPendingEmail(context.env, {
            supplierName: config.name,
            storeHandle,
            rows: walkasseToNotify.map((r) => ({
              title: r.title,
              productId: r.productId,
              priceFrom: r.changes.price!.from,
              priceTo: r.changes.price!.to,
            })),
            adminUrl,
          }).catch((e) => console.error('[api/sync-trigger]', id, 'price-pending email', e));
        }
      }
    } catch (error) {
      const message = error instanceof Error ? error.message : 'Error desconocido.';
      console.error('[api/sync-trigger]', id, error);
      results.push({id, ok: false, error: message});
      await sendSyncFailureEmail(context.env, {supplierName: config.name, error: message}).catch((e) =>
        console.error('[api/sync-trigger]', id, 'failure email', e),
      );
    }
  }

  return Response.json({results});
}
