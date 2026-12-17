import type {Route} from './+types/sitemap.$type.$page[.xml]';
import {getSitemap} from '@shopify/hydrogen';

export async function loader({
  request,
  params,
  context: {storefront},
}: Route.LoaderArgs) {
  // Sin "locales": el idioma aquí es una cookie (vs_locale, ver
  // app/lib/locales.ts), no un prefijo de ruta — las URLs son las mismas
  // para todos los idiomas. Con el array de ejemplo del skeleton de
  // Hydrogen (EN-US/EN-CA/FR-CA) se generaban URLs tipo
  // baseUrl/EN-US/products/x que no existen (404), y se las estábamos
  // mandando a Google en el sitemap.
  const response = await getSitemap({
    storefront,
    request,
    params,
    getLink: ({type, baseUrl, handle}) => `${baseUrl}/${type}/${handle}`,
  });

  response.headers.set('Cache-Control', `max-age=${60 * 60 * 24}`);

  return response;
}
