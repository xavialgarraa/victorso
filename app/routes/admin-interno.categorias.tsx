import {useState} from 'react';
import {Form, data, useActionData, useLoaderData, useNavigation} from 'react-router';
import type {Route} from './+types/admin-interno.categorias';
import {requireAdminUser} from '~/lib/adminSession.server';
import {AdminShell} from '~/components/admin/AdminShell';
import {uploadImageToShopify} from '~/lib/shopifyFiles.server';
import {clearCategoryCover, listCategoryCovers, setCategoryCover} from '~/lib/categoryCovers.server';
import {MENU_FRAGMENT} from '~/lib/fragments';
import {categoryGroups, findCategoriesMenuItem, subcategoriesOf} from '~/lib/categoryMenu';

export const meta: Route.MetaFunction = () => {
  return [{title: 'Carátulas de categorías — Panel interno'}];
};

const ADMIN_CATEGORIES_QUERY = `#graphql
  ${MENU_FRAGMENT}
  query AdminCategories($country: CountryCode, $language: LanguageCode)
    @inContext(country: $country, language: $language) {
    collections(first: 150, sortKey: TITLE) {
      nodes {
        id
        handle
        title
        products(first: 1) {
          nodes { featuredImage { url } }
        }
      }
    }
    menu(handle: "main-menu") {
      ...Menu
    }
  }
` as const;

// Lista plana de productos para el selector "usar la foto de este
// producto" — mismo patrón que el picker de Hero (admin-interno.hero.tsx).
const ADMIN_PRODUCTS_QUERY = `#graphql
  query AdminCategoriesProducts($country: CountryCode, $language: LanguageCode)
    @inContext(country: $country, language: $language) {
    products(first: 250, sortKey: TITLE) {
      nodes { handle title vendor featuredImage { url } }
    }
  }
` as const;

type CategoryRow = {
  handle: string;
  title: string;
  level: 'group' | 'sub' | 'other';
  overrideUrl: string | null;
  ownPhotoUrl: string | null;
  borrowedFrom: string | null;
};

type PickerProduct = {handle: string; title: string; vendor: string; image: string};

export async function loader({request, context}: Route.LoaderArgs) {
  const {user, headers} = await requireAdminUser(request, context.env);
  const [collectionsData, overrides, productsData] = await Promise.all([
    context.storefront.query(ADMIN_CATEGORIES_QUERY),
    listCategoryCovers(context.env),
    context.storefront.query(ADMIN_PRODUCTS_QUERY),
  ]);

  type CategoryInfo = {title: string; ownPhotoUrl: string | null};
  const byHandle = new Map<string, CategoryInfo>(
    collectionsData.collections.nodes
      .filter((c) => c.handle !== 'frontpage' && c.handle !== 'novedades-destacadas-home')
      .map((c): [string, CategoryInfo] => [
        c.handle,
        {title: c.title, ownPhotoUrl: c.products.nodes[0]?.featuredImage?.url ?? null},
      ]),
  );

  const categoriesItem = findCategoriesMenuItem(collectionsData.menu);
  const groups = categoryGroups(categoriesItem);

  function buildRow(handle: string, level: CategoryRow['level'], borrowCandidateHandles: string[]): CategoryRow | null {
    const info = byHandle.get(handle);
    if (!info) return null;
    byHandle.delete(handle);
    let ownPhotoUrl = info.ownPhotoUrl;
    let borrowedFrom: string | null = null;
    if (!ownPhotoUrl) {
      for (const candidate of borrowCandidateHandles) {
        const candidateInfo = collectionsData.collections.nodes.find((c) => c.handle === candidate);
        const img = candidateInfo?.products.nodes[0]?.featuredImage?.url;
        if (img) {
          ownPhotoUrl = img;
          borrowedFrom = candidate;
          break;
        }
      }
    }
    return {
      handle,
      title: info.title,
      level,
      overrideUrl: overrides[handle] ?? null,
      ownPhotoUrl,
      borrowedFrom,
    };
  }

  // Primero las categorías principales (en el orden del menú "Categorías"
  // de Shopify), cada una seguida de sus subcategorías — igual que se ven
  // organizadas en la web de verdad. Una categoría principal sin
  // productos propios (lo habitual: los productos solo se asignan a la
  // subcategoría concreta) toma prestada la foto de su primera
  // subcategoría con foto, para no salir nunca en blanco teniendo
  // producto de sobra dentro.
  const categories: CategoryRow[] = [];
  for (const group of groups) {
    const subs = subcategoriesOf(categoriesItem, group.handle);
    const groupRow = buildRow(group.handle, 'group', subs.map((s) => s.handle));
    if (groupRow) categories.push(groupRow);
    for (const sub of subs) {
      const subRow = buildRow(sub.handle, 'sub', []);
      if (subRow) categories.push(subRow);
    }
  }
  // Lo que quede (colecciones que existen en Shopify pero no están
  // enganchadas al menú "Categorías" todavía) va al final, por si acaso
  // — mejor que desaparezcan de este panel sin avisar.
  for (const handle of Array.from(byHandle.keys())) {
    const row = buildRow(handle, 'other', []);
    if (row) categories.push(row);
  }

  const products: PickerProduct[] = productsData.products.nodes.map((p): PickerProduct => ({
    handle: p.handle,
    title: p.title,
    vendor: p.vendor,
    image: p.featuredImage?.url ?? '',
  }));

  return data({user, categories, products}, {headers});
}

type ActionResult =
  | {intent: 'set'; ok: true; handle: string}
  | {intent: 'set'; ok: false; handle: string; error: string}
  | {intent: 'clear'; ok: true};

export async function action({request, context}: Route.ActionArgs) {
  const {headers} = await requireAdminUser(request, context.env);
  const formData = await request.formData();
  const intent = String(formData.get('intent') || '');
  const handle = String(formData.get('handle') || '');

  if (intent === 'set') {
    const file = formData.get('image');
    const productHandle = String(formData.get('productHandle') || '').trim();
    try {
      let imageUrl: string;
      if (file instanceof File && file.size > 0) {
        imageUrl = await uploadImageToShopify(context.env, file);
      } else if (productHandle) {
        const result = await context.storefront.query(
          `#graphql
            query AdminCategoryCoverProductImage($handle: String!) {
              product(handle: $handle) { featuredImage { url } }
            }
          `,
          {variables: {handle: productHandle}},
        );
        if (!result.product?.featuredImage?.url) {
          return data<ActionResult>(
            {intent: 'set', ok: false, handle, error: 'Ese producto no tiene foto.'},
            {headers},
          );
        }
        imageUrl = result.product.featuredImage.url;
      } else {
        return data<ActionResult>(
          {intent: 'set', ok: false, handle, error: 'Elige una imagen o un producto.'},
          {headers},
        );
      }
      await setCategoryCover(context.env, handle, imageUrl);
      return data<ActionResult>({intent: 'set', ok: true, handle}, {headers});
    } catch (error) {
      console.error('[admin-interno/categorias] set', error);
      return data<ActionResult>(
        {intent: 'set', ok: false, handle, error: error instanceof Error ? error.message : 'Error desconocido.'},
        {headers},
      );
    }
  }

  if (intent === 'clear') {
    await clearCategoryCover(context.env, handle);
    return data<ActionResult>({intent: 'clear', ok: true}, {headers});
  }

  return data<ActionResult>({intent: 'clear', ok: true}, {headers});
}

function CategoryCoverForm({
  c,
  products,
  isBusy,
  error,
}: {
  c: CategoryRow;
  products: PickerProduct[];
  isBusy: boolean;
  error?: string;
}) {
  const [productHandle, setProductHandle] = useState('');

  return (
    <Form method="post" encType="multipart/form-data" style={{display: 'flex', gap: 6, alignItems: 'center', flexWrap: 'wrap'}}>
      <input type="hidden" name="intent" value="set" />
      <input type="hidden" name="handle" value={c.handle} />
      <input type="hidden" name="productHandle" value={productHandle} />
      <input type="file" name="image" accept="image/*" style={{width: 220}} />
      <span className="admin-hint">o</span>
      <input
        type="text"
        list={`cat-products-${c.handle}`}
        placeholder="Usar foto de un producto…"
        value={productHandle}
        onChange={(e) => setProductHandle(e.target.value)}
        style={{width: 200, padding: '6px 8px', border: '1px solid #d8d8de', borderRadius: 8, fontSize: '.8rem'}}
      />
      <datalist id={`cat-products-${c.handle}`}>
        {products.map((p) => (
          <option key={p.handle} value={p.handle} label={`${p.title} — ${p.vendor}`} />
        ))}
      </datalist>
      <button type="submit" className="admin-btn admin-btn--outline" disabled={isBusy}>
        Usar
      </button>
      {error && <p className="admin-msg--error" style={{width: '100%', margin: 0}}>{error}</p>}
    </Form>
  );
}

export default function AdminCategorias() {
  const {user, categories, products} = useLoaderData<typeof loader>();
  const actionData = useActionData<typeof action>();
  const navigation = useNavigation();
  const isBusy = navigation.state !== 'idle';

  return (
    <AdminShell user={user} wide>
      <h1>Carátulas de categorías</h1>
      <p style={{color: 'var(--text-muted)', fontSize: '.9rem'}}>
        Categorías principales primero, con sus subcategorías debajo — mismo orden que en la web. Sin carátula fija,
        se usa la foto de un producto real de esa categoría (si la categoría principal no tiene productos propios,
        se presta la foto de una de sus subcategorías, para que nunca salga en blanco). También puedes fijar la foto
        de un producto concreto sin subir ningún archivo.
      </p>

      <div className="admin-card">
        <div className="hero-admin__list">
          {categories.map((c) => (
            <div
              key={c.handle}
              className="hero-admin__card"
              style={{
                gridTemplateColumns: '64px 1fr auto',
                marginLeft: c.level === 'sub' ? 24 : 0,
                background: c.level === 'group' ? 'var(--surface-2, #f7f6f3)' : undefined,
              }}
            >
              <img
                src={c.overrideUrl ?? c.ownPhotoUrl ?? ''}
                alt=""
                style={{width: 64, height: 48, objectFit: 'cover', borderRadius: 8, background: 'var(--img-bg)'}}
              />
              <div>
                <div className="hero-admin__title">
                  {c.level === 'sub' ? '— ' : ''}
                  {c.title}
                </div>
                <span className="hero-admin__link">
                  {c.overrideUrl
                    ? 'Carátula fija'
                    : c.borrowedFrom
                    ? `Foto prestada de su subcategoría "${c.borrowedFrom}"`
                    : c.ownPhotoUrl
                    ? 'Foto aleatoria de un producto propio'
                    : 'Sin productos ni foto todavía'}
                </span>
              </div>
              <div style={{display: 'flex', gap: 8, alignItems: 'center'}}>
                <CategoryCoverForm
                  c={c}
                  products={products}
                  isBusy={isBusy}
                  error={actionData?.intent === 'set' && !actionData.ok && actionData.handle === c.handle ? actionData.error : undefined}
                />
                {c.overrideUrl && (
                  <Form method="post">
                    <input type="hidden" name="intent" value="clear" />
                    <input type="hidden" name="handle" value={c.handle} />
                    <button type="submit" className="admin-btn admin-btn--danger" disabled={isBusy}>
                      Quitar
                    </button>
                  </Form>
                )}
              </div>
            </div>
          ))}
        </div>
      </div>
    </AdminShell>
  );
}
