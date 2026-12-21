import {Fragment, useState} from 'react';
import {useFetcher} from 'react-router';
import type {SyncRunLog} from '~/lib/connectors/suppliers.server';
import {syncRunLabel} from '~/lib/syncRunLabel';

// Compartido entre /admin-interno/historial (todas las sincronizaciones) y
// /admin-interno/distribuidores (solo la de StelOrder, incrustada en esa
// misma página) — misma tabla, mismo desplegable por fila para ver el
// detalle completo, para no mantener dos copias de esto.

// Los mismos botones de precio por fila del panel de Proveedores, pero
// aquí van contra la acción de esa otra ruta vía fetcher (sin navegar
// fuera de la página en la que esté esta tabla) — más cómodo para
// confirmar un precio que se ve al revisar una sincronización pasada, sin
// tener que ir a buscarlo en Proveedores. La acción vuelve a comparar
// contra el feed/Shopify en vivo antes de aplicar, así que si ese cambio
// ya no está vigente (se aplicó o cambió de nuevo) simplemente avisa, no
// aplica a ciegas.
function SyncRunPriceActions({
  intent,
  rowId,
  rowIdField,
  priceFrom,
  priceTo,
  extraFields,
}: {
  intent: string;
  rowId: string;
  rowIdField: string;
  priceFrom: number;
  priceTo: number;
  extraFields?: Record<string, string>;
}) {
  const fetcher = useFetcher<{ok?: boolean; error?: string}>();
  const busy = fetcher.state !== 'idle';
  const canOffer = priceTo < priceFrom;

  return (
    <div style={{marginTop: 6}}>
      <div style={{display: 'flex', gap: 6, flexWrap: 'wrap'}}>
        <fetcher.Form method="post" action="/admin-interno/proveedores">
          <input type="hidden" name="intent" value={intent} />
          <input type="hidden" name={rowIdField} value={rowId} />
          <input type="hidden" name="mode" value="price" />
          {extraFields &&
            Object.entries(extraFields).map(([k, v]) => <input key={k} type="hidden" name={k} value={v} />)}
          <button
            type="submit"
            className="admin-btn admin-btn--outline"
            style={{padding: '4px 9px', fontSize: '.74rem'}}
            disabled={busy}
          >
            {busy && <span className="admin-spinner" aria-hidden="true" />}
            {busy ? 'Aplicando…' : 'Actualizar precio'}
          </button>
        </fetcher.Form>
        {canOffer && (
          <fetcher.Form method="post" action="/admin-interno/proveedores">
            <input type="hidden" name="intent" value={intent} />
            <input type="hidden" name={rowIdField} value={rowId} />
            <input type="hidden" name="mode" value="offer" />
            {extraFields &&
              Object.entries(extraFields).map(([k, v]) => <input key={k} type="hidden" name={k} value={v} />)}
            <button
              type="submit"
              className="admin-btn admin-btn--primary"
              style={{padding: '4px 9px', fontSize: '.74rem'}}
              disabled={busy}
            >
              {busy && <span className="admin-spinner" aria-hidden="true" />}
              {busy ? 'Aplicando…' : 'Actualizar como oferta'}
            </button>
          </fetcher.Form>
        )}
      </div>
      {fetcher.data?.ok === true && <span style={{color: '#16743a', fontSize: '.72rem'}}>Aplicado ✓</span>}
      {fetcher.data?.ok === false && <span style={{color: 'var(--red)', fontSize: '.72rem'}}>{fetcher.data.error}</span>}
    </div>
  );
}

// Los distribuidores FTP no tienen conector de "aplicar un precio suelto"
// en /admin-interno/proveedores (ese botón solo sabe de Walkasse/StelOrder,
// ver SyncRunPriceActions) — para estos se enlaza a Distribuidores, que es
// donde de verdad se puede comparar y aplicar.
const DISTRIBUTOR_WATCH_SUPPLIER_IDS = new Set(['zentralmedia', 'midwich']);

function RunDetails({run}: {run: SyncRunLog}) {
  const details = run.details;
  if (!details) {
    return (
      <p className="admin-hint">
        Esta sincronización es de antes de guardar el detalle fila a fila — solo quedan los totales de arriba.
      </p>
    );
  }

  // Los registros guardados antes de este campo no lo tienen.
  const priceWarnings = details.priceWarnings ?? [];
  const orphaned = details.orphaned ?? [];

  return (
    <div style={{display: 'flex', flexDirection: 'column', gap: 16}}>
      {orphaned.length > 0 && (
        <div style={{padding: 12, background: '#fdeaea', borderRadius: 8}}>
          <strong style={{fontSize: '.9rem'}}>
            ⚠ {orphaned.length} producto{orphaned.length === 1 ? '' : 's'} del proveedor ya no está
            {orphaned.length === 1 ? '' : 'n'} en su feed
          </strong>
          <ul style={{margin: '8px 0 0', paddingLeft: 20, fontSize: '.85rem'}}>
            {orphaned.map((p) => (
              <li key={p.ean}>
                {p.title} (SKU {p.sku || '—'}, EAN {p.ean})
              </li>
            ))}
          </ul>
        </div>
      )}

      {priceWarnings.length > 0 && (
        <div style={{padding: 12, background: '#fdf6e3', borderRadius: 8}}>
          <strong style={{fontSize: '.9rem'}}>⚠ Avisos de precio del proveedor ({priceWarnings.length})</strong>
          <ul style={{margin: '8px 0 0', paddingLeft: 20, fontSize: '.85rem'}}>
            {priceWarnings.map((w) => (
              <li key={w.ean}>
                {w.title} ({w.ean}): {w.message}
              </li>
            ))}
          </ul>
        </div>
      )}

      {details.changed.length > 0 && (
        <div>
          <h3 style={{margin: '0 0 8px', fontSize: '.9rem'}}>Cambios ({details.changed.length})</h3>
          <div className="admin-scroll">
            <table className="admin-table">
              <thead>
                <tr>
                  <th>Producto</th>
                  <th>SKU</th>
                  <th>Ref. proveedor</th>
                  <th>EAN</th>
                  <th>Stock</th>
                  <th>Precio</th>
                </tr>
              </thead>
              <tbody>
                {details.changed.map((row) => (
                  <tr key={row.ean}>
                    <td>{row.title}</td>
                    <td>{row.sku || '—'}</td>
                    <td>{row.supplierRef}</td>
                    <td>{row.ean}</td>
                    <td>
                      {row.stockFrom !== null && row.stockTo !== null
                        ? `${row.stockFrom} → ${row.stockTo} (${row.stockTo - row.stockFrom > 0 ? '+' : ''}${row.stockTo - row.stockFrom})`
                        : '—'}
                    </td>
                    <td>
                      {row.priceFrom !== null && row.priceTo !== null ? (
                        <>
                          {row.priceFrom.toFixed(2)}€ → {row.priceTo.toFixed(2)}€
                          {' '}
                          <span style={{fontWeight: 600, color: row.priceTo > row.priceFrom ? '#b05a00' : '#16743a'}}>
                            ({row.priceTo > row.priceFrom ? '↑ sube' : '↓ baja'})
                          </span>
                          {row.notifyStatus && (
                            <div style={{marginTop: 4, fontSize: '.74rem', color: 'var(--text-muted)'}}>
                              {row.notifyStatus === 'notify-new' && 'Precio nuevo del distribuidor hoy'}
                              {row.notifyStatus === 'notify-reminder' &&
                                `Sin cambios desde el aviso anterior (distribuidor ya en ${row.priceYesterday?.toFixed(2)}€) — recordatorio`}
                              {row.notifyStatus === 'silence' &&
                                'Mismo hueco de hace más de una semana — ya no avisa por correo'}
                            </div>
                          )}
                          {run.supplierId === 'stelorder-sku' ? (
                            <SyncRunPriceActions
                              intent="stelorder-sku-apply-single-price"
                              rowId={row.sku || row.ean}
                              rowIdField="sku"
                              priceFrom={row.priceFrom}
                              priceTo={row.priceTo}
                            />
                          ) : DISTRIBUTOR_WATCH_SUPPLIER_IDS.has(run.supplierId) ? (
                            <div style={{marginTop: 6}}>
                              <a
                                className="admin-btn admin-btn--outline"
                                style={{padding: '4px 9px', fontSize: '.74rem'}}
                                href={`/admin-interno/distribuidores?supplier=${run.supplierId}`}
                              >
                                Revisar en Distribuidores →
                              </a>
                            </div>
                          ) : (
                            <SyncRunPriceActions
                              intent="apply-single-price"
                              rowId={row.ean}
                              rowIdField="ean"
                              priceFrom={row.priceFrom}
                              priceTo={row.priceTo}
                              extraFields={{supplierId: run.supplierId}}
                            />
                          )}
                        </>
                      ) : (
                        '—'
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      )}

      {details.unchanged.length > 0 && (
        <details>
          <summary style={{cursor: 'pointer', fontWeight: 600, fontSize: '.9rem'}}>
            Coinciden pero sin cambios ({details.unchanged.length})
          </summary>
          <div className="admin-scroll" style={{marginTop: 8}}>
            <table className="admin-table">
              <thead>
                <tr>
                  <th>Producto</th>
                  <th>SKU</th>
                  <th>EAN</th>
                </tr>
              </thead>
              <tbody>
                {details.unchanged.map((row) => (
                  <tr key={row.ean}>
                    <td>{row.title}</td>
                    <td>{row.sku || '—'}</td>
                    <td>{row.ean}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </details>
      )}

      {details.unmatched.length > 0 && (
        <details>
          <summary style={{cursor: 'pointer', fontWeight: 600, fontSize: '.9rem'}}>
            Sin coincidencia en el catálogo ({details.unmatched.length})
          </summary>
          <div className="admin-scroll" style={{maxHeight: 240, padding: 8, fontSize: '.85rem', marginTop: 8}}>
            {details.unmatched.map((row) => (
              <div key={row.ean}>
                {row.ean} — {row.referencia}
              </div>
            ))}
          </div>
        </details>
      )}
    </div>
  );
}

/** Tabla de ejecuciones con una fila por sincronización, más recientes
 * primero — pulsar una fila despliega el desglose completo (RunDetails)
 * debajo, en vez de navegar a otro sitio. */
export function SyncRunHistoryTable({
  runs,
  emptyMessage = 'Todavía no hay nada registrado.',
  tall = false,
}: {
  runs: Array<{id: string; run: SyncRunLog}>;
  emptyMessage?: string;
  tall?: boolean;
}) {
  const [expandedId, setExpandedId] = useState<string | null>(null);

  if (runs.length === 0) {
    return <p className="admin-hint">{emptyMessage}</p>;
  }

  return (
    <div className={`admin-scroll${tall ? ' admin-scroll--tall' : ''}`}>
      <table className="admin-table">
        <thead>
          <tr>
            <th style={{width: 24}}></th>
            <th>Fecha</th>
            <th>Proveedor</th>
            <th>Tipo</th>
            <th>Quién</th>
            <th>Resultado</th>
            <th>Aplicado</th>
          </tr>
        </thead>
        <tbody>
          {runs.map(({id, run}) => {
            const isOpen = expandedId === id;
            return (
              <Fragment key={id}>
                <tr
                  onClick={() => setExpandedId(isOpen ? null : id)}
                  style={{cursor: 'pointer', background: isOpen ? '#fafafb' : undefined}}
                >
                  <td style={{color: '#9a9aa2'}}>{isOpen ? '▾' : '▸'}</td>
                  <td style={{whiteSpace: 'nowrap'}}>{new Date(run.finishedAt).toLocaleString('es-ES', {timeZone: 'Europe/Madrid'})}</td>
                  <td>{run.supplierName}</td>
                  <td>
                    <span className={`admin-badge ${syncRunLabel(run.type).badgeClass}`}>{syncRunLabel(run.type).text}</span>
                  </td>
                  <td>{run.triggeredBy}</td>
                  <td>
                    {run.totalFeedRows} en el feed, {run.matchedCount} coinciden, {run.changedCount} cambios,{' '}
                    {run.unmatchedCount} sin match
                    {run.pendingPriceChanges ? (
                      <span className="admin-badge admin-badge--dry" style={{marginLeft: 6}}>
                        {run.pendingPriceChanges} precio pendiente
                      </span>
                    ) : null}
                    {run.errors.length > 0 && (
                      <span className="admin-badge admin-badge--error" style={{marginLeft: 6}}>
                        {run.errors.length} errores
                      </span>
                    )}
                  </td>
                  <td style={{whiteSpace: 'nowrap'}}>
                    {run.type !== 'dry-run' ? `${run.stockApplied ?? 0} stock / ${run.priceApplied ?? 0} precio` : '—'}
                  </td>
                </tr>
                {isOpen && (
                  <tr>
                    <td colSpan={7} style={{background: '#fafafb', padding: 16}}>
                      <RunDetails run={run} />
                    </td>
                  </tr>
                )}
              </Fragment>
            );
          })}
        </tbody>
      </table>
    </div>
  );
}
