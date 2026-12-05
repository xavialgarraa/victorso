import type {Route} from './+types/api.daily-report';
import {safeCompare} from '~/lib/safeCompare.server';
import {listLatestSyncRunPerSupplier} from '~/lib/connectors/suppliers.server';
import {listDistributorSyncHistory} from '~/lib/connectors/distributorFeed.server';
import {sendDailyHealthReportEmail, type DailyHealthItem} from '~/lib/email.server';

// Ventana de "esto se tenía que haber ejecutado esta noche". Las dos tareas
// nocturnas van a las 3:17/3:27 UTC (ver cron-worker/wrangler.toml y
// .github/workflows/sync-supplier-feeds.yml) y este informe se dispara a
// las 9:00 hora de España — de sobra margen (hasta 18h) para que una
// ejecución tardía (GitHub Actions a veces se retrasa, ver nota en el
// workflow) siga contando como "de esta noche" sin colar la de ayer.
const FRESHNESS_WINDOW_HOURS = 18;

function isRecent(iso: string | undefined): boolean {
  if (!iso) return false;
  const ageHours = (Date.now() - new Date(iso).getTime()) / 36e5;
  return ageHours >= 0 && ageHours <= FRESHNESS_WINDOW_HOURS;
}

/**
 * Endpoint pensado para un cron EXTERNO (igual que /api/sync-trigger, ver
 * ese fichero), disparado una vez al día a las 9am hora de España. Junta el
 * estado de TODO lo que corre de noche sin que nadie lo mire:
 *   - StelOrder / StelOrder por SKU / Walkasse (vía /api/sync-trigger,
 *     quedan en Firestore "sync_runs").
 *   - Zentralmedia / Midwich: tanto la descarga FTP real (corre en el
 *     runner self-hosted de Oracle — "distributor_sync_history") como la
 *     vigilancia de precio posterior (también "sync_runs").
 * Y manda UN correo con el estado de todo (OK / fallo / no ejecutado) y
 * las cifras clave de cada uno, para no tener que entrar a comprobarlo.
 */
export async function action({request, context}: Route.ActionArgs) {
  const authHeader = request.headers.get('Authorization') || '';
  const expected = `Bearer ${context.env.SYNC_TRIGGER_SECRET || ''}`;
  if (!context.env.SYNC_TRIGGER_SECRET || !safeCompare(authHeader, expected)) {
    throw new Response('No autorizado', {status: 401});
  }

  const adminUrl = new URL('/admin-interno/proveedores', 'https://www.victorso.es').toString();
  const items: DailyHealthItem[] = [];

  const latestRuns = await listLatestSyncRunPerSupplier(context.env);

  function addSyncRunItem(label: string, supplierId: string, detailFn: (run: NonNullable<ReturnType<typeof latestRuns.get>>) => string) {
    const run = latestRuns.get(supplierId);
    const ranRecently = isRecent(run?.finishedAt);
    items.push({
      label,
      ranRecently,
      ok: !!run && run.errors.length === 0,
      detail: !run ? 'Sin ejecuciones registradas.' : run.errors.length > 0 ? run.errors.join(' / ') : detailFn(run),
      at: run?.finishedAt,
    });
  }

  addSyncRunItem(
    'StelOrder (stock + altas web)',
    'stelorder',
    (r) => `Stock aplicado: ${r.stockApplied ?? 0}. Pendiente de precio: ${r.pendingPriceChanges ?? 0}.`,
  );
  addSyncRunItem(
    'StelOrder por SKU (migrados LiveCommerce)',
    'stelorder-sku',
    (r) => `Stock aplicado: ${r.stockApplied ?? 0}. Pendiente de precio: ${r.pendingPriceChanges ?? 0}.`,
  );
  addSyncRunItem(
    'Walkasse',
    'walkasse',
    (r) => `Stock aplicado: ${r.stockApplied ?? 0}. Pendiente de precio: ${r.pendingPriceChanges ?? 0}.`,
  );
  addSyncRunItem(
    'Zentralmedia — vigilancia de precio',
    'zentralmedia',
    (r) => `${r.pendingPriceChanges ?? 0} cambio(s) de precio detectado(s) (no se aplica nada solo).`,
  );
  addSyncRunItem(
    'Midwich — vigilancia de precio',
    'midwich',
    (r) => `${r.pendingPriceChanges ?? 0} cambio(s) de precio detectado(s) (no se aplica nada solo).`,
  );

  // Descarga FTP real (runner self-hosted con IP fija de Oracle) — si esto
  // falla o no se ejecuta, los dos de arriba (vigilancia de precio) están
  // comparando contra un catálogo viejo sin que se note a simple vista.
  for (const [supplierId, label] of [
    ['zentralmedia', 'Zentralmedia — descarga FTP (Oracle)'],
    ['midwich', 'Midwich — descarga FTP (Oracle)'],
  ] as const) {
    const [latest] = await listDistributorSyncHistory(context.env, supplierId, 1);
    const ranRecently = isRecent(latest?.ranAt);
    items.push({
      label,
      ranRecently,
      ok: !!latest && latest.ok,
      detail: !latest
        ? 'Sin ejecuciones registradas.'
        : !latest.ok
          ? latest.error || 'Error desconocido.'
          : `${latest.totalCount ?? 0} productos. Altas: ${latest.added ?? 0}, bajas: ${latest.removed ?? 0}, cambios de precio: ${latest.priceChanged ?? 0}, cambios de stock: ${latest.stockChanged ?? 0}.`,
      at: latest?.ranAt,
    });
  }

  await sendDailyHealthReportEmail(context.env, {items, adminUrl});

  return Response.json({
    ok: items.every((i) => i.ok && i.ranRecently),
    items,
  });
}
