import {redirect, useLoaderData, Link, Await} from 'react-router';
import {Suspense, useState} from 'react';
import type {Route} from './+types/products.$handle';
import {
  getSelectedProductOptions,
  Analytics,
  useOptimisticVariant,
  getProductOptions,
  getAdjacentAndFirstAvailableVariants,
  useSelectedOptionInUrlParam,
} from '@shopify/hydrogen';
import {ProductPrice} from '~/components/ProductPrice';
import {ProductGallery} from '~/components/ProductGallery';
import {ProductForm} from '~/components/ProductForm';
import {ProductCard} from '~/components/ProductCard';
import {WishlistButton} from '~/components/WishlistButton';
import {CombinedLengthSelector, type CombinedListingOption} from '~/components/CombinedLengthSelector';
import {redirectIfHandleIsLocalized} from '~/lib/redirect';
import {PRODUCT_CARD_FRAGMENT, MENU_FRAGMENT} from '~/lib/fragments';
import {findCategoriesMenuItem, leafContext, groupByHandle} from '~/lib/categoryMenu';
import {Icon} from '~/lib/icons';
import {useI18n} from '~/lib/i18n';
import {getReviews} from '~/lib/productReviews.server';
import {ProductReviews, ReviewsRatingLine} from '~/components/ProductReviews';
import {jsonLdHtml} from '~/lib/jsonLd';
import {getCombinedListingForProduct, getCombinedListingForCover} from '~/lib/combinedListings.server';

export const meta: Route.MetaFunction = ({data}) => {
  const product = data?.product;
  const title = product?.title ?? '';
  const pageTitle = `${title} — Victor So Professional`;
  // La descripción real del producto puede venir con HTML o estar vacía
  // (muchos de los migrados desde LiveCommerce) — se limpia y se recorta al
  // tamaño que Google muestra, con un fallback genérico si no hay nada.
  const plainDescription = (product?.description || '').replace(/\s+/g, ' ').trim().slice(0, 160);
  const description = plainDescription || `${title} al mejor precio en Victor So Professional — tienda de equipos DJ y sonido profesional.`;
  const canonical = `https://www.victorso.es/products/${product?.handle ?? ''}`;
  const image = product?.images?.nodes?.[0]?.url;

  return [
    {title: pageTitle},
    {name: 'description', content: description},
    // Sin tagName: "link" esto se renderiza como <meta rel="canonical">,
    // que no es HTML válido y Google lo ignora — con esto sí sale como
    // <link rel="canonical">.
    {tagName: 'link', rel: 'canonical', href: canonical},
    {property: 'og:type', content: 'product'},
    {property: 'og:title', content: pageTitle},
    {property: 'og:description', content: description},
    {property: 'og:url', content: canonical},
    ...(image ? [{property: 'og:image', content: image}] : []),
    {name: 'twitter:card', content: 'summary_large_image'},
    {name: 'twitter:title', content: pageTitle},
    {name: 'twitter:description', content: description},
    ...(image ? [{name: 'twitter:image', content: image}] : []),
  ];
};

export async function loader(args: Route.LoaderArgs) {
  const criticalData = await loadCriticalData(args);
  const deferredData = loadDeferredData(args, criticalData.product.id);
  // Antes esto iba deferred (sin esperar) — pero para poder meter la nota
  // media en los datos estructurados Product/AggregateRating hace falta
  // tenerla ya en el HTML que ve Google, no solo tras hidratar en el
  // cliente. Firestore es rápido, así que esperarla aquí no se nota.
  const reviews = await getReviews(args.context.env, criticalData.product.id).catch(() => []);
  return {...deferredData, ...criticalData, reviews};
}

async function loadCriticalData({context, params, request}: Route.LoaderArgs) {
  const {handle} = params;
  const {storefront} = context;

  if (!handle) {
    throw new Error('Expected product handle to be defined');
  }

  const [{product}, {menu}] = await Promise.all([
    storefront.query(PRODUCT_QUERY, {
      variables: {handle, selectedOptions: getSelectedProductOptions(request)},
    }),
    storefront.query(CATEGORIES_MENU_QUERY),
  ]);

  if (!product?.id) {
    throw new Response(null, {status: 404});
  }

  redirectIfHandleIsLocalized(request, {handle, data: product});

  // Si este producto es la "portada" de un listado combinado (ver
  // ~/lib/combinedListings.server.ts), su ficha nunca se enseña de
  // verdad — salta sola a la del primer producto real del grupo por
  // orden. La portada existe solo para quedarse visible en su categoría
  // representando a todo el grupo (fotos copiadas del primero, ver
  // admin-interno/combinados.tsx).
  const cover = await getCombinedListingForCover(context.env, product.id).catch(() => null);
  if (cover) {
    const first = [...cover.data.items].sort((a, b) => a.order - b.order)[0];
    if (first && first.handle !== handle) {
      throw redirect(`/products/${first.handle}`);
    }
  }

  // A qué categoría/subcategoría pertenece (para el breadcrumb) — un
  // producto puede estar en varias colecciones (por ejemplo también en
  // "frontpage" o en "novedades-destacadas-home", que no son categorías
  // reales del menú), así que se prueban en orden hasta dar con una que
  // sí lo sea. Prioridad a una coincidencia de subcategoría (más
  // específica) sobre una de categoría principal "bare".
  const categoriesItem = findCategoriesMenuItem(menu);
  let category: {group: {title: string; handle: string}; sub?: {title: string; handle: string}} | null = null;
  for (const {handle: collectionHandle} of product.collections.nodes) {
    const leaf = leafContext(categoriesItem, collectionHandle);
    if (leaf) {
      category = {group: leaf.group, sub: leaf.sub};
      break;
    }
  }
  if (!category) {
    for (const {handle: collectionHandle} of product.collections.nodes) {
      const group = groupByHandle(categoriesItem, collectionHandle);
      if (group) {
        category = {group};
        break;
      }
    }
  }

  const combined = await loadCombinedListing(context, product.id).catch((error) => {
    console.error('[products.$handle] combined listing', error);
    return null;
  });

  return {product, category, combined};
}

/** Ver ~/lib/combinedListings.server.ts — sustituto casero de Shopify
 * Combined Listings (solo disponible en Plus). Si este producto pertenece a
 * un grupo, pide el precio/disponibilidad EN VIVO de cada producto
 * hermano — nunca se guarda un precio propio aparte, así que no hay nada
 * que se pueda desincronizar del real. */
async function loadCombinedListing(
  context: Route.LoaderArgs['context'],
  productId: string,
): Promise<{optionName: string; options: CombinedListingOption[]} | null> {
  const group = await getCombinedListingForProduct(context.env, productId);
  if (!group || group.data.items.length < 2) return null;

  const ids = group.data.items.map((item) => item.productId);
  const {nodes} = await context.storefront.query<CombinedSiblingsResult>(COMBINED_SIBLINGS_QUERY, {variables: {ids}});

  const byId = new Map(nodes.filter((n): n is NonNullable<typeof n> => Boolean(n)).map((n) => [n.id, n]));

  const options: CombinedListingOption[] = group.data.items
    .map((item) => {
      const live = byId.get(item.productId);
      return {
        handle: live?.handle ?? item.handle,
        value: item.value,
        order: item.order,
        price: live?.selectedOrFirstAvailableVariant?.price ?? null,
        availableForSale: live?.selectedOrFirstAvailableVariant?.availableForSale ?? true,
      };
    })
    .sort((a, b) => a.order - b.order);

  return {optionName: group.data.optionName, options};
}

function loadDeferredData({context}: Route.LoaderArgs, productId: string) {
  const {storefront} = context;
  // Recomendaciones reales de Shopify para ESTE producto (mismo tipo/
  // vendor/comprado-junto-con), no una lista genérica de más vendidos de
  // toda la tienda — antes "También te puede interesar" podía enseñar
  // cualquier cosa sin relación con lo que se estaba mirando. Esto
  // obliga a esperar a loadCriticalData (hace falta el id del producto),
  // pero sigue yendo deferred/Suspense, así que no bloquea el pintado
  // inicial de la página.
  const related = storefront
    .query(RELATED_PRODUCTS_QUERY, {variables: {productId}})
    .catch(() => null);

  return {related};
}

export default function Product() {
  const {product, related, reviews, category, combined} = useLoaderData<typeof loader>();
  const [activeTab, setActiveTab] = useState<'description' | 'reviews'>('description');

  const selectedVariant = useOptimisticVariant(
    product.selectedOrFirstAvailableVariant,
    getAdjacentAndFirstAvailableVariants(product),
  );

  // Igual que en getVariantUrl (app/lib/variants.ts): "Title: Default Title"
  // es el placeholder interno de Shopify para productos sin variantes
  // reales — no debe aparecer en la URL. Sin este filtro, el hook de
  // Hydrogen lo metía solo al cargar la página, aunque se entrara por un
  // enlace limpio.
  const urlSelectedOptions = selectedVariant.selectedOptions.filter(
    (o) => !(o.name === 'Title' && o.value === 'Default Title'),
  );
  useSelectedOptionInUrlParam(urlSelectedOptions);

  const productOptions = getProductOptions({
    ...product,
    selectedOrFirstAvailableVariant: selectedVariant,
  });

  const {title, vendor, descriptionHtml} = product;
  const images = product.images.nodes;
  const {t} = useI18n();

  const canonicalUrl = `https://www.victorso.es/products/${product.handle}`;
  const productJsonLd = {
    '@context': 'https://schema.org',
    '@type': 'Product',
    name: title,
    description: (product.description || '').replace(/\s+/g, ' ').trim().slice(0, 500) || undefined,
    image: images.map((img) => img.url),
    sku: selectedVariant?.sku || undefined,
    brand: vendor ? {'@type': 'Brand', name: vendor} : undefined,
    offers: selectedVariant
      ? {
          '@type': 'Offer',
          url: canonicalUrl,
          priceCurrency: selectedVariant.price.currencyCode,
          price: selectedVariant.price.amount,
          availability: selectedVariant.availableForSale
            ? 'https://schema.org/InStock'
            : 'https://schema.org/OutOfStock',
          itemCondition: 'https://schema.org/NewCondition',
          // Campos "opcionales pero recomendados" para que la ficha sea
          // elegible como "ficha de comerciante" (Google Shopping/free
          // listings) — política real de la tienda: envío gratis desde
          // 149€ (si no, 6,99€) y devolución gratuita en 30 días.
          shippingDetails: {
            '@type': 'OfferShippingDetails',
            shippingRate: {'@type': 'MonetaryAmount', value: '6.99', currency: 'EUR'},
            shippingDestination: {'@type': 'DefinedRegion', addressCountry: 'ES'},
            deliveryTime: {
              '@type': 'ShippingDeliveryTime',
              handlingTime: {'@type': 'QuantitativeValue', minValue: 0, maxValue: 1, unitCode: 'DAY'},
              transitTime: {'@type': 'QuantitativeValue', minValue: 1, maxValue: 2, unitCode: 'DAY'},
            },
          },
          hasMerchantReturnPolicy: {
            '@type': 'MerchantReturnPolicy',
            applicableCountry: 'ES',
            returnPolicyCategory: 'https://schema.org/MerchantReturnFiniteReturnWindow',
            merchantReturnDays: 30,
            returnMethod: 'https://schema.org/ReturnByMail',
            returnFees: 'https://schema.org/FreeReturn',
          },
        }
      : undefined,
    ...(reviews.length > 0
      ? {
          aggregateRating: {
            '@type': 'AggregateRating',
            ratingValue: (reviews.reduce((sum, r) => sum + r.rating, 0) / reviews.length).toFixed(1),
            reviewCount: reviews.length,
          },
        }
      : {}),
  };

  // Categoría/subcategoría a la que pertenece este producto (ver
  // leafContext/groupByHandle en loadCriticalData) — null si no está en
  // ninguna categoría real del menú, y entonces el breadcrumb se queda
  // como antes (Inicio / Producto).
  const categoryCrumbs = category
    ? [
        {name: category.group.title, href: `/collections/${category.group.handle}`},
        ...(category.sub ? [{name: category.sub.title, href: `/collections/${category.sub.handle}`}] : []),
      ]
    : [];

  const breadcrumbJsonLd = {
    '@context': 'https://schema.org',
    '@type': 'BreadcrumbList',
    itemListElement: [
      {'@type': 'ListItem', position: 1, name: 'Inicio', item: 'https://www.victorso.es/'},
      ...categoryCrumbs.map((c, i) => ({
        '@type': 'ListItem',
        position: i + 2,
        name: c.name,
        item: `https://www.victorso.es${c.href}`,
      })),
      {'@type': 'ListItem', position: categoryCrumbs.length + 2, name: title, item: canonicalUrl},
    ],
  };

  return (
    <div>
      <script type="application/ld+json" dangerouslySetInnerHTML={{__html: jsonLdHtml(productJsonLd)}} />
      <script type="application/ld+json" dangerouslySetInnerHTML={{__html: jsonLdHtml(breadcrumbJsonLd)}} />
      <div className="breadcrumb container">
        <Link to="/">{t('breadcrumbHome')}</Link>{' '}
        {categoryCrumbs.map((c) => (
          <span key={c.href}>
            / <Link to={c.href}>{c.name}</Link>{' '}
          </span>
        ))}
        / {title}
      </div>
      <div className="pdp">
        <ProductGallery media={product.media.nodes} selectedVariantImage={selectedVariant?.image} />

        <div className="pdp__info">
          {vendor && <div className="pdp__vendor">{vendor}</div>}
          <div className="pdp__title-row">
            <h1 className="pdp__title">{title}</h1>
            <WishlistButton handle={product.handle} className="pdp__wishlist" />
          </div>
          <ReviewsRatingLine reviews={reviews} />

          <div className="pdp__price" id="pdpPrice">
            <ProductPrice
              price={selectedVariant?.price}
              compareAtPrice={selectedVariant?.compareAtPrice}
            />
          </div>

          {combined && (
            <CombinedLengthSelector
              optionName={combined.optionName}
              options={combined.options}
              currentHandle={product.handle}
            />
          )}

          <ProductForm
            productId={product.id}
            productOptions={productOptions}
            selectedVariant={selectedVariant}
          />

          <div className="pdp__perks">
            <div>
              <Icon name="truck" />
              <span>{t('perkShip')}</span>
            </div>
            <div>
              <Icon name="shield" />
              <span>{t('perkWarranty')}</span>
            </div>
            <div>
              <Icon name="returnArrow" />
              <span>{t('perkReturn')}</span>
            </div>
            <div>
              <Icon name="card" />
              <span>{t('perkSecure')}</span>
            </div>
          </div>
        </div>

        <div className="pdp__tabs">
          <div className="tabs__nav">
            <button
              className={activeTab === 'description' ? 'active' : ''}
              type="button"
              onClick={() => setActiveTab('description')}
            >
              {t('tabDescription')}
            </button>
            <button
              className={activeTab === 'reviews' ? 'active' : ''}
              type="button"
              onClick={() => setActiveTab('reviews')}
            >
              {t('tabReviews')} ({reviews.length})
            </button>
          </div>
          <div className={`tabs__panel${activeTab === 'description' ? ' active' : ''}`}>
            {descriptionHtml ? (
              <div className="pdp__desc" dangerouslySetInnerHTML={{__html: descriptionHtml}} />
            ) : (
              <p className="pdp__desc">{t('noDescription')}</p>
            )}
          </div>
          <div className={`tabs__panel${activeTab === 'reviews' ? ' active' : ''}`}>
            <ProductReviews
              productId={product.id}
              productHandle={product.handle}
              productTitle={title}
              reviews={reviews}
            />
          </div>
        </div>

        <Suspense fallback={null}>
          <Await resolve={related}>
            {(data) => {
              const items = (data?.productRecommendations ?? []).filter((p) => p.id !== product.id).slice(0, 4);
              if (!items.length) return null;
              return (
                <div className="related">
                  <div className="section__head">
                    <h2>{t('relatedProducts')}</h2>
                  </div>
                  <div className="prodgrid">
                    {items.map((p) => (
                      <ProductCard key={p.id} product={p} />
                    ))}
                  </div>
                </div>
              );
            }}
          </Await>
        </Suspense>
      </div>

      <Analytics.ProductView
        data={{
          products: [
            {
              id: product.id,
              title: product.title,
              price: selectedVariant?.price.amount || '0',
              vendor: product.vendor,
              variantId: selectedVariant?.id || '',
              variantTitle: selectedVariant?.title || '',
              quantity: 1,
            },
          ],
        }}
      />
    </div>
  );
}

const PRODUCT_VARIANT_FRAGMENT = `#graphql
  fragment ProductVariant on ProductVariant {
    availableForSale
    compareAtPrice {
      amount
      currencyCode
    }
    id
    image {
      __typename
      id
      url
      altText
      width
      height
    }
    price {
      amount
      currencyCode
    }
    product {
      title
      handle
    }
    quantityAvailable
    selectedOptions {
      name
      value
    }
    sku
    title
    unitPrice {
      amount
      currencyCode
    }
  }
` as const;

// Todo lo que Shopify admite subir a un producto (imágenes, vídeos propios,
// vídeos embebidos de YouTube/Vimeo y modelos 3D) comparte el mismo campo
// "media" en la Storefront API — un producto normal solo trae MediaImage,
// esto no cambia nada para esos, simplemente deja de ignorar el resto.
const PRODUCT_MEDIA_FRAGMENT = `#graphql
  fragment ProductMedia on Media {
    __typename
    alt
    mediaContentType
    previewImage {
      id
      url
      altText
      width
      height
    }
    ... on MediaImage {
      id
      image {
        id
        url
        altText
        width
        height
      }
    }
    ... on Video {
      id
      sources {
        url
        mimeType
        format
      }
    }
    ... on ExternalVideo {
      id
      embedUrl
      host
    }
    ... on Model3d {
      id
      sources {
        url
        mimeType
        format
      }
    }
  }
` as const;

const PRODUCT_FRAGMENT = `#graphql
  ${PRODUCT_MEDIA_FRAGMENT}
  fragment Product on Product {
    id
    title
    vendor
    handle
    descriptionHtml
    description
    encodedVariantExistence
    encodedVariantAvailability
    # Para el breadcrumb: a qué categoría/subcategoría del menú
    # "Categorías" pertenece este producto (ver leafContext/groupByHandle
    # en ~/lib/categoryMenu) — un producto puede estar en varias
    # colecciones, se prueban en orden hasta encontrar una que sí sea
    # una categoría real del menú.
    collections(first: 10) {
      nodes {
        handle
      }
    }
    images(first: 8) {
      nodes {
        id
        url
        altText
        width
        height
      }
    }
    # Galería completa (imágenes, vídeos subidos, vídeos de YouTube/Vimeo
    # y modelos 3D) — "images" de arriba solo trae fotos, así que la
    # galería (ProductGallery) usa este campo en su lugar. Se deja
    # "images" tal cual porque lo siguen usando el meta/JSON-LD de arriba.
    media(first: 10) {
      nodes {
        ...ProductMedia
      }
    }
    options {
      name
      optionValues {
        name
        firstSelectableVariant {
          ...ProductVariant
        }
        swatch {
          color
          image {
            previewImage {
              url
            }
          }
        }
      }
    }
    selectedOrFirstAvailableVariant(selectedOptions: $selectedOptions, ignoreUnknownOptions: true, caseInsensitiveMatch: true) {
      ...ProductVariant
    }
    adjacentVariants (selectedOptions: $selectedOptions) {
      ...ProductVariant
    }
    seo {
      description
      title
    }
  }
  ${PRODUCT_VARIANT_FRAGMENT}
` as const;

// El árbol "Categorías" del menú de Shopify — ver ~/lib/categoryMenu y
// CATEGORIAS.md. Misma query que usa el header/las colecciones (MENU_FRAGMENT
// en ~/lib/fragments), pedida aparte aquí porque esta ruta no comparte el
// loader de la raíz.
const CATEGORIES_MENU_QUERY = `#graphql
  ${MENU_FRAGMENT}
  query CategoriesMenuProduct($country: CountryCode, $language: LanguageCode)
    @inContext(country: $country, language: $language) {
    menu(handle: "main-menu") {
      ...Menu
    }
  }
` as const;

const PRODUCT_QUERY = `#graphql
  query Product(
    $country: CountryCode
    $handle: String!
    $language: LanguageCode
    $selectedOptions: [SelectedOptionInput!]!
  ) @inContext(country: $country, language: $language) {
    product(handle: $handle) {
      ...Product
    }
  }
  ${PRODUCT_FRAGMENT}
` as const;

type CombinedSiblingsResult = {
  nodes: Array<{
    id: string;
    handle: string;
    selectedOrFirstAvailableVariant: {
      price: Pick<import('@shopify/hydrogen/storefront-api-types').MoneyV2, 'amount' | 'currencyCode'>;
      availableForSale: boolean;
    } | null;
  } | null>;
};

// nodes(ids:) (no products(query:)) porque lo que tenemos son ids
// concretos guardados por nosotros, no un filtro de búsqueda — y
// selectedOrFirstAvailableVariant con selectedOptions vacío porque estos
// cables no tienen variantes reales, un selectedOptions vacío ya devuelve
// la única variante que tienen.
const COMBINED_SIBLINGS_QUERY = `#graphql
  query CombinedSiblings($ids: [ID!]!, $country: CountryCode, $language: LanguageCode)
    @inContext(country: $country, language: $language) {
    nodes(ids: $ids) {
      ... on Product {
        id
        handle
        selectedOrFirstAvailableVariant(selectedOptions: [], ignoreUnknownOptions: true) {
          price { amount currencyCode }
          availableForSale
        }
      }
    }
  }
` as const;

const RELATED_PRODUCTS_QUERY = `#graphql
  ${PRODUCT_CARD_FRAGMENT}
  query RelatedProducts($productId: ID!, $country: CountryCode, $language: LanguageCode)
    @inContext(country: $country, language: $language) {
    productRecommendations(productId: $productId) {
      ...ProductCard
    }
  }
` as const;
