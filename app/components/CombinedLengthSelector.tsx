import {Link} from 'react-router';
import {Money} from '@shopify/hydrogen';
import type {MoneyV2} from '@shopify/hydrogen/storefront-api-types';

export type CombinedListingOption = {
  handle: string;
  value: string;
  order: number;
  price: Pick<MoneyV2, 'amount' | 'currencyCode'> | null;
  availableForSale: boolean;
};

/**
 * Sustituto casero de Shopify Combined Listings (ver
 * ~/lib/combinedListings.server.ts — esa app es solo de Shopify Plus). Cada
 * botón es un producto real distinto: no hay "variante seleccionada", es un
 * enlace normal a su propia ficha, así que el precio que se ve ahí siempre
 * es el precio real y en vivo de ESE producto en el momento de la carga —
 * nunca un número copiado aparte que se pueda quedar desactualizado.
 */
export function CombinedLengthSelector({
  optionName,
  options,
  currentHandle,
}: {
  optionName: string;
  options: CombinedListingOption[];
  currentHandle: string;
}) {
  if (options.length < 2) return null;

  return (
    <div className="option-select">
      <label>{optionName}</label>
      <div className="product-options-grid">
        {options.map((option) => {
          const selected = option.handle === currentHandle;
          return (
            <Link
              key={option.handle}
              to={`/products/${option.handle}`}
              prefetch="intent"
              className="product-options-item combined-option"
              style={{
                border: selected ? '1px solid #e30613' : '1px solid var(--border-strong)',
                opacity: option.availableForSale ? 1 : 0.5,
              }}
            >
              <span>{option.value}</span>
              {option.price && (
                <span className="combined-option__price">
                  <Money data={option.price} />
                </span>
              )}
            </Link>
          );
        })}
      </div>
    </div>
  );
}
