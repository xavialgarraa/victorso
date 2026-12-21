import {Suspense} from 'react';
import {Await, NavLink} from 'react-router';
import type {FooterQuery, HeaderQuery} from 'storefrontapi.generated';
import {Icon} from '~/lib/icons';
import {useI18n} from '~/lib/i18n';
import {NewsletterForm} from '~/components/NewsletterForm';

interface FooterProps {
  footer: Promise<FooterQuery | null>;
  header: HeaderQuery;
  publicStoreDomain: string;
}

export function Footer({footer: footerPromise, header, publicStoreDomain}: FooterProps) {
  const {t} = useI18n();
  return (
    <footer className="footer">
      <NewsletterForm />
      <div className="container footer__grid">
        <div className="footer__col">
          <div className="logo logo--footer">
            <img
              src="https://www.victorso.com/victorso/uploads/imagenes/logos/Logo_WEB_Blanco2.png"
              alt={header.shop.name}
              width={176}
              height={42}
            />
          </div>
          <p>
            Empresa especializada en equipos de sonido, DJ, iluminación y material
            audiovisual de calidad profesional.
          </p>
          <div className="footer__social">
            <a
              href="https://www.instagram.com/victorsoprofessional/"
              target="_blank"
              rel="noopener noreferrer"
              aria-label="Instagram"
            >
              <Icon name="instagram" />
            </a>
            <a
              href="https://www.facebook.com/victorsoprofessional"
              target="_blank"
              rel="noopener noreferrer"
              aria-label="Facebook"
            >
              <Icon name="facebook" />
            </a>
            <a
              href="https://www.youtube.com/@VictorsoProfessional"
              target="_blank"
              rel="noopener noreferrer"
              aria-label="YouTube"
            >
              <Icon name="youtube" />
            </a>
            <a
              href="https://www.tiktok.com/@emilio.victorso"
              target="_blank"
              rel="noopener noreferrer"
              aria-label="TikTok"
            >
              <Icon name="tiktok" />
            </a>
          </div>
        </div>

        <div className="footer__col">
          <h4>{t('footerShop')}</h4>
          <NavLink to="/collections/all">Todos los productos</NavLink>
          <NavLink to="/marcas">{t('navBrands')}</NavLink>
          <NavLink to="/collections/outlet">{t('navOutlet')}</NavLink>
          <NavLink to="/blogs/noticias">Blog</NavLink>
          <Suspense>
            <Await resolve={footerPromise}>
              {(footer) => (
                <FooterMenu
                  menu={footer?.menu ?? null}
                  primaryDomainUrl={header.shop.primaryDomain?.url}
                  publicStoreDomain={publicStoreDomain}
                />
              )}
            </Await>
          </Suspense>
        </div>

        <div className="footer__col">
          <h4>{t('footerSupport')}</h4>
          <NavLink to="/quienes-somos">{t('navAbout')}</NavLink>
          <NavLink to="/instalaciones">{t('navInstalaciones')}</NavLink>
          <NavLink to="/policies/shipping-policy">{t('footerShipping')}</NavLink>
          <NavLink to="/policies/refund-policy">{t('footerReturns')}</NavLink>
          <NavLink to="/policies/terms-of-service">Términos de servicio</NavLink>
          <NavLink to="/policies/privacy-policy">Privacidad</NavLink>
        </div>

        <div className="footer__col">
          <h4>{t('footerContact')}</h4>
          <a href="tel:+34972364114">
            <Icon name="phone" />
            972 364 114
          </a>
          <a href="https://wa.me/34619406443" target="_blank" rel="noopener noreferrer">
            <Icon name="whatsapp" />
            WhatsApp Ventas
          </a>
          <a href="mailto:info@victorso.com">
            <Icon name="mail" />
            info@victorso.com
          </a>
          <a
            href="https://g.page/r/CRT_6qxQpVGpEBE/review"
            target="_blank"
            rel="noopener noreferrer"
            className="footer__review-link"
          >
            <Icon name="star" />
            {t('footerReview')}
          </a>
          {/* destination sin origin: Google Maps pide el origen a quien
              hace clic (su ubicación actual si la comparte) y traza la
              ruta hasta la tienda — nunca un mapa estático de la tienda
              sola. Funciona igual en el navegador y en la app de Maps. */}
          <a
            href="https://www.google.com/maps/dir/?api=1&destination=Avda.+Vila+de+Tossa+50-52,+17310+Lloret+de+Mar,+Girona"
            target="_blank"
            rel="noopener noreferrer"
          >
            <Icon name="pin" />
            {t('footerLocation')}
          </a>
          <p className="footer__hours">{t('footerHours')}</p>
        </div>
      </div>

      <div className="footer__bottom container">
        <p>© {new Date().getFullYear()} {header.shop.name}. {t('footerRights')}</p>
      </div>
    </footer>
  );
}

function FooterMenu({
  menu,
  primaryDomainUrl,
  publicStoreDomain,
}: {
  menu: FooterQuery['menu'] | null;
  primaryDomainUrl?: string;
  publicStoreDomain: string;
}) {
  if (!menu) return null;
  const items = menu.items;
  return (
    <>
      {items.map((item) => {
        if (!item.url) return null;
        const url =
          primaryDomainUrl &&
          (item.url.includes('myshopify.com') ||
            item.url.includes(publicStoreDomain) ||
            item.url.includes(primaryDomainUrl))
            ? new URL(item.url).pathname
            : item.url;
        const isExternal = !url.startsWith('/');
        return isExternal ? (
          <a href={url} key={item.id} target="_blank" rel="noopener noreferrer">
            {item.title}
          </a>
        ) : (
          <NavLink key={item.id} to={url}>
            {item.title}
          </NavLink>
        );
      })}
    </>
  );
}
