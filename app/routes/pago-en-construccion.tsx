import {Link} from 'react-router';
import type {Route} from './+types/pago-en-construccion';
import {Icon} from '~/lib/icons';

export const meta: Route.MetaFunction = () => {
  return [
    {title: 'Pagos en construcción — Victor So Professional'},
    {name: 'robots', content: 'noindex, nofollow'},
  ];
};

/**
 * A donde se manda a quien intenta pagar de verdad (botón "Finalizar
 * compra" del carrito — ver CartCheckoutActions en CartSummary.tsx — y el
 * enlace directo /cart/<variante>:<cantidad>, ver cart.$lines.tsx) mientras
 * la tienda no esté lista para cobrar pedidos online de verdad. El resto
 * de la web (navegar, añadir al carrito, ver precios) funciona con
 * normalidad — esto NO es el aviso "Página en construcción" de toda la
 * web (ese se quitó, ver PageLayout.tsx), es solo el último paso.
 */
export default function PagoEnConstruccion() {
  return (
    <div className="error-page">
      <div className="error-page__card">
        <img className="error-page__logo" src="/assets/logo-icon.png" alt="Victor So Professional" width={56} height={46} />
        <span className="construction-page__icon"><Icon name="wrench" /></span>
        <p className="error-page__code">En construcción</p>
        <h1>Todavía no podemos cobrar pedidos online</h1>
        <p>
          Estamos terminando de preparar la tienda — de momento no se puede completar el pago desde
          aquí. Vuelve a pasarte pronto, o escríbenos mientras tanto y te lo gestionamos a mano.
        </p>
        <div className="error-page__actions">
          <Link className="btn btn--primary" to="/">Volver a la tienda</Link>
          <Link className="btn btn--outline" to="/collections/all">Seguir viendo productos</Link>
        </div>
        <div className="construction-page__contact">
          <a href="tel:+34972364114"><Icon name="phone" /> 972 364 114</a>
          <a href="https://wa.me/34619406443" target="_blank" rel="noreferrer"><Icon name="chat" /> WhatsApp</a>
        </div>
      </div>
    </div>
  );
}
