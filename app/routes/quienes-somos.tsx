import {Link, useLoaderData} from 'react-router';
import type {Route} from './+types/quienes-somos';
import {Image} from '@shopify/hydrogen';
import {Icon} from '~/lib/icons';
import {BrandsTicker} from '~/components/BrandsTicker';
import {QuoteForm} from '~/components/QuoteForm';
import {CountUp} from '~/components/CountUp';
import {RatingBadge, Testimonials} from '~/components/Testimonials';
import {useI18n} from '~/lib/i18n';

export const meta: Route.MetaFunction = () => {
  return [{title: 'Quiénes somos — Victor So Professional'}];
};

// El blog de Shopify ("Noticias", handle "noticias") se muestra aquí como
// un avance de las últimas entradas en vez de tener una sección de
// "/blog" aparte — a propósito, así pedido. El artículo completo sigue
// viviendo en /blogs/noticias/<handle> (rutas ya existentes del esqueleto
// de Hydrogen), este bloque solo enlaza ahí.
const ABOUT_BLOG_QUERY = `#graphql
  query AboutBlogPreview($language: LanguageCode) @inContext(language: $language) {
    blog(handle: "noticias") {
      handle
      articles(first: 3, sortKey: PUBLISHED_AT, reverse: true) {
        nodes {
          id
          title
          handle
          publishedAt
          image { id altText url width height }
        }
      }
    }
  }
` as const;

export async function loader({context}: Route.LoaderArgs) {
  const {blog} = await context.storefront.query(ABOUT_BLOG_QUERY, {cache: context.storefront.CacheShort()});
  return {articles: blog?.articles.nodes ?? []};
}

export default function AboutPage() {
  const {t} = useI18n();
  const {articles} = useLoaderData<typeof loader>();
  const waHref = `https://wa.me/34619406443`;
  return (
    <div>
      <div className="breadcrumb container">
        <Link to="/">{t('breadcrumbHome')}</Link> / {t('aboutTitle')}
      </div>

      <section className="section about-hero">
        <div className="container about-hero__grid">
          <div className="about-hero__info">
            <h1 className="section-title-lg">{t('aboutTitle')}</h1>
            <p className="about-hero__lede">{t('aboutLede')}</p>
            <p className="visit-text">{t('aboutHeroIntro')}</p>
            <div className="about-hero__actions">
              <a className="btn btn--primary" href={waHref} target="_blank" rel="noopener noreferrer">
                <Icon name="whatsapp" /> {t('aboutHeroWaCta')}
              </a>
              <a className="btn btn--outline" href="tel:+34972364114">
                <Icon name="phone" /> {t('aboutHeroCallCta')}
              </a>
            </div>
            <RatingBadge />
          </div>
          <div className="about-hero__photo">
            <img src="/assets/tienda-fachada.jpeg" alt="Fachada de la tienda Victor So Professional" loading="lazy" />
          </div>
        </div>
        <div className="storehero__scrollhint about-hero__scrollhint">
          <span className="storehero__scrollhint-circle"><Icon name="chevronDown" /></span>
          <span className="storehero__scrollhint-text">{t('scrollHint')}</span>
        </div>
      </section>

      <section className="section reveal">
        <div className="container">
          <div className="section__head">
            <h2>{t('aboutVisitTitle')}</h2>
          </div>
          <p className="visit-text">{t('aboutVisitText')}</p>
          <div className="visit-grid">
            <div className="visit-info">
              <div className="visit-info__contact">
                <div className="visit-info__row">
                  <Icon name="pin" />
                  <span>Avda. Vila de Tossa, 50-52, Lloret de Mar (Girona)</span>
                </div>
                <div className="visit-info__row">
                  <Icon name="phone" />
                  <a href="tel:+34972364114">972 364 114</a>
                </div>
                <div className="visit-info__row">
                  <Icon name="whatsapp" />
                  <a href="https://wa.me/34619406443" target="_blank" rel="noopener noreferrer">
                    WhatsApp
                  </a>
                </div>
              </div>
              <div className="visit-info__hours">
                <div className="visit-info__row">
                  <Icon name="checkCircle" />
                  <span>{t('footerHours')}</span>
                </div>
              </div>
              {/* destination sin origin: Google Maps pide el origen a quien
                  hace clic (su ubicación actual si la comparte) y traza la
                  ruta hasta la tienda, en vez del enlace estático de antes
                  que solo abría la ficha del lugar sin ninguna ruta. */}
              <a
                className="btn btn--primary visit-info__cta"
                href="https://www.google.com/maps/dir/?api=1&destination=Avda.+Vila+de+Tossa+50-52,+17310+Lloret+de+Mar,+Girona"
                target="_blank"
                rel="noopener noreferrer"
              >
                <Icon name="pin" /> {t('aboutVisitCta')}
              </a>
            </div>
            <div className="visit-map">
              <iframe
                src="https://www.google.com/maps?q=41.7040354,2.8498664&z=16&output=embed"
                loading="lazy"
                referrerPolicy="no-referrer-when-downgrade"
                allowFullScreen
                title="Ubicación de Victor So Professional"
              />
            </div>
          </div>
        </div>
      </section>

      <section className="section section--muted reveal">
        <div className="container">
          <div className="about-page__grid">
            <div className="about-page__text">
              <p>{t('aboutP1')}</p>
              <p>{t('aboutP2')}</p>
              <p>{t('aboutP3')}</p>
            </div>
            <div className="about-page__stats">
              <div className="about-stat">
                <span className="about-stat__num"><CountUp to={1987} /></span>
                <span>{t('aboutStatYear')}</span>
              </div>
              <div className="about-stat">
                <span className="about-stat__num"><CountUp to={35} prefix="+" /></span>
                <span>{t('aboutStatExp')}</span>
              </div>
              <div className="about-stat">
                <span className="about-stat__num"><CountUp to={100} suffix="%" /></span>
                <span>{t('aboutStatWarranty')}</span>
              </div>
            </div>
          </div>
        </div>
      </section>

      <section className="section reveal">
        <div className="container">
          <div className="section__head">
            <h2>Lo que dicen de nosotros</h2>
            <RatingBadge compact />
          </div>
          <Testimonials />
        </div>
      </section>

      <section className="section reveal">
        <div className="container">
          <div className="section__head">
            <h2>{t('aboutInstallTitle')}</h2>
          </div>
          <p className="visit-text">{t('aboutInstallIntro')}</p>
          <Link className="btn btn--primary" to="/instalaciones">
            <Icon name="arrowRight" /> {t('aboutInstallCta')}
          </Link>
        </div>
      </section>

      {articles.length > 0 && (
        <section className="section reveal">
          <div className="container">
            <div className="section__head">
              <h2>Noticias</h2>
            </div>
            <div className="blog-grid">
              {articles.map((article) => (
                <Link className="blog-card" key={article.id} to={`/blogs/noticias/${article.handle}`}>
                  <div className="blog-card__imgwrap">
                    {article.image ? (
                      <Image
                        alt={article.image.altText || article.title}
                        aspectRatio="3/2"
                        data={article.image}
                        loading="lazy"
                        sizes="(min-width: 768px) 33vw, 100vw"
                      />
                    ) : (
                      <div className="blog-card__imgwrap--empty">
                        <Icon name="newspaper" />
                      </div>
                    )}
                  </div>
                  <div className="blog-card__body">
                    <span className="blog-card__date">
                      {new Intl.DateTimeFormat('es-ES', {
                        year: 'numeric',
                        month: 'long',
                        day: 'numeric',
                        timeZone: 'Europe/Madrid',
                      }).format(new Date(article.publishedAt))}
                    </span>
                    <h3>{article.title}</h3>
                  </div>
                </Link>
              ))}
            </div>
          </div>
        </section>
      )}

      <section className="section section--muted reveal">
        <div className="container">
          <div className="section__head">
            <h2>{t('aboutBrands')}</h2>
          </div>
          <BrandsTicker />
        </div>
      </section>

      <section className="section reveal">
        <div className="container quoteform-section">
          <div className="quoteform-section__info">
            <h2>{t('quoteFormTitle')}</h2>
            <p>{t('aboutQuoteIntro')}</p>
          </div>
          <QuoteForm compact />
        </div>
      </section>
    </div>
  );
}
