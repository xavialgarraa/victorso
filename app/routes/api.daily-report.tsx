import type {Route} from './+types/api.daily-report';
import {safeCompare} from '~/lib/safeCompare.server';
import {listLatestSyncRunPerSupplier} from '~/lib/connectors/suppliers.server';
import {listDistributorSyncHistory} from '~/lib/connectors/distributorFeed.server';
import {sendDailyHealthReportEmail, type DailyHealthItem} from '~/lib/email.server';

// Ventana de "esto se tenía que haber ejecutado esta noche". El cron de
// Cloudflare (StelOrder/StelOrder-sku/Walkasse/vigilancia de precio) es
// puntual a las 3:27 UTC — de sobra con 18h de margen hasta las 9am.
const FRESHNESS_WINDOW_HOURS = 18;

// La descarga FTP (Zentralmedia/Midwich) corre en GitHub Actions en el
// runner de Oracle, programada también a las 3:17 UTC — pero GitHub
// retrasa los "schedule" de forma muy irregular en repos privados (ver
// nota en .github/workflows/sync-supplier-feeds.yml): comprobado con
// `gh run list --workflow=sync-supplier-feeds.yml`, hay días que no
// arranca hasta las 11-21h UTC. Con 18h de margen esto salía como "no
// ejecutado" en el correo de las 9am aunque el día anterior sí hubiera
// corrido bien y solo fuera la de HOY la que aún no había arrancado — una
// falsa alarma, no un fallo real. Subido de 30h a 36h el 2026-12-05: se
// comprobó un hueco real entre ejecuciones de 31h41m (04:29 del día 4 a
// 12:10 del día 5), que con 30h todavía disparaba una falsa alarma
// borderline en el correo de las 9am. 36h tolera ese retraso real sin
// dejar de detectar un fallo de verdad (el runner de Oracle apagado, FTP
// caído varios días seguidos...).
const DISTRIBUTOR_FTP_FRESHNESS_WINDOW_HOURS = 36;

function isRecent(iso: string | undefined, windowHours = FRESHNESS_WINDOW_HOURS): boolean {
  if (!iso) return false;
  const ageHours = (Date.now() - new Date(iso).getTime()) / 36e5;
  return ageHours >= 0 && ageHours <= windowHours;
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
  addSyncRunItem(
    'Algam Ibérica — vigilancia de precio',
    'algamiberica',
    (r) => `${r.pendingPriceChanges ?? 0} cambio(s) de precio detectado(s) (no se aplica nada solo).`,
  );

  // Descarga del catálogo (runner self-hosted con IP fija de Oracle) — si
  // esto falla o no se ejecuta, las vigilancias de precio de arriba están
  // comparando contra un catálogo viejo sin que se note a simple vista.
  // Algam no es FTP (login + CSV, ver sync-ftp-feeds.mjs) pero corre en el
  // mismo script y el mismo runner, así que se comprueba igual.
  for (const [supplierId, label] of [
    ['zentralmedia', 'Zentralmedia — descarga FTP (Oracle)'],
    ['midwich', 'Midwich — descarga FTP (Oracle)'],
    ['algamiberica', 'Algam Ibérica — descarga (login + CSV, Oracle)'],
  ] as const) {
    const [latest] = await listDistributorSyncHistory(context.env, supplierId, 1);
    const ranRecently = isRecent(latest?.ranAt, DISTRIBUTOR_FTP_FRESHNESS_WINDOW_HOURS);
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
