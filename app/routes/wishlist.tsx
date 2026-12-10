import {useEffect} from 'react';
import {Link, useFetcher} from 'react-router';
import type {Route} from './+types/wishlist';
import type {ProductCardFragment} from 'storefrontapi.generated';
import {ProductCard} from '~/components/ProductCard';
import {Icon} from '~/lib/icons';
import {useI18n} from '~/lib/i18n';
import {useWishlistHandles} from '~/lib/wishlist';

export const meta: Route.MetaFunction = () => [
  {title: 'Mis favoritos — Victor So Professional'},
  {name: 'robots', content: 'noindex'}, // contenido distinto por navegador (localStorage), no tiene sentido indexarlo
];

/** La lista de favoritos vive en localStorage (ver ~/lib/wishlist), así
 * que esta página no tiene loader de servidor: en el cliente se leen los
 * handles guardados y se piden los productos a /api/products-by-handles. */
export default function WishlistPage() {
  const {t} = useI18n();
  const handles = useWishlistHandles();
  const fetcher = useFetcher<{products: ProductCardFragment[]}>();

  // Vuelve a pedir los productos solo cuando cambia el CONJUNTO de handles
  // guardados, no en cada render — evita una petición de más si algo más
  // arriba se vuelve a renderizar sin que la lista cambie de verdad.
  const key = handles.slice().sort().join(',');
  useEffect(() => {
    if (handles.length === 0) return;
    fetcher.load(`/api/products-by-handles?handles=${encodeURIComponent(handles.join(','))}`);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key]);

  // Filtrado en vivo por los handles actuales: si se quita un favorito
  // desde esta misma página, desaparece al instante sin esperar a que
  // termine una nueva petición.
  const handleSet = new Set(handles);
  const products = (fetcher.data?.products ?? []).filter((p) => handleSet.has(p.handle));

  return (
    <div className="section">
      <div className="container">
        <div className="breadcrumb">
          <a href="/">{t('breadcrumbHome')}</a> / {t('wishlistTitle')}
        </div>
        <div className="wishlist-head">
          <span className="wishlist-head__icon">
            <Icon name="heart" />
          </span>
          <div>
            <h1>{t('wishlistTitle')}</h1>
            {handles.length > 0 && <p className="wishlist-head__count">{t('wishlistCount', handles.length)}</p>}
          </div>
        </div>
        {handles.length === 0 ? (
          <div className="empty-state wishlist-empty">
            <span className="wishlist-empty__icon">
              <Icon name="heart" />
            </span>
            <p>{t('wishlistEmpty')}</p>
            <Link className="btn btn--primary" to="/collections/all" prefetch="viewport">
              {t('wishlistBrowseCta')}
            </Link>
          </div>
        ) : (
          <div className="prodgrid">
            {products.map((product) => (
              <ProductCard key={product.id} product={product} />
            ))}
          </div>
        )}
      </div>
    </div>
  );
}
