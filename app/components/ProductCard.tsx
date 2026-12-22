import {Link} from 'react-router';
import {Image, Money} from '@shopify/hydrogen';
import type {ProductCardFragment} from 'storefrontapi.generated';
import {AddToCartButton} from '~/components/AddToCartButton';
import {useAside} from '~/components/Aside';
import {WishlistButton} from '~/components/WishlistButton';
import {Icon} from '~/lib/icons';
import {useI18n} from '~/lib/i18n';
import {parseReviewStats} from '~/lib/reviewStats';
import {truncateToSentence} from '~/lib/text';
import {badgeKeyFromTags} from '~/lib/combinedListingsShared';

const LOW_STOCK_THRESHOLD = 3;

export function ProductCard({product}: {product: ProductCardFragment}) {
  const {t} = useI18n();
  const price = product.priceRange.minVariantPrice;
  const compareAtPrice = product.compareAtPriceRange?.minVariantPrice;
  const hasOffer =
    compareAtPrice && parseFloat(compareAtPrice.amount) > parseFloat(price.amount);
  const pct = hasOffer
    ? Math.round((1 - parseFloat(price.amount) / parseFloat(compareAtPrice.amount)) * 100)
    : 0;
  const variant = product.selectedOrFirstAvailableVariant;
  const {open} = useAside();
  // quantityAvailable puede venir null si la tienda no tiene activado
  // "hacer visible el inventario en la Storefront API" — en ese caso no se
  // muestra el aviso, pero tampoco rompe nada (en vez de 0 falso positivo).
  const qty = variant?.quantityAvailable;
  const lowStock = variant?.availableForSale && typeof qty === 'number' && qty > 0 && qty <= LOW_STOCK_THRESHOLD;
  const stats = parseReviewStats(product.reviewsMetafield?.value);
  // La "portada" de un listado combinado (ver combinedListings.server.ts)
  // lleva un tag puesto al crearla que dice qué varía dentro (medida,
  // color...) — así la tarjeta avisa de qué hay detrás, sin abrirla.
  const coverBadgeKey = badgeKeyFromTags(product.tags);

  return (
    <article className="pcard">
      <Link to={`/products/${product.handle}`} prefetch="intent">
        <div className="pcard__imgwrap">
          <WishlistButton handle={product.handle} className="pcard__wishlist" />
          {(hasOffer || !variant?.availableForSale || lowStock || coverBadgeKey) && (
            <div className="pcard__badges">
              {coverBadgeKey && <span className="badge badge--sizes">{t(coverBadgeKey)}</span>}
              {hasOffer && <span className="badge badge--offer">-{pct}%</span>}
              {!variant?.availableForSale && (
                <span className="badge badge--outlet">{t('outOfStock')}</span>
              )}
              {lowStock && <span className="badge badge--lowstock">{t('lowStock', qty)}</span>}
            </div>
          )}
          {product.featuredImage && (
            <Image
              data={product.featuredImage}
              aspectRatio="1/1"
              sizes="(min-width: 45em) 25vw, 50vw"
            />
          )}
        </div>
        <div className="pcard__body">
          {product.vendor && <div className="pcard__vendor">{product.vendor}</div>}
          <div className="pcard__title">{product.title}</div>
          {stats && (
            <div className="pcard__rating">
              <span className="stars">
                {Array.from({length: 5}).map((_, i) => (
                  <Icon key={i} name="star" className={i < Math.round(stats.average) ? 'is-on' : 'is-off'} />
                ))}
              </span>
              <span className="pcard__reviews">({stats.count})</span>
            </div>
          )}
          {/* Solo se ve en la vista de lista (en cuadrícula va oculto por
              CSS) — se corta en un punto de verdad en vez de a media
              palabra con "…", ver truncateToSentence. */}
          {product.description && (
            <p className="pcard__desc">{truncateToSentence(product.description, 170)}</p>
          )}
        </div>
      </Link>
      <div className="pcard__footer">
        <div className="pcard__price">
          {hasOffer && <span className="badge badge--offer pcard__pricebadge">-{pct}%</span>}
          <span className="now">
            <Money data={price} />
          </span>
          {hasOffer && (
            <span className="was">
              <Money data={compareAtPrice} />
            </span>
          )}
        </div>
        {variant?.availableForSale && (
          <AddToCartButton
            className="pcard__addbtn"
            lines={[{merchandiseId: variant.id, quantity: 1}]}
            onClick={() => open('cart')}
          >
            <Icon name="cart" />
          </AddToCartButton>
        )}
      </div>
    </article>
  );
}
