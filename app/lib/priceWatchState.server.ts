import {deleteDoc, listDocs, setDoc} from '~/lib/firestore.server';

/**
 * Compartido por TODOS los avisos de precio pendiente por email —
 * Zentralmedia/Midwich (vigilancia de distribuidor) y también StelOrder,
 * StelOrder por SKU y Walkasse (ver api.sync-trigger.tsx): sin esto, cada
 * noche se compara el precio de HOY de la fuente contra el precio actual
 * de Shopify, y si Víctor decide no subir/bajar el precio en Shopify, esa
 * diferencia se queda igual noche tras noche — y sin este tracking el
 * aviso se repetiría cada noche para siempre por el mismo cambio, aunque
 * ya se haya visto.
 *
 * Un documento por producto con un hueco de precio sin resolver — lo que
 * guarda es el precio de la FUENTE (distribuidor/StelOrder/Walkasse) la
 * última vez que se avisó (para detectar si hoy ha cambiado de verdad, no
 * solo seguir sin coincidir con Shopify) y desde cuándo está abierto ese
 * hueco (para dejar de avisar pasados unos días, asumiendo que Víctor ya
 * ha decidido no tocar el precio). El documento se borra solo en cuanto el
 * precio de Shopify alcanza al de la fuente (hueco resuelto) — si vuelve a
 * abrirse un hueco después, empieza de cero. Esto SOLO afecta al correo:
 * el panel de admin siempre sigue mostrando el diff en vivo, tenga o no
 * correo esa noche.
 *
 * El campo "ean" identifica el producto dentro de cada proveedor — es un
 * EAN de verdad para Zentralmedia/Midwich/Walkasse/StelOrder, pero para
 * StelOrder por SKU (que no cruza por EAN) se reutiliza ese mismo campo
 * para guardar el SKU, igual que ya hace skuSyncSummaryToRunDetails.
 */
const COLLECTION = 'distributor_price_watch_state';

/** Días de recordatorio diario antes de dejar de avisar de un mismo hueco
 * sin resolver — pasado esto, se asume que Víctor ha decidido no cambiar
 * el precio y los avisos se silencian solos hasta que algo cambie. */
export const PRICE_WATCH_GRACE_DAYS = 7;

export type PriceWatchState = {
  supplierId: string;
  ean: string;
  distributorPrice: number;
  shopifyPriceAtDetection: number;
  firstSeenAt: string;
  lastNotifiedAt: string;
};

function docId(supplierId: string, ean: string): string {
  return `${supplierId}__${ean}`;
}

export async function listPriceWatchStates(
  env: Env,
  supplierId: string,
): Promise<Map<string, PriceWatchState>> {
  const docs = await listDocs<PriceWatchState>(env, COLLECTION);
  const map = new Map<string, PriceWatchState>();
  for (const doc of docs) {
    if (doc.data.supplierId === supplierId) map.set(doc.data.ean, doc.data);
  }
  return map;
}

export async function setPriceWatchState(env: Env, state: PriceWatchState): Promise<void> {
  await setDoc(env, COLLECTION, docId(state.supplierId, state.ean), state);
}

export async function clearPriceWatchState(env: Env, supplierId: string, ean: string): Promise<void> {
  await deleteDoc(env, COLLECTION, docId(supplierId, ean));
}

export type PriceWatchDecision =
  | {ean: string; action: 'notify-new'; distributorPriceYesterday: null}
  | {ean: string; action: 'notify-reminder'; distributorPriceYesterday: number; daysUnresolved: number}
  | {ean: string; action: 'silence'; distributorPriceYesterday: number; daysUnresolved: number};

/**
 * Decide, para cada producto con un precio distinto al de Shopify hoy, si
 * toca avisar (precio del distribuidor nuevo o recordatorio dentro del
 * plazo de gracia) o silenciar (mismo hueco de hace más de
 * PRICE_WATCH_GRACE_DAYS días). No escribe nada — ver applyPriceWatchDecisions.
 */
export function decidePriceWatchNotifications(
  items: Array<{ean: string; priceFrom: number; priceTo: number}>,
  states: Map<string, PriceWatchState>,
  now: Date,
): PriceWatchDecision[] {
  return items.map(({ean, priceTo}) => {
    const existing = states.get(ean);
    if (!existing || Math.abs(existing.distributorPrice - priceTo) >= 0.01) {
      return {ean, action: 'notify-new', distributorPriceYesterday: null};
    }
    const daysUnresolved = Math.floor(
      (now.getTime() - new Date(existing.firstSeenAt).getTime()) / (24 * 60 * 60 * 1000),
    );
    return daysUnresolved > PRICE_WATCH_GRACE_DAYS
      ? {ean, action: 'silence', distributorPriceYesterday: existing.distributorPrice, daysUnresolved}
      : {ean, action: 'notify-reminder', distributorPriceYesterday: existing.distributorPrice, daysUnresolved};
  });
}

/** Persiste el resultado de un ciclo de vigilancia: crea/actualiza el
 * estado de cada hueco que sigue abierto, y borra el de los que ya no
 * aparecen en "toUpdatePrice" (el precio de Shopify ya alcanzó al del
 * distribuidor). */
export async function applyPriceWatchDecisions(
  env: Env,
  supplierId: string,
  items: Array<{ean: string; priceFrom: number; priceTo: number}>,
  decisions: PriceWatchDecision[],
  states: Map<string, PriceWatchState>,
  now: Date,
): Promise<void> {
  const nowIso = now.toISOString();
  const itemByEan = new Map(items.map((i) => [i.ean, i]));

  for (const decision of decisions) {
    const item = itemByEan.get(decision.ean)!;
    const existing = states.get(decision.ean);
    const firstSeenAt = decision.action === 'notify-new' ? nowIso : existing?.firstSeenAt ?? nowIso;
    await setPriceWatchState(env, {
      supplierId,
      ean: decision.ean,
      distributorPrice: item.priceTo,
      shopifyPriceAtDetection: item.priceFrom,
      firstSeenAt,
      lastNotifiedAt: decision.action === 'silence' ? existing?.lastNotifiedAt ?? nowIso : nowIso,
    });
  }

  const stillOpenEans = new Set(items.map((i) => i.ean));
  for (const ean of Array.from(states.keys())) {
    if (!stillOpenEans.has(ean)) await clearPriceWatchState(env, supplierId, ean);
  }
}
