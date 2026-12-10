import {Icon} from '~/lib/icons';
import {useI18n} from '~/lib/i18n';
import {toggleWishlist, useWishlistHandles} from '~/lib/wishlist';

/** Corazón de favoritos, reutilizado en la tarjeta de producto (grid) y en
 * la ficha. stopPropagation/preventDefault porque normalmente vive dentro
 * de un <Link> a la ficha (ver ProductCard) — sin esto, pulsar el corazón
 * también navegaría al producto. */
export function WishlistButton({handle, className}: {handle: string; className?: string}) {
  const {t} = useI18n();
  const handles = useWishlistHandles();
  const active = handles.includes(handle);

  return (
    <button
      type="button"
      className={`wishlist-btn${active ? ' active' : ''}${className ? ` ${className}` : ''}`}
      aria-label={active ? t('wishlistRemove') : t('wishlistAdd')}
      aria-pressed={active}
      onClick={(e) => {
        e.preventDefault();
        e.stopPropagation();
        toggleWishlist(handle);
      }}
    >
      <Icon name="heart" />
    </button>
  );
}
