import {useLoaderData, Link} from 'react-router';
import type {Route} from './+types/collections._index';
import {useI18n} from '~/lib/i18n';
import {listCategoryCovers} from '~/lib/categoryCovers.server';
import {MENU_FRAGMENT} from '~/lib/fragments';
import {
  findCategoriesMenuItem,
  categoryGroups,
  subcategoriesOf,
  NAV_STANDALONE_HANDLES,
} from '~/lib/categoryMenu';

type CatalogItem = {
  id: string;
  handle: string;
  title: string;
  photo: {url: string; altText?: string | null} | null;
  hasCustomCover: boolean;
};

/** Todas las categorías reales, sin límite — la home solo enseña las 10
 * primeras (2 filas de 5); este es el destino de "Ver todas las
 * categorías" para cuando el catálogo crezca más allá de eso. Mismo
 * filtrado y carátulas que la home, para que se vea igual.
 *
 * Agrupadas por el mismo menú "Categorías" de Shopify (Admin > Contenido
 * > Navegación) que ya organiza el desplegable de la cabecera — ver
 * ~/lib/categoryMenu — en vez de un único listado alfabético plano: así
 * se ve la misma estructura en los dos sitios, y una colección nueva
 * que Víctor todavía no haya metido en ese menú no desaparece, solo cae
 * en "Sin clasificar" al final hasta que la añada allí (el mismo paso
 * que ya hace falta para que salga en el menú de arriba).
 */
export async function loader({context}: Route.LoaderArgs) {
  const {storefront} = context;
  const [{collections, menu}, categoryCovers] = await Promise.all([
    storefront.query(ALL_COLLECTIONS_QUERY, {
      variables: {headerMenuHandle: 'main-menu'},
    }),
    listCategoryCovers(context.env),
  ]);

  const items = collections.nodes
    .filter(
      (c) =>
        c.handle !== 'frontpage' &&
        c.handle !== 'novedades-destacadas-home' &&
        c.products.nodes.length > 0,
    )
    .map((c): CatalogItem => {
      const override = categoryCovers[c.handle];
      const withPhoto = c.products.nodes.filter((p) => p.featuredImage);
      const firstPhoto = withPhoto.length ? withPhoto[0].featuredImage ?? null : null;
      return {
        id: c.id,
        handle: c.handle,
        title: c.title,
        photo: override ? {url: override, altText: c.title} : firstPhoto,
        hasCustomCover: Boolean(override),
      };
    });

  const itemByHandle = new Map(items.map((i) => [i.handle, i]));
  const categoriesItem = findCategoriesMenuItem(menu);
  const placedHandles = new Set<string>(NAV_STANDALONE_HANDLES);

  // Igual que en la barra: cada una es su propia sección, con su propio
  // nombre (ej. OUTLET), en vez de caer en "Sin clasificar" solo porque
  // no cuelga del menú "Categorías".
  const standaloneGroups = NAV_STANDALONE_HANDLES.map((handle) => {
    const item = itemByHandle.get(handle);
    return item ? {title: item.title, items: [item]} : null;
  }).filter((g): g is {title: string; items: CatalogItem[]} => g !== null);

  const groups = categoryGroups(categoriesItem)
    .map((group) => {
      placedHandles.add(group.handle);
      const subs = subcategoriesOf(categoriesItem, group.handle)
        .map((sub) => {
          const item = itemByHandle.get(sub.handle);
          if (!item) return null;
          placedHandles.add(sub.handle);
          return item;
        })
        .filter((i): i is CatalogItem => i !== null);
      // El grupo puede tener productos propios además de subcategorías
      // (p.ej. Alphatheta & Pioneer DJ) — se enseña como una tarjeta más
      // dentro de su propia sección, en vez de perderse.
      const own = itemByHandle.get(group.handle);
      const tiles = own ? [own, ...subs] : subs;
      return tiles.length > 0 ? {title: group.title, items: tiles} : null;
    })
    .filter((g): g is {title: string; items: CatalogItem[]} => g !== null);

  // Lo que no está colgado de ninguna categoría del menú — nunca debe
  // desaparecer solo porque Víctor aún no lo haya organizado allí.
  const unclassified = items.filter((i) => !placedHandles.has(i.handle));

  return {groups: [...groups, ...standaloneGroups], unclassified};
}

export const meta: Route.MetaFunction = () => {
  const description =
    'Todas las categorías de Victor So Professional: DJ, sonido, iluminación, flightcases, material de estudio y cables profesionales.';
  return [
    {title: 'Todas las categorías — Victor So Professional'},
    {name: 'description', content: description},
    {tagName: 'link', rel: 'canonical', href: 'https://www.victorso.es/collections'},
    {property: 'og:type', content: 'website'},
    {property: 'og:title', content: 'Todas las categorías — Victor So Professional'},
    {property: 'og:description', content: description},
    {property: 'og:url', content: 'https://www.victorso.es/collections'},
    {name: 'twitter:card', content: 'summary'},
    {name: 'twitter:title', content: 'Todas las categorías — Victor So Professional'},
    {name: 'twitter:description', content: description},
  ];
};

function CategoryGrid({items}: {items: CatalogItem[]}) {
  return (
    <div className="catgrid-all">
      {items.map((c) => (
        <Link
          key={c.id}
          className={`catrow__card${c.hasCustomCover ? '' : ' catrow__card--plain'}`}
          to={`/collections/${c.handle}`}
        >
          {c.photo && <img src={c.photo.url} alt={c.photo.altText ?? c.title} loading="lazy" />}
          <span className="catrow__label">{c.title}</span>
        </Link>
      ))}
    </div>
  );
}

export default function AllCollections() {
  const {groups, unclassified} = useLoaderData<typeof loader>();
  const {t} = useI18n();

  return (
    <div className="section">
      <div className="container catgroups">
        <div className="section__head">
          <h1>{t('allCategoriesTitle')}</h1>
        </div>
        {groups.map((group) => (
          <section className="catgroup" key={group.title}>
            <h2 className="catgroup__title">{group.title}</h2>
            <CategoryGrid items={group.items} />
          </section>
        ))}
        {unclassified.length > 0 && (
          <section className="catgroup">
            <h2 className="catgroup__title">{t('allCategoriesUnsorted')}</h2>
            <CategoryGrid items={unclassified} />
          </section>
        )}
      </div>
    </div>
  );
}

const ALL_COLLECTIONS_QUERY = `#graphql
  query AllCollections(
    $country: CountryCode
    $language: LanguageCode
    $headerMenuHandle: String!
  ) @inContext(country: $country, language: $language) {
    menu(handle: $headerMenuHandle) {
      ...Menu
    }
    collections(first: 250, sortKey: TITLE) {
      nodes {
        id
        handle
        title
        products(first: 1) {
          nodes {
            id
            featuredImage {
              url
              altText
            }
          }
        }
      }
    }
  }
  ${MENU_FRAGMENT}
` as const;
