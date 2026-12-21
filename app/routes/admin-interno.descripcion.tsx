import {Fragment, useEffect, useRef, useState} from 'react';
import {Form, data, useActionData, useLoaderData, useNavigation, useRevalidator} from 'react-router';
import type {Route} from './+types/admin-interno.descripcion';
import {requireAdminUser} from '~/lib/adminSession.server';
import {AdminShell} from '~/components/admin/AdminShell';
import {adminQuery} from '~/lib/shopifyAdmin.server';
import {
  buildProductDescriptionHtml,
  parseProductDescriptionHtml,
  type DescriptionFeature,
  type DescriptionSpec,
} from '~/lib/productDescriptionTemplate';
import {getAIProductDescription} from '~/lib/connectors/productDescriptionAI.server';
import {setDoc, deleteDoc} from '~/lib/firestore.server';
import {
  looksLikeIntroOnlyTemplate,
  looksLikeMissingDescription,
  looksLikeUnstructuredDescription,
} from '~/lib/productDescriptionGaps';

export const meta: Route.MetaFunction = () => {
  return [{title: 'Descripción de producto — Panel interno'}];
};

type PickerProduct = {
  id: string;
  handle: string;
  title: string;
  image: string;
  descriptionHtml: string;
  vendor: string;
  productType: string;
};

// Lista plana para el selector (mismo patrón que el buscador del hero) —
// se trae entera de una vez para que el autocompletar vaya al instante.
// Incluye descriptionHtml para poder precargar el formulario si el
// producto ya tiene una descripción hecha con esta misma plantilla, y
// vendor/productType para poder pasárselos a la IA en el relleno
// automático (ver "Rellenar huecos con IA" más abajo).
const ADMIN_DESCRIPTION_PRODUCTS_QUERY = `#graphql
  query AdminDescriptionProducts($after: String) {
    products(first: 250, after: $after, sortKey: TITLE) {
      nodes {
        id
        handle
        title
        vendor
        productType
        featuredImage { url altText }
        descriptionHtml
      }
      pageInfo { hasNextPage endCursor }
    }
  }
` as const;

export async function loader({request, context}: Route.LoaderArgs) {
  const {user, headers} = await requireAdminUser(request, context.env);

  // La tienda tiene más de 250 productos — sin paginar, todo lo que
  // quedara fuera de la primera página no aparecía nunca en los lotes de
  // IA (ni siquiera contaba como pendiente), por mucho que se le diera a
  // los botones.
  type ProductsPage = {
    products: {
      nodes: Array<{
        id: string;
        handle: string;
        title: string;
        vendor: string | null;
        productType: string | null;
        featuredImage: {url: string} | null;
        descriptionHtml: string | null;
      }>;
      pageInfo: {hasNextPage: boolean; endCursor: string | null};
    };
  };

  const products: PickerProduct[] = [];
  let after: string | null = null;
  do {
    const productsData: ProductsPage = await context.storefront.query<ProductsPage>(ADMIN_DESCRIPTION_PRODUCTS_QUERY, {
      variables: {after},
    });
    for (const p of productsData.products.nodes) {
      products.push({
        id: p.id,
        handle: p.handle,
        title: p.title,
        image: p.featuredImage?.url ?? '',
        descriptionHtml: p.descriptionHtml ?? '',
        vendor: p.vendor ?? '',
        productType: p.productType ?? '',
      });
    }
    after = productsData.products.pageInfo.hasNextPage ? productsData.products.pageInfo.endCursor : null;
  } while (after);

  return data({user, products}, {headers});
}

// Igual límite que el resto de lotes del panel (StelOrder, distribuidores)
// — de uno en uno se pasaría de tiempo de request y de coste de IA de
// golpe; de lote en lote se puede parar/revisar entre tandas.
const BACKFILL_BATCH_SIZE = 10;

type ActionResult =
  | {intent: 'save'; ok: true; title: string; handle: string}
  | {intent: 'save'; ok: false; error: string}
  | {intent: 'backfill-ai'; ok: true; processed: number; errors: string[]}
  | {intent: 'backfill-ai'; ok: false; error: string};

function parseJsonArray<T>(formData: FormData, key: string): T[] {
  try {
    const raw = String(formData.get(key) || '[]');
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? (parsed as T[]) : [];
  } catch {
    return [];
  }
}

// El lote de IA tardaba minutos porque procesaba los productos de uno en
// uno (IA + Firestore + Shopify, en serie) — con esto varios productos se
// procesan a la vez, sin disparar los 10 a la vez contra la Admin API.
const BACKFILL_CONCURRENCY = 4;

async function mapWithConcurrency<T>(items: T[], concurrency: number, fn: (item: T, index: number) => Promise<void>): Promise<void> {
  let next = 0;
  async function worker() {
    while (next < items.length) {
      const i = next++;
      await fn(items[i], i);
    }
  }
  await Promise.all(Array.from({length: Math.min(concurrency, items.length)}, worker));
}

export async function action({request, context}: Route.ActionArgs) {
  const {headers} = await requireAdminUser(request, context.env);
  const formData = await request.formData();
  const intent = String(formData.get('intent') || 'save');

  if (intent === 'backfill-ai') {
    const ids = formData.getAll('productId').map(String);
    const titles = formData.getAll('productTitle').map(String);
    const vendors = formData.getAll('productVendor').map(String);
    const categories = formData.getAll('productCategory').map(String);
    // Vacío para los que de verdad no tienen nada que conservar; el texto
    // actual (sin plantilla) para los que solo hay que reformatear — ver
    // looksLikeUnstructuredDescription. getAIProductDescription ya limpia
    // el HTML por su cuenta antes de mandarlo a la IA.
    const originals = formData.getAll('productOriginalDescription').map(String);
    const batchKind = String(formData.get('batchKind') || '');
    const batchId = String(formData.get('batchId') || '');
    const PROGRESS_COLLECTION = 'description_ai_batch_progress';
    const errors: string[] = [];
    let processed = 0;
    let done = 0;

    if (batchId) {
      await setDoc(context.env, PROGRESS_COLLECTION, batchId, {total: ids.length, done: 0}).catch(() => {});
    }

    await mapWithConcurrency(ids, BACKFILL_CONCURRENCY, async (id, i) => {
      try {
        const {html} = await getAIProductDescription(context.env, id, {
          title: titles[i] || '',
          vendor: vendors[i] || '',
          category: categories[i] || '',
          originalText: originals[i] || null,
          force: batchKind === 'enrich',
        });
        if (!html) {
          errors.push(`${titles[i]}: la IA no está disponible (falta ANTHROPIC_API_KEY) o no devolvió texto.`);
          return;
        }
        const result = await adminQuery<{
          productUpdate: {product: {id: string} | null; userErrors: Array<{message: string}>};
        }>(
          context.env,
          `
            mutation BackfillProductDescription($input: ProductInput!) {
              productUpdate(input: $input) {
                product { id }
                userErrors { field message }
              }
            }
          `,
          {input: {id, descriptionHtml: html}},
        );
        if (result.productUpdate.userErrors.length > 0) {
          errors.push(`${titles[i]}: ${result.productUpdate.userErrors.map((e) => e.message).join(', ')}`);
          return;
        }
        processed++;
      } catch (error) {
        errors.push(`${titles[i]}: ${error instanceof Error ? error.message : 'Error desconocido.'}`);
      } finally {
        done++;
        if (batchId) {
          await setDoc(context.env, PROGRESS_COLLECTION, batchId, {total: ids.length, done}).catch(() => {});
        }
      }
    });

    if (batchId) {
      await deleteDoc(context.env, PROGRESS_COLLECTION, batchId).catch(() => {});
    }
    return data<ActionResult>({intent: 'backfill-ai', ok: true, processed, errors}, {headers});
  }

  const productId = String(formData.get('productId') || '');
  const productHandle = String(formData.get('productHandle') || '');
  const productTitle = String(formData.get('productTitle') || '');

  if (!productId) {
    return data<ActionResult>({intent: 'save', ok: false, error: 'Elige un producto de la lista.'}, {headers});
  }

  const intro = String(formData.get('intro') || '');
  const videos = parseJsonArray<string>(formData, 'videosJson');
  const features = parseJsonArray<DescriptionFeature>(formData, 'featuresJson');
  const specs = parseJsonArray<DescriptionSpec>(formData, 'specsJson');

  const html = buildProductDescriptionHtml({intro, features, specs, videos});

  try {
    // Sin el comentario "#graphql" a propósito — va contra la Admin API, no
    // la Storefront, y el generador de tipos validaría mal el esquema.
    const result = await adminQuery<{
      productUpdate: {product: {id: string} | null; userErrors: Array<{message: string}>};
    }>(
      context.env,
      `
        mutation UpdateProductDescription($input: ProductInput!) {
          productUpdate(input: $input) {
            product { id }
            userErrors { field message }
          }
        }
      `,
      {input: {id: productId, descriptionHtml: html}},
    );

    if (result.productUpdate.userErrors.length > 0) {
      throw new Error(result.productUpdate.userErrors.map((e) => e.message).join(', '));
    }

    return data<ActionResult>({intent: 'save', ok: true, title: productTitle, handle: productHandle}, {headers});
  } catch (error) {
    console.error('[admin-interno/descripcion] update', error);
    return data<ActionResult>(
      {intent: 'save', ok: false, error: error instanceof Error ? error.message : 'Error desconocido.'},
      {headers},
    );
  }
}

const EMPTY_FEATURE: DescriptionFeature = {icon: '', title: '', text: ''};
const EMPTY_SPEC: DescriptionSpec = {label: '', value: ''};

export default function AdminDescripcion() {
  const {user, products} = useLoaderData<typeof loader>();
  const actionData = useActionData<typeof action>();
  const navigation = useNavigation();
  const revalidator = useRevalidator();
  const isBusy = navigation.state !== 'idle';
  const busyIntent = navigation.formData?.get('intent');
  const busyBatchKind = navigation.formData?.get('batchKind');
  const saveResult = actionData?.intent === 'save' ? actionData : null;
  const backfillResult = actionData?.intent === 'backfill-ai' ? actionData : null;
  // "De verdad sin descripción" — vacíos o con un texto tan corto que es
  // claramente un título pegado sin más (ver looksLikeMissingDescription).
  // Nunca toca nada que ya tenga contenido real, aunque no venga de este
  // formulario ni de la IA.
  const missingDescription = products.filter((p) => looksLikeMissingDescription(p.descriptionHtml));
  const nextBackfillBatch = missingDescription.slice(0, BACKFILL_BATCH_SIZE);
  // "Tienen descripción, pero no con la plantilla acordada" — un párrafo
  // suelto pegado del proveedor/ERP, o escrito a mano sin pasar por este
  // formulario (ver looksLikeUnstructuredDescription). Aquí SÍ hay texto
  // real que conservar, así que se manda a la IA como base para
  // reescribir/traducir, nunca se inventa de cero.
  const unstructuredDescription = products.filter((p) => looksLikeUnstructuredDescription(p.descriptionHtml));
  const nextFormatBatch = unstructuredDescription.slice(0, BACKFILL_BATCH_SIZE);
  // Ya tienen la plantilla, pero de cuando la IA solo generaba un párrafo
  // (sin características ni specs) — ver looksLikeIntroOnlyTemplate. Se
  // reprocesan igual que "Arreglar formato": el texto actual (ya reescrito,
  // de normal bueno) como base, pidiendo esta vez que también saque
  // características y specs.
  const introOnlyDescription = products.filter((p) => looksLikeIntroOnlyTemplate(p.descriptionHtml));
  const nextEnrichBatch = introOnlyDescription.slice(0, BACKFILL_BATCH_SIZE);

  // Porcentaje de avance del lote de IA en marcha (polling a la ruta de
  // progreso mientras dura la petición) — sin esto el botón se quedaba en
  // "Completando…" sin más info durante los minutos que tarda el lote.
  const [activeBatchId, setActiveBatchId] = useState<string | null>(null);
  const [batchProgress, setBatchProgress] = useState<{done: number; total: number} | null>(null);
  const missingBatchIdRef = useRef<HTMLInputElement>(null);
  const formatBatchIdRef = useRef<HTMLInputElement>(null);
  const enrichBatchIdRef = useRef<HTMLInputElement>(null);

  function stampBatchId(ref: React.RefObject<HTMLInputElement | null>) {
    return () => {
      const id = crypto.randomUUID();
      if (ref.current) ref.current.value = id;
      setActiveBatchId(id);
      setBatchProgress(null);
    };
  }

  useEffect(() => {
    if (!isBusy || busyIntent !== 'backfill-ai' || !activeBatchId) return;
    let cancelled = false;
    const tick = async () => {
      try {
        const res = await fetch(`/admin-interno/descripcion/progress?id=${activeBatchId}`);
        const json = (await res.json()) as {done: number; total: number};
        if (!cancelled) setBatchProgress(json);
      } catch {
        // Si falla el polling no pasa nada — el botón sigue en "Completando…".
      }
    };
    tick();
    const interval = setInterval(tick, 1200);
    return () => {
      cancelled = true;
      clearInterval(interval);
    };
  }, [isBusy, busyIntent, activeBatchId]);

  function progressLabel(fallback: string) {
    if (!batchProgress || batchProgress.total === 0) return fallback;
    const pct = Math.round((batchProgress.done / batchProgress.total) * 100);
    return `${fallback} ${batchProgress.done}/${batchProgress.total} (${pct}%)`;
  }

  const [query, setQuery] = useState('');
  const [selected, setSelected] = useState<PickerProduct | null>(null);
  const [hadUnrecognizedDescription, setHadUnrecognizedDescription] = useState(false);
  const [intro, setIntro] = useState('');
  const [videos, setVideos] = useState<string[]>(['']);
  const [features, setFeatures] = useState<DescriptionFeature[]>([{...EMPTY_FEATURE}]);
  const [specs, setSpecs] = useState<DescriptionSpec[]>([{...EMPTY_SPEC}]);

  const matches =
    query.trim().length > 0
      ? products.filter((p) => p.title.toLowerCase().includes(query.trim().toLowerCase())).slice(0, 8)
      : [];

  function selectProduct(p: PickerProduct) {
    setSelected(p);
    setQuery('');

    const parsed = parseProductDescriptionHtml(p.descriptionHtml);
    if (parsed) {
      setIntro(parsed.intro);
      setFeatures(parsed.features.length > 0 ? parsed.features : [{...EMPTY_FEATURE}]);
      setSpecs(parsed.specs.length > 0 ? parsed.specs : [{...EMPTY_SPEC}]);
      setVideos(parsed.videos.length > 0 ? parsed.videos : ['']);
      setHadUnrecognizedDescription(false);
    } else {
      setIntro('');
      setFeatures([{...EMPTY_FEATURE}]);
      setSpecs([{...EMPTY_SPEC}]);
      setVideos(['']);
      setHadUnrecognizedDescription(Boolean(p.descriptionHtml.trim()));
    }
  }

  const previewHtml = buildProductDescriptionHtml({
    intro,
    videos,
    features: features.filter((f) => f.title.trim() || f.text.trim()),
    specs: specs.filter((s) => s.label.trim() || s.value.trim()),
  });

  return (
    <AdminShell user={user} wide>
      <h1>Descripción de producto</h1>

      {/* Los 3 lotes de IA empiezan colapsados a propósito: antes de
          tocarlos, lo único que se ve es si hay algo pendiente o no, sin
          ocupar media pantalla cada vez que se entra a esta página solo
          para usar el formulario manual de abajo. "Actualizar estado"
          vive fuera del <details>, en el <summary> siempre visible, para
          poder comprobar el estado de las descripciones sin tener que
          desplegar los 3 paneles primero. */}
      <details className="admin-card">
        <summary
          style={{
            cursor: 'pointer', listStyle: 'none', display: 'flex', justifyContent: 'space-between',
            alignItems: 'center', flexWrap: 'wrap', gap: 10,
          }}
        >
          <span>
            <strong>Lotes de IA</strong>{' '}
            {missingDescription.length + unstructuredDescription.length + introOnlyDescription.length > 0 ? (
              <span className="admin-badge admin-badge--dry">
                {missingDescription.length + unstructuredDescription.length + introOnlyDescription.length} pendientes
              </span>
            ) : (
              <span className="admin-badge" style={{background: '#e3f5e8', color: '#16743a'}}>Todo al día</span>
            )}
          </span>
          <button
            type="button"
            className="admin-btn admin-btn--outline"
            onClick={(e) => {
              e.preventDefault();
              e.stopPropagation();
              revalidator.revalidate();
            }}
            disabled={revalidator.state === 'loading'}
          >
            {revalidator.state === 'loading' ? 'Actualizando…' : 'Actualizar estado'}
          </button>
        </summary>

        <div style={{marginTop: 16, display: 'flex', flexDirection: 'column', gap: 16}}>
      <div className="admin-card">
        <div style={{display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: 10}}>
          <strong>Rellenar huecos con IA</strong>
          {missingDescription.length > 0 && (
            <span className="admin-badge admin-badge--dry">{missingDescription.length} sin descripción</span>
          )}
        </div>

        {missingDescription.length > 0 && (
          <Form method="post" style={{marginTop: 14}}>
            <input type="hidden" name="intent" value="backfill-ai" />
            <input type="hidden" name="batchKind" value="missing" />
            <input type="hidden" name="batchId" ref={missingBatchIdRef} />
            {nextBackfillBatch.map((p) => (
              <Fragment key={p.id}>
                <input type="hidden" name="productId" value={p.id} />
                <input type="hidden" name="productTitle" value={p.title} />
                <input type="hidden" name="productVendor" value={p.vendor} />
                <input type="hidden" name="productCategory" value={p.productType} />
                <input type="hidden" name="productOriginalDescription" value="" />
              </Fragment>
            ))}
            <button
              type="submit"
              className="admin-btn admin-btn--primary"
              disabled={isBusy}
              onClick={stampBatchId(missingBatchIdRef)}
            >
              {isBusy && busyBatchKind === 'missing' && <span className="admin-spinner" aria-hidden="true" />}
              {isBusy && busyBatchKind === 'missing'
                ? progressLabel('Generando…')
                : `Generar con IA para ${nextBackfillBatch.length} de ${missingDescription.length}`}
            </button>
          </Form>
        )}

        {backfillResult && (
          backfillResult.ok ? (
            <p className={backfillResult.errors.length > 0 ? 'admin-msg--error' : 'admin-msg--ok'} style={{marginTop: 12}}>
              Generadas {backfillResult.processed} descripciones.
              {backfillResult.errors.length > 0 && (
                <> {backfillResult.errors.length} errores: {backfillResult.errors.slice(0, 5).join(' · ')}</>
              )}
            </p>
          ) : (
            <p className="admin-msg--error" style={{marginTop: 12}}>{backfillResult.error}</p>
          )
        )}
      </div>

      <div className="admin-card">
        <div style={{display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: 10}}>
          <strong>Arreglar formato</strong>
          {unstructuredDescription.length > 0 && (
            <span className="admin-badge admin-badge--dry">{unstructuredDescription.length} sin el formato</span>
          )}
        </div>

        {unstructuredDescription.length > 0 && (
          <Form method="post" style={{marginTop: 14}}>
            <input type="hidden" name="intent" value="backfill-ai" />
            <input type="hidden" name="batchKind" value="format" />
            <input type="hidden" name="batchId" ref={formatBatchIdRef} />
            {nextFormatBatch.map((p) => (
              <Fragment key={p.id}>
                <input type="hidden" name="productId" value={p.id} />
                <input type="hidden" name="productTitle" value={p.title} />
                <input type="hidden" name="productVendor" value={p.vendor} />
                <input type="hidden" name="productCategory" value={p.productType} />
                <input type="hidden" name="productOriginalDescription" value={p.descriptionHtml} />
              </Fragment>
            ))}
            <button
              type="submit"
              className="admin-btn admin-btn--primary"
              disabled={isBusy}
              onClick={stampBatchId(formatBatchIdRef)}
            >
              {isBusy && busyBatchKind === 'format' && <span className="admin-spinner" aria-hidden="true" />}
              {isBusy && busyBatchKind === 'format'
                ? progressLabel('Arreglando…')
                : `Arreglar formato para ${nextFormatBatch.length} de ${unstructuredDescription.length}`}
            </button>
          </Form>
        )}
      </div>

      <div className="admin-card">
        <div style={{display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: 10}}>
          <strong>Completar con características y specs</strong>
          {introOnlyDescription.length > 0 && (
            <span className="admin-badge admin-badge--dry">{introOnlyDescription.length} solo con intro</span>
          )}
        </div>

        {introOnlyDescription.length > 0 && (
          <Form method="post" style={{marginTop: 14}}>
            <input type="hidden" name="intent" value="backfill-ai" />
            <input type="hidden" name="batchKind" value="enrich" />
            <input type="hidden" name="batchId" ref={enrichBatchIdRef} />
            {nextEnrichBatch.map((p) => (
              <Fragment key={p.id}>
                <input type="hidden" name="productId" value={p.id} />
                <input type="hidden" name="productTitle" value={p.title} />
                <input type="hidden" name="productVendor" value={p.vendor} />
                <input type="hidden" name="productCategory" value={p.productType} />
                <input type="hidden" name="productOriginalDescription" value={p.descriptionHtml} />
              </Fragment>
            ))}
            <button
              type="submit"
              className="admin-btn admin-btn--primary"
              disabled={isBusy}
              onClick={stampBatchId(enrichBatchIdRef)}
            >
              {isBusy && busyBatchKind === 'enrich' && <span className="admin-spinner" aria-hidden="true" />}
              {isBusy && busyBatchKind === 'enrich'
                ? progressLabel('Completando…')
                : `Completar ${nextEnrichBatch.length} de ${introOnlyDescription.length}`}
            </button>
          </Form>
        )}
      </div>
        </div>
      </details>

      <div className="admin-card" style={{display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 32}}>
        <div>
          <h2 style={{marginTop: 0}}>1. Producto</h2>
          {selected ? (
            <div style={{display: 'flex', alignItems: 'center', gap: 10, marginBottom: 14}}>
              {selected.image && (
                <img src={selected.image} alt="" style={{width: 44, height: 44, objectFit: 'cover', borderRadius: 8}} />
              )}
              <strong>{selected.title}</strong>
              <button
                type="button"
                className="admin-btn admin-btn--outline"
                onClick={() => setSelected(null)}
                style={{marginLeft: 'auto'}}
              >
                Cambiar
              </button>
            </div>
          ) : (
            <div style={{position: 'relative', marginBottom: 14}}>
              <input
                type="text"
                placeholder="Busca un producto por nombre…"
                value={query}
                onChange={(e) => setQuery(e.target.value)}
              />
              {matches.length > 0 && (
                <div
                  style={{
                    position: 'absolute', top: '100%', left: 0, right: 0, zIndex: 5,
                    background: 'var(--surface)', border: '1px solid var(--border)',
                    borderRadius: 8, boxShadow: 'var(--shadow-lg)', maxHeight: 280, overflowY: 'auto',
                  }}
                >
                  {matches.map((p) => (
                    <button
                      type="button"
                      key={p.id}
                      onClick={() => selectProduct(p)}
                      style={{
                        display: 'flex', alignItems: 'center', gap: 10, width: '100%', padding: '8px 12px',
                        background: 'none', border: 'none', textAlign: 'left', cursor: 'pointer',
                      }}
                    >
                      {p.image && (
                        <img src={p.image} alt="" style={{width: 32, height: 32, objectFit: 'cover', borderRadius: 6}} />
                      )}
                      {p.title}
                    </button>
                  ))}
                </div>
              )}
            </div>
          )}

          {hadUnrecognizedDescription && selected && (
            <div style={{marginBottom: 14}}>
              <p className="admin-hint">No se pudo precargar — aquí tienes el texto actual para copiar a mano.</p>
              <details style={{marginTop: 8}}>
                <summary style={{cursor: 'pointer', fontWeight: 600, fontSize: '.85rem'}}>
                  Ver descripción actual
                </summary>
                <div
                  style={{
                    marginTop: 8, padding: 14, border: '1px solid #e4e4e8', borderRadius: 8,
                    background: '#fafafb', maxHeight: 320, overflowY: 'auto', fontSize: '.88rem',
                  }}
                  dangerouslySetInnerHTML={{__html: selected.descriptionHtml}}
                />
              </details>
            </div>
          )}

          <h2>2. Introducción</h2>
          <textarea
            rows={3}
            placeholder="2-4 frases: qué es el producto y para quién"
            value={intro}
            onChange={(e) => setIntro(e.target.value)}
          />

          <h2>3. Características destacadas</h2>
          {features.map((f, i) => (
            <div key={i} style={{display: 'grid', gridTemplateColumns: '60px 1fr auto', gap: 8, marginBottom: 8}}>
              <input
                type="text"
                placeholder="(opcional)"
                value={f.icon}
                onChange={(e) => {
                  const next = [...features];
                  next[i] = {...next[i], icon: e.target.value};
                  setFeatures(next);
                }}
              />
              <div>
                <input
                  type="text"
                  placeholder="Título corto"
                  value={f.title}
                  onChange={(e) => {
                    const next = [...features];
                    next[i] = {...next[i], title: e.target.value};
                    setFeatures(next);
                  }}
                  style={{marginBottom: 4}}
                />
                <input
                  type="text"
                  placeholder="1-2 frases explicando el beneficio"
                  value={f.text}
                  onChange={(e) => {
                    const next = [...features];
                    next[i] = {...next[i], text: e.target.value};
                    setFeatures(next);
                  }}
                />
              </div>
              <button
                type="button"
                className="admin-btn admin-btn--outline"
                onClick={() => setFeatures(features.filter((_, idx) => idx !== i))}
              >
                ✕
              </button>
            </div>
          ))}
          <button
            type="button"
            className="admin-btn admin-btn--outline"
            onClick={() => setFeatures([...features, {...EMPTY_FEATURE}])}
          >
            + Añadir característica
          </button>

          <h2>4. Vídeos de YouTube (opcional)</h2>
          {videos.map((v, i) => (
            <div key={i} style={{display: 'flex', gap: 8, marginBottom: 8}}>
              <input
                type="text"
                placeholder="youtube.com/watch?v=... o youtu.be/..."
                value={v}
                onChange={(e) => {
                  const next = [...videos];
                  next[i] = e.target.value;
                  setVideos(next);
                }}
                style={{flex: 1}}
              />
              <button
                type="button"
                className="admin-btn admin-btn--outline"
                onClick={() => setVideos(videos.filter((_, idx) => idx !== i))}
              >
                ✕
              </button>
            </div>
          ))}
          <button
            type="button"
            className="admin-btn admin-btn--outline"
            onClick={() => setVideos([...videos, ''])}
          >
            + Añadir vídeo
          </button>

          <h2>5. Especificaciones técnicas</h2>
          {specs.map((s, i) => (
            <div key={i} style={{display: 'grid', gridTemplateColumns: '1fr 1fr auto', gap: 8, marginBottom: 8}}>
              <input
                type="text"
                placeholder="Campo (ej. Peso)"
                value={s.label}
                onChange={(e) => {
                  const next = [...specs];
                  next[i] = {...next[i], label: e.target.value};
                  setSpecs(next);
                }}
              />
              <input
                type="text"
                placeholder="Valor (ej. 1,2 kg)"
                value={s.value}
                onChange={(e) => {
                  const next = [...specs];
                  next[i] = {...next[i], value: e.target.value};
                  setSpecs(next);
                }}
              />
              <button
                type="button"
                className="admin-btn admin-btn--outline"
                onClick={() => setSpecs(specs.filter((_, idx) => idx !== i))}
              >
                ✕
              </button>
            </div>
          ))}
          <button
            type="button"
            className="admin-btn admin-btn--outline"
            onClick={() => setSpecs([...specs, {...EMPTY_SPEC}])}
          >
            + Añadir especificación
          </button>

          <Form method="post" style={{marginTop: 24}}>
            <input type="hidden" name="productId" value={selected?.id ?? ''} />
            <input type="hidden" name="productHandle" value={selected?.handle ?? ''} />
            <input type="hidden" name="productTitle" value={selected?.title ?? ''} />
            <input type="hidden" name="intro" value={intro} />
            <input type="hidden" name="videosJson" value={JSON.stringify(videos)} />
            <input type="hidden" name="featuresJson" value={JSON.stringify(features)} />
            <input type="hidden" name="specsJson" value={JSON.stringify(specs)} />
            <button type="submit" className="admin-btn admin-btn--primary" disabled={isBusy || !selected}>
              Guardar en Shopify
            </button>
          </Form>

          {saveResult && !saveResult.ok && <p className="admin-msg--error">{saveResult.error}</p>}
          {saveResult?.ok && (
            <p className="admin-msg--ok">
              Guardado en "{saveResult.title}".{' '}
              <a href={`https://www.victorso.es/products/${saveResult.handle}`} target="_blank" rel="noreferrer">
                Ver producto
              </a>
            </p>
          )}
        </div>

        <div>
          <h2 style={{marginTop: 0}}>Vista previa</h2>
          <div
            style={{
              border: '1px solid var(--border)', borderRadius: 'var(--radius)', padding: 20,
              background: '#ffffff', color: '#17171a', maxHeight: '80vh', overflowY: 'auto',
            }}
            dangerouslySetInnerHTML={{__html: previewHtml}}
          />
        </div>
      </div>
    </AdminShell>
  );
}
