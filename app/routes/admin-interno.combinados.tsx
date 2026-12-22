import {Form, data, useActionData, useNavigation} from 'react-router';
import type {Route} from './+types/admin-interno.combinados';
import {requireAdminUser} from '~/lib/adminSession.server';
import {AdminShell} from '~/components/admin/AdminShell';
import {adminQuery} from '~/lib/shopifyAdmin.server';
import {
  COMBINED_LISTINGS_COLLECTION,
  listCombinedListings,
  type CombinedListingGroup,
  type CombinedListingItem,
} from '~/lib/combinedListings.server';
import {getDoc, setDoc, deleteDoc} from '~/lib/firestore.server';
import {
  getProductCollectionIds,
  removeProductFromCollections,
  addProductToCollections,
  syncProductImagesFrom,
} from '~/lib/shopifyProducts.server';

export const meta: Route.MetaFunction = () => {
  return [{title: 'Listados combinados — Panel interno'}];
};

export async function loader({request, context}: Route.LoaderArgs) {
  const {user, headers} = await requireAdminUser(request, context.env);
  const groups = await listCombinedListings(context.env);
  groups.sort((a, b) => a.data.optionName.localeCompare(b.data.optionName));
  return data({user, groups}, {headers});
}

type SearchResultProduct = {id: string; title: string; handle: string; status: string};

type ActionResult =
  | {intent: 'create-group'; ok: true}
  | {intent: 'create-group'; ok: false; error: string}
  | {intent: 'search-products'; ok: true; groupId: string; query: string; results: SearchResultProduct[]}
  | {intent: 'search-products'; ok: false; groupId: string; query: string; error: string}
  | {intent: 'add-item'; ok: true}
  | {intent: 'add-item'; ok: false; error: string}
  | {intent: 'save-items'; ok: true}
  | {intent: 'save-items'; ok: false; error: string}
  | {intent: 'set-cover'; ok: true}
  | {intent: 'set-cover'; ok: false; error: string}
  | {intent: 'remove-cover'; ok: true}
  | {intent: 'sync-cover-image'; ok: true}
  | {intent: 'sync-cover-image'; ok: false; error: string}
  | {intent: 'delete-group'; ok: true}
  | {intent: 'delete-group'; ok: false; error: string};

function slugify(raw: string): string {
  return raw
    .toLowerCase()
    .normalize('NFD')
    .replace(/[̀-ͯ]/g, '')
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '');
}

export async function action({request, context}: Route.ActionArgs) {
  const {headers} = await requireAdminUser(request, context.env);
  const formData = await request.formData();
  const intent = String(formData.get('intent') || '');

  if (intent === 'create-group') {
    const groupId = slugify(String(formData.get('groupId') || ''));
    const optionName = String(formData.get('optionName') || '').trim() || 'Longitud';
    if (!groupId) {
      return data<ActionResult>({intent: 'create-group', ok: false, error: 'Falta un id para el grupo.'}, {headers});
    }
    const existing = await getDoc<CombinedListingGroup>(context.env, COMBINED_LISTINGS_COLLECTION, groupId);
    if (existing) {
      return data<ActionResult>(
        {intent: 'create-group', ok: false, error: `Ya existe un grupo con el id "${groupId}".`},
        {headers},
      );
    }
    await setDoc(context.env, COMBINED_LISTINGS_COLLECTION, groupId, {optionName, items: []} satisfies CombinedListingGroup);
    return data<ActionResult>({intent: 'create-group', ok: true}, {headers});
  }

  if (intent === 'search-products') {
    const groupId = String(formData.get('groupId') || '');
    const query = String(formData.get('query') || '').trim();
    if (!query) {
      return data<ActionResult>(
        {intent: 'search-products', ok: false, groupId, query, error: 'Escribe algo para buscar.'},
        {headers},
      );
    }
    try {
      const result = await adminQuery<{products: {nodes: SearchResultProduct[]}}>(
        context.env,
        `query SearchProducts($q: String!) {
          products(first: 10, query: $q) { nodes { id title handle status } }
        }`,
        {q: `title:*${query.replace(/[":]/g, '')}*`},
      );
      return data<ActionResult>(
        {intent: 'search-products', ok: true, groupId, query, results: result.products.nodes},
        {headers},
      );
    } catch (error) {
      return data<ActionResult>(
        {
          intent: 'search-products',
          ok: false,
          groupId,
          query,
          error: error instanceof Error ? error.message : 'Error desconocido.',
        },
        {headers},
      );
    }
  }

  if (intent === 'add-item') {
    const groupId = String(formData.get('groupId') || '');
    const productId = String(formData.get('productId') || '');
    const handle = String(formData.get('handle') || '');
    const title = String(formData.get('title') || '');
    const value = String(formData.get('value') || '').trim();
    const order = Number(formData.get('order') || '0');
    if (!value) {
      return data<ActionResult>({intent: 'add-item', ok: false, error: 'Falta el valor que verá el cliente (ej. "1 m").'}, {headers});
    }
    const group = await getDoc<CombinedListingGroup>(context.env, COMBINED_LISTINGS_COLLECTION, groupId);
    if (!group) {
      return data<ActionResult>({intent: 'add-item', ok: false, error: 'No se encontró el grupo.'}, {headers});
    }
    const items: CombinedListingItem[] = (group.items ?? []).filter((i) => i.productId !== productId);
    const newItem: CombinedListingItem = {productId, handle, title, value, order: Number.isFinite(order) ? order : 0};

    // Cada producto que se añade a un grupo deja de salir en su categoría
    // de siempre — para eso está la "portada" (ver intent set-cover más
    // abajo), que es la que se queda visible representando al grupo entero.
    try {
      const collectionIds = await getProductCollectionIds(context.env, productId);
      if (collectionIds.length > 0) {
        await removeProductFromCollections(context.env, productId, collectionIds);
        newItem.hiddenFromCollectionIds = collectionIds;
      }
    } catch (error) {
      console.error('[admin-interno/combinados] add-item hide', productId, error);
    }

    items.push(newItem);
    await setDoc(context.env, COMBINED_LISTINGS_COLLECTION, groupId, {...group, items} satisfies CombinedListingGroup);
    return data<ActionResult>({intent: 'add-item', ok: true}, {headers});
  }

  if (intent === 'save-items') {
    // Un único formulario para toda la tabla: guarda de golpe el
    // orden/valor de todas las filas (antes había que ir fila a fila, y
    // reordenar bien varias a la vez era un lío de guardados sueltos). El
    // botón "Quitar" de una fila también manda este mismo formulario, solo
    // que además añade "removeProductId" — así los cambios en las demás
    // filas no se pierden al quitar una.
    const groupId = String(formData.get('groupId') || '');
    const group = await getDoc<CombinedListingGroup>(context.env, COMBINED_LISTINGS_COLLECTION, groupId);
    if (!group) {
      return data<ActionResult>({intent: 'save-items', ok: false, error: 'No se encontró el grupo.'}, {headers});
    }
    const productIds = formData.getAll('productId').map(String);
    const values = formData.getAll('value').map(String);
    const orders = formData.getAll('order').map(String);
    const removeProductId = String(formData.get('removeProductId') || '');

    const existingById = new Map((group.items ?? []).map((item) => [item.productId, item]));
    const items: CombinedListingItem[] = [];
    for (let i = 0; i < productIds.length; i++) {
      const productId = productIds[i];
      if (productId === removeProductId) continue;
      const existing = existingById.get(productId);
      if (!existing) continue;
      items.push({...existing, value: (values[i] ?? '').trim(), order: Number(orders[i]) || 0});
    }

    if (removeProductId) {
      // Si el que se quita del grupo estaba oculto de sus colecciones, se
      // le devuelve el sitio de siempre — ya no es "una variante", es un
      // producto normal otra vez.
      const removed = existingById.get(removeProductId);
      if (removed?.hiddenFromCollectionIds?.length) {
        await addProductToCollections(context.env, removeProductId, removed.hiddenFromCollectionIds).catch((error) =>
          console.error('[admin-interno/combinados] save-items restore', removeProductId, error),
        );
      }
    }

    await setDoc(context.env, COMBINED_LISTINGS_COLLECTION, groupId, {...group, items} satisfies CombinedListingGroup);
    return data<ActionResult>({intent: 'save-items', ok: true}, {headers});
  }

  if (intent === 'set-cover') {
    // La "portada": un producto aparte (no tiene por qué ser ninguno de los
    // del grupo) que se deja visible en su categoría representando el tipo
    // de cable entero. Su propia ficha nunca se enseña de verdad — ver el
    // redirect en products.$handle.tsx — así que sus fotos se copian aquí
    // mismo del primer producto del grupo (por orden), para que la tarjeta
    // en la categoría se vea bien.
    const groupId = String(formData.get('groupId') || '');
    const productId = String(formData.get('productId') || '');
    const handle = String(formData.get('handle') || '');
    const title = String(formData.get('title') || '');
    const group = await getDoc<CombinedListingGroup>(context.env, COMBINED_LISTINGS_COLLECTION, groupId);
    if (!group) {
      return data<ActionResult>({intent: 'set-cover', ok: false, error: 'No se encontró el grupo.'}, {headers});
    }
    await setDoc(
      context.env,
      COMBINED_LISTINGS_COLLECTION,
      groupId,
      {...group, cover: {productId, handle, title}} satisfies CombinedListingGroup,
    );
    const first = [...(group.items ?? [])].sort((a, b) => a.order - b.order)[0];
    if (first) {
      await syncProductImagesFrom(context.env, productId, first.productId).catch((error) =>
        console.error('[admin-interno/combinados] set-cover sync images', error),
      );
    }
    return data<ActionResult>({intent: 'set-cover', ok: true}, {headers});
  }

  if (intent === 'sync-cover-image') {
    const groupId = String(formData.get('groupId') || '');
    const group = await getDoc<CombinedListingGroup>(context.env, COMBINED_LISTINGS_COLLECTION, groupId);
    if (!group?.cover) {
      return data<ActionResult>({intent: 'sync-cover-image', ok: false, error: 'Este grupo no tiene portada.'}, {headers});
    }
    const first = [...(group.items ?? [])].sort((a, b) => a.order - b.order)[0];
    if (!first) {
      return data<ActionResult>({intent: 'sync-cover-image', ok: false, error: 'El grupo no tiene productos todavía.'}, {headers});
    }
    await syncProductImagesFrom(context.env, group.cover.productId, first.productId);
    return data<ActionResult>({intent: 'sync-cover-image', ok: true}, {headers});
  }

  if (intent === 'remove-cover') {
    const groupId = String(formData.get('groupId') || '');
    const group = await getDoc<CombinedListingGroup>(context.env, COMBINED_LISTINGS_COLLECTION, groupId);
    if (!group) {
      return data<ActionResult>({intent: 'remove-cover', ok: true}, {headers});
    }
    const {cover: _removed, ...rest} = group;
    await setDoc(context.env, COMBINED_LISTINGS_COLLECTION, groupId, rest as CombinedListingGroup);
    return data<ActionResult>({intent: 'remove-cover', ok: true}, {headers});
  }

  if (intent === 'delete-group') {
    const groupId = String(formData.get('groupId') || '');
    await deleteDoc(context.env, COMBINED_LISTINGS_COLLECTION, groupId);
    return data<ActionResult>({intent: 'delete-group', ok: true}, {headers});
  }

  return data<ActionResult>({intent: 'create-group', ok: false, error: 'Acción desconocida.'}, {headers});
}

export default function AdminCombinados({loaderData}: Route.ComponentProps) {
  const {user, groups} = loaderData;
  const actionData = useActionData<typeof action>();
  const navigation = useNavigation();
  const isBusy = navigation.state !== 'idle';

  const searchResult = actionData?.intent === 'search-products' ? actionData : null;
  const createError = actionData?.intent === 'create-group' && !actionData.ok ? actionData.error : null;
  const coverError = actionData?.intent === 'set-cover' && !actionData.ok ? actionData.error : null;
  const syncError = actionData?.intent === 'sync-cover-image' && !actionData.ok ? actionData.error : null;

  return (
    <AdminShell user={user} wide>
      <h1>Listados combinados</h1>
      <p style={{color: 'var(--text-muted)', fontSize: '.9rem', maxWidth: 720}}>
        Shopify Combined Listings (agrupar varios productos reales bajo un único selector, p. ej. longitud de cable)
        solo está disponible en Shopify Plus — esta tienda está en el plan Basic. Esto hace lo mismo a medida: enlaza
        productos que YA EXISTEN en Shopify, cada uno con su propio precio y stock. En la ficha del producto, el
        cliente ve un selector como el de una variante normal; al cambiar de medida salta a la ficha real de ese
        producto, así que el precio que ve siempre es el precio real y en vivo de ese producto. Cada producto que
        entra en un grupo se oculta solo de su categoría/colección — para que en el catálogo se vea un único &quot;tipo de
        cable&quot; en vez de una ficha por medida, asígnale al grupo una <b>portada</b>: un producto (puede ser nuevo,
        con el nombre genérico del tipo, o cualquiera de los que ya tengas) que se queda visible en su categoría y
        cuya ficha, al visitarla, salta sola a la del primer producto del grupo por orden.
      </p>

      <div className="admin-card">
        <h2 style={{marginTop: 0}}>Crear grupo nuevo</h2>
        <Form method="post" className="admin-form" style={{flexDirection: 'row', alignItems: 'flex-end', gap: 8, flexWrap: 'wrap'}}>
          <input type="hidden" name="intent" value="create-group" />
          <div>
            <label>
              Id interno
              <input type="text" name="groupId" placeholder="Ej. cable-xlr-emelec" required />
            </label>
          </div>
          <div>
            <label>
              Nombre de la opción (lo ve el cliente)
              <input type="text" name="optionName" placeholder="Ej. Longitud" defaultValue="Longitud" required />
            </label>
          </div>
          <button type="submit" className="admin-btn admin-btn--primary" disabled={isBusy}>
            Crear grupo
          </button>
        </Form>
        {createError && <p className="admin-msg--error">{createError}</p>}
      </div>

      {groups.length === 0 && (
        <p className="admin-hint">Todavía no hay ningún grupo creado.</p>
      )}

      {groups.map((group) => {
        const items = [...(group.data.items ?? [])].sort((a, b) => a.order - b.order);
        const showingSearch = searchResult && searchResult.groupId === group.id;
        const cover = group.data.cover;

        return (
          <div className="admin-card" key={group.id}>
            <div style={{display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 12}}>
              <h2 style={{margin: 0}}>
                {group.data.optionName} <code style={{fontWeight: 400, color: 'var(--text-muted)', fontSize: '.8rem'}}>{group.id}</code>
              </h2>
              <Form method="post" onSubmit={(e) => { if (!confirm(`¿Eliminar el grupo "${group.id}"? Los productos no se tocan, solo deja de agruparlos.`)) e.preventDefault(); }}>
                <input type="hidden" name="intent" value="delete-group" />
                <input type="hidden" name="groupId" value={group.id} />
                <button type="submit" className="admin-btn admin-btn--outline" disabled={isBusy}>
                  Eliminar grupo
                </button>
              </Form>
            </div>

            <div className="admin-hint" style={{display: 'flex', alignItems: 'center', gap: 10, marginTop: 10, flexWrap: 'wrap'}}>
              <strong style={{color: 'var(--text)'}}>Portada:</strong>
              {cover ? (
                <>
                  <span>{cover.title}</span>
                  <Form method="post" style={{display: 'inline'}}>
                    <input type="hidden" name="intent" value="sync-cover-image" />
                    <input type="hidden" name="groupId" value={group.id} />
                    <button type="submit" className="admin-btn admin-btn--outline" disabled={isBusy}>
                      Actualizar foto desde el primero
                    </button>
                  </Form>
                  <Form method="post" style={{display: 'inline'}}>
                    <input type="hidden" name="intent" value="remove-cover" />
                    <input type="hidden" name="groupId" value={group.id} />
                    <button type="submit" className="admin-btn admin-btn--outline" disabled={isBusy}>
                      Quitar portada
                    </button>
                  </Form>
                </>
              ) : (
                <span>Sin asignar — búscala abajo y pulsa &quot;Usar como portada&quot;.</span>
              )}
            </div>
            {coverError && <p className="admin-msg--error">{coverError}</p>}
            {syncError && <p className="admin-msg--error">{syncError}</p>}

            {items.length === 0 ? (
              <p className="admin-hint" style={{marginTop: 12}}>Sin productos todavía — búscalos abajo y añádelos.</p>
            ) : (
              // Un único formulario para toda la tabla: cambia el orden o el
              // valor de las filas que quieras y pulsa "Guardar cambios" una
              // sola vez al final — antes había que guardar fila a fila, y
              // reordenar varias a la vez era un lío.
              <Form method="post">
                <input type="hidden" name="intent" value="save-items" />
                <input type="hidden" name="groupId" value={group.id} />
                <div style={{display: 'flex', justifyContent: 'flex-end', marginTop: 12}}>
                  <button type="submit" className="admin-btn admin-btn--primary" disabled={isBusy}>
                    Guardar cambios
                  </button>
                </div>
                <table className="admin-table" style={{marginTop: 8}}>
                  <thead>
                    <tr>
                      <th>Orden</th>
                      <th>Valor (lo ve el cliente)</th>
                      <th>Producto</th>
                      <th></th>
                    </tr>
                  </thead>
                  <tbody>
                    {items.map((item) => (
                      <tr key={item.productId}>
                        <td>
                          <input type="hidden" name="productId" value={item.productId} />
                          <input type="hidden" name="handle" value={item.handle} />
                          <input type="hidden" name="title" value={item.title} />
                          <input type="number" name="order" defaultValue={item.order} style={{width: 60}} />
                        </td>
                        <td>
                          <input type="text" name="value" defaultValue={item.value} style={{width: 90}} />
                        </td>
                        <td>{item.title}</td>
                        <td>
                          <button
                            type="submit"
                            name="removeProductId"
                            value={item.productId}
                            className="admin-btn admin-btn--outline"
                            disabled={isBusy}
                          >
                            Quitar
                          </button>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </Form>
            )}

            <Form
              method="post"
              className="admin-form"
              style={{flexDirection: 'row', alignItems: 'flex-end', gap: 8, marginTop: 16}}
            >
              <input type="hidden" name="intent" value="search-products" />
              <input type="hidden" name="groupId" value={group.id} />
              <div style={{flex: 1}}>
                <label>
                  Buscar producto por título
                  <input type="text" name="query" placeholder="Ej. CABLE XLR" defaultValue={showingSearch ? searchResult.query : ''} />
                </label>
              </div>
              <button type="submit" className="admin-btn admin-btn--outline" disabled={isBusy}>
                Buscar
              </button>
            </Form>

            {showingSearch && !searchResult.ok && <p className="admin-msg--error">{searchResult.error}</p>}
            {showingSearch && searchResult.ok && searchResult.results.length === 0 && (
              <p className="admin-hint">Sin resultados para &quot;{searchResult.query}&quot;.</p>
            )}
            {showingSearch && searchResult.ok && searchResult.results.length > 0 && (
              <table className="admin-table" style={{marginTop: 8}}>
                <thead>
                  <tr>
                    <th>Producto</th>
                    <th>Valor (ej. &quot;1 m&quot;)</th>
                    <th>Orden</th>
                    <th></th>
                  </tr>
                </thead>
                <tbody>
                  {searchResult.results.map((product) => {
                    const alreadyIn = items.some((i) => i.productId === product.id);
                    const isCover = cover?.productId === product.id;
                    return (
                      <tr key={product.id}>
                        <td>
                          {product.title} <span className="admin-badge admin-badge--dry">{product.status}</span>
                        </td>
                        <td colSpan={alreadyIn || isCover ? 3 : 1}>
                          {isCover ? (
                            <span className="admin-hint">Ya es la portada de este grupo.</span>
                          ) : alreadyIn ? (
                            <span className="admin-hint">Ya está en este grupo.</span>
                          ) : (
                            <div style={{display: 'flex', gap: 16, alignItems: 'center'}}>
                              <Form method="post" style={{display: 'flex', gap: 8, alignItems: 'center'}}>
                                <input type="hidden" name="intent" value="add-item" />
                                <input type="hidden" name="groupId" value={group.id} />
                                <input type="hidden" name="productId" value={product.id} />
                                <input type="hidden" name="handle" value={product.handle} />
                                <input type="hidden" name="title" value={product.title} />
                                <input type="text" name="value" placeholder="1 m" required style={{width: 90}} />
                                <input type="number" name="order" defaultValue={items.length + 1} style={{width: 70}} />
                                <button type="submit" className="admin-btn admin-btn--primary" disabled={isBusy}>
                                  Añadir
                                </button>
                              </Form>
                              <Form method="post">
                                <input type="hidden" name="intent" value="set-cover" />
                                <input type="hidden" name="groupId" value={group.id} />
                                <input type="hidden" name="productId" value={product.id} />
                                <input type="hidden" name="handle" value={product.handle} />
                                <input type="hidden" name="title" value={product.title} />
                                <button type="submit" className="admin-btn admin-btn--outline" disabled={isBusy}>
                                  Usar como portada
                                </button>
                              </Form>
                            </div>
                          )}
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            )}
          </div>
        );
      })}
    </AdminShell>
  );
}
