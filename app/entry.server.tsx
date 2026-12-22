import {ServerRouter} from 'react-router';
import {isbot} from 'isbot';
import {renderToReadableStream} from 'react-dom/server';
import {
  createContentSecurityPolicy,
  type HydrogenRouterContextProvider,
} from '@shopify/hydrogen';
import type {EntryContext} from 'react-router';

export default async function handleRequest(
  request: Request,
  responseStatusCode: number,
  responseHeaders: Headers,
  reactRouterContext: EntryContext,
  context: HydrogenRouterContextProvider,
) {
  const {nonce, header, NonceProvider} = createContentSecurityPolicy({
    shop: {
      checkoutDomain: context.env.PUBLIC_CHECKOUT_DOMAIN,
      storeDomain: context.env.PUBLIC_STORE_DOMAIN,
    },
    // Necesario para el embed de TikTok en /instalaciones (script + iframe),
    // el mapa de Google Maps en /quienes-somos (iframe), los embeds de
    // Instagram que se puedan pegar en artículos del blog (iframe + script),
    // los vídeos de YouTube embebidos (iframe, dominio youtube-nocookie
    // incluido porque es el que genera el embed "privacy-enhanced"), y
    // Google Tag Manager/Analytics (ver GoogleAnalytics.tsx — solo se carga
    // tras consentimiento de analítica, pero necesita estar permitido aquí
    // o el navegador lo bloquea directamente, aunque el código lo intente).
    scriptSrc: [
      "'self'",
      'https://cdn.shopify.com',
      'https://shopify.com',
      'https://www.tiktok.com',
      'https://www.instagram.com',
      'https://www.googletagmanager.com',
      // <model-viewer> (modelos 3D, ver ProductGallery.tsx) descomprime la
      // geometría/texturas con WebAssembly — sin esto el navegador rechaza
      // compilarlo. Es más estrecho que 'unsafe-eval': solo permite
      // WebAssembly.instantiate, no eval()/new Function() de JS normal.
      "'wasm-unsafe-eval'",
      // Los descodificadores de geometría (Draco) y texturas comprimidas
      // (Basis Universal/KTX2) que trae <model-viewer> por defecto están
      // alojados en gstatic.com, no en nuestro propio dominio — sin esto
      // fallan en silencio y el modelo sale sin texturas (blanco/sin
      // color, en vez del negro real del producto).
      'https://www.gstatic.com',
    ],
    frameSrc: [
      "'self'",
      'https://www.tiktok.com',
      'https://www.google.com',
      'https://www.instagram.com',
      'https://www.youtube.com',
      'https://www.youtube-nocookie.com',
    ],
    connectSrc: [
      "'self'",
      // THREE.GLTFLoader saca las texturas incrustadas en el .glb como
      // blob: y las vuelve a pedir con fetch() (no con un <img src=...>,
      // por eso no bastaba con permitir blob: en img-src) — confirmado
      // interceptando window.fetch en el navegador.
      'blob:',
      // Los modelos 3D (ver ProductGallery.tsx) se descargan con fetch(),
      // no con una etiqueta <img>/<script> normal — y el archivo .glb vive
      // en el dominio myshopify.com de la tienda (cdn/shop/3d/...), no en
      // cdn.shopify.com como las imágenes normales.
      'https://cdn.shopify.com',
      // Comodín en vez de solo PUBLIC_STORE_DOMAIN porque esta tienda sirve
      // el .glb desde "victor-so-professional.myshopify.com", un subdominio
      // myshopify.com distinto al de esa variable (jubitw-ax.myshopify.com,
      // el de origen antes de renombrar la tienda).
      'https://*.myshopify.com',
      // Mismo motivo que en scriptSrc: los descodificadores Draco/KTX2 de
      // <model-viewer> se descargan (vía fetch) desde gstatic.com.
      'https://www.gstatic.com',
      'https://www.tiktok.com',
      'https://www.instagram.com',
      'https://www.googletagmanager.com',
      'https://www.google-analytics.com',
      'https://*.google-analytics.com',
      'https://analytics.google.com',
    ],
    // TODO: quitar victorso.com en cuanto el logo se suba a Shopify Files
    // (cdn.shopify.com) en vez de servirse desde la web antigua de LiveCommerce.
    imgSrc: [
      "'self'",
      'data:',
      // Los modelos 3D (ver ProductGallery.tsx) traen sus texturas incrustadas
      // en el propio .glb — THREE.GLTFLoader las extrae y las carga como
      // blob: (imagen en memoria, nunca una URL real), por eso salían sin
      // textura (blanco liso) en vez del color real del producto.
      'blob:',
      'https://cdn.shopify.com',
      'https://www.victorso.com',
      'https://*.tiktokcdn.com',
      'https://*.tiktokcdn-us.com',
      'https://*.ibyteimg.com',
      'https://*.cdninstagram.com',
      'https://www.instagram.com',
      'https://www.google-analytics.com',
      'https://www.googletagmanager.com',
      // Fotos de producto de los distribuidores, para que se vean en el
      // panel de selección de /admin-interno/distribuidores antes de
      // crear el producto (una vez creado, la foto se sube a Shopify Files
      // y ya no depende de esto).
      'https://www.walkasse.com',
      'https://www.zentralmedia.com',
      'https://www.earpro.es',
      'https://static.musicdistribucion.com',
    ],
  });

  const body = await renderToReadableStream(
    <NonceProvider>
      <ServerRouter
        context={reactRouterContext}
        url={request.url}
        nonce={nonce}
      />
    </NonceProvider>,
    {
      nonce,
      signal: request.signal,
      onError(error) {
        console.error(error);
        responseStatusCode = 500;
      },
    },
  );

  if (isbot(request.headers.get('user-agent'))) {
    await body.allReady;
  }

  responseHeaders.set('Content-Type', 'text/html');
  responseHeaders.set('Content-Security-Policy', header);

  return new Response(body, {
    headers: responseHeaders,
    status: responseStatusCode,
  });
}
