import {useEffect, useState} from 'react';
import {Image} from '@shopify/hydrogen';
import type {ProductVariantFragment, ProductFragment} from 'storefrontapi.generated';
import {Icon} from '~/lib/icons';
// Import de solo-tipos (no genera código): registra <model-viewer> en
// JSX.IntrinsicElements. El import real en tiempo de ejecución es otro,
// ver useModelViewer más abajo.
import type {} from '@google/model-viewer';

type GalleryMedia = ProductFragment['media']['nodes'][number];

/** Modelos 3D se cargan con <model-viewer> (Google), que se auto-registra
 * como custom element al importarlo — se hace sólo bajo demanda (nunca en
 * el bundle de productos sin modelo 3D) y sólo en cliente, "model-viewer"
 * usa WebGL y no tiene sentido en el renderizado del servidor. */
function useModelViewer(enabled: boolean) {
  useEffect(() => {
    if (!enabled) return;
    // El paquete sin empaquetar ("@google/model-viewer") importa "three"
    // como dependencia aparte, que no instalamos — el build de verdad
    // (precompilado, con three.js ya incluido) vive en dist/.
    import('@google/model-viewer/dist/model-viewer.min.js').catch((error) =>
      console.error('[ProductGallery] model-viewer', error),
    );
  }, [enabled]);
}

function mediaThumb(media: GalleryMedia) {
  if (media.__typename === 'MediaImage' && media.image) return media.image;
  return media.previewImage ?? null;
}

function youTubeId(embedUrl: string): string | null {
  const match = embedUrl.match(/(?:embed\/|v=)([a-zA-Z0-9_-]{6,})/);
  return match ? match[1] : null;
}

export function ProductGallery({
  media,
  selectedVariantImage,
}: {
  media: GalleryMedia[];
  selectedVariantImage?: ProductVariantFragment['image'];
}) {
  const list: GalleryMedia[] = media.length
    ? media
    : selectedVariantImage
      ? [{__typename: 'MediaImage', alt: null, mediaContentType: 'IMAGE', previewImage: selectedVariantImage, id: selectedVariantImage.id, image: selectedVariantImage} as GalleryMedia]
      : [];
  const [index, setIndex] = useState(0);
  const [zoomOpen, setZoomOpen] = useState(false);

  const hasModel3d = list.some((m) => m.__typename === 'Model3d');
  useModelViewer(hasModel3d);

  // Si al cambiar de variante su imagen no es la que se esta mostrando,
  // saltamos a ella (si esta en la galeria) para mantenerlas sincronizadas.
  useEffect(() => {
    if (!selectedVariantImage) return;
    const i = list.findIndex((m) => mediaThumb(m)?.id === selectedVariantImage.id);
    if (i >= 0) setIndex(i);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [selectedVariantImage?.id]);

  useEffect(() => {
    if (!zoomOpen) return;
    function onKeyDown(e: KeyboardEvent) {
      if (e.key === 'Escape') setZoomOpen(false);
      if (e.key === 'ArrowLeft') setIndex((i) => (i - 1 + list.length) % list.length);
      if (e.key === 'ArrowRight') setIndex((i) => (i + 1) % list.length);
    }
    document.addEventListener('keydown', onKeyDown);
    const prevOverflow = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
    return () => {
      document.removeEventListener('keydown', onKeyDown);
      document.body.style.overflow = prevOverflow;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [zoomOpen, list.length]);

  const current = list[index];

  if (!current) {
    return <div className="pdp__gallery-main" />;
  }

  // Un vídeo no tiene mucho sentido "ampliarlo" (ya tiene sus propios
  // controles) pero una foto o un modelo 3D sí — mismo botón de lupa.
  const isZoomable = current.__typename === 'MediaImage' || current.__typename === 'Model3d';

  return (
    <div className="pdp__gallery">
      {isZoomable ? (
        <button
          type="button"
          className="pdp__gallery-main pdp__gallery-main--zoomable"
          onClick={() => setZoomOpen(true)}
          aria-label="Ampliar imagen"
        >
          <MediaView media={current} />
          <span className="pdp__gallery-zoom-hint">
            <Icon name="search" />
          </span>
        </button>
      ) : (
        <div className="pdp__gallery-main">
          <MediaView media={current} />
        </div>
      )}

      {list.length > 1 && (
        <div className="pdp__thumbs">
          {list.map((m, i) => {
            const thumb = mediaThumb(m);
            return (
              <button
                key={m.id ?? i}
                type="button"
                className={i === index ? 'active' : ''}
                onClick={() => setIndex(i)}
              >
                {thumb ? <Image data={thumb} aspectRatio="1/1" sizes="66px" /> : <span className="pdp__thumb-placeholder" />}
                {m.__typename === 'Video' || m.__typename === 'ExternalVideo' ? (
                  <span className="pdp__thumb-badge">
                    <Icon name="play" />
                  </span>
                ) : m.__typename === 'Model3d' ? (
                  <span className="pdp__thumb-badge">
                    <Icon name="cube" />
                  </span>
                ) : null}
              </button>
            );
          })}
        </div>
      )}

      {zoomOpen && isZoomable && (
        <div className="pdp__lightbox" onClick={() => setZoomOpen(false)}>
          <button
            type="button"
            className="pdp__lightbox-close"
            aria-label="Cerrar"
            onClick={() => setZoomOpen(false)}
          >
            <Icon name="close" />
          </button>
          {list.length > 1 && (
            <button
              type="button"
              className="pdp__lightbox-nav pdp__lightbox-nav--prev"
              aria-label="Anterior"
              onClick={(e) => {
                e.stopPropagation();
                setIndex((i) => (i - 1 + list.length) % list.length);
              }}
            >
              <Icon name="chevronLeft" />
            </button>
          )}
          {current.__typename === 'Model3d' ? (
            <div className="pdp__lightbox-model" onClick={(e) => e.stopPropagation()}>
              <Model3dView media={current} />
            </div>
          ) : (
            <img
              className="pdp__lightbox-img"
              src={current.__typename === 'MediaImage' ? current.image?.url : undefined}
              alt={current.alt ?? ''}
              onClick={(e) => e.stopPropagation()}
            />
          )}
          {list.length > 1 && (
            <button
              type="button"
              className="pdp__lightbox-nav pdp__lightbox-nav--next"
              aria-label="Siguiente"
              onClick={(e) => {
                e.stopPropagation();
                setIndex((i) => (i + 1) % list.length);
              }}
            >
              <Icon name="chevronRight" />
            </button>
          )}
        </div>
      )}
    </div>
  );
}

/** Pinta el elemento de galería que toque según su tipo real — Shopify
 * admite 4 tipos de medio en un producto y cada uno se renderiza distinto
 * (foto, vídeo subido, vídeo de YouTube/Vimeo embebido, modelo 3D). */
function MediaView({media}: {media: GalleryMedia}) {
  if (media.__typename === 'MediaImage' && media.image) {
    return <Image data={media.image} aspectRatio="1/1" sizes="(min-width: 900px) 500px, 100vw" />;
  }

  if (media.__typename === 'Video') {
    return (
      // eslint-disable-next-line jsx-a11y/media-has-caption -- vídeo subido por el proveedor, sin pista de subtítulos disponible.
      <video
        className="pdp__gallery-video"
        controls
        playsInline
        poster={media.previewImage?.url}
        aria-label={media.alt ?? undefined}
      >
        {media.sources
          .filter((s) => s.mimeType.startsWith('video/'))
          .map((s) => (
            <source key={s.url} src={s.url} type={s.mimeType} />
          ))}
      </video>
    );
  }

  if (media.__typename === 'ExternalVideo') {
    const id = youTubeId(media.embedUrl);
    const src = media.host === 'YOUTUBE' && id ? `https://www.youtube-nocookie.com/embed/${id}` : media.embedUrl;
    return (
      <iframe
        className="pdp__gallery-embed"
        src={src}
        title={media.alt ?? 'Vídeo del producto'}
        allow="accelerometer; autoplay; clipboard-write; encrypted-media; gyroscope; picture-in-picture"
        allowFullScreen
      />
    );
  }

  if (media.__typename === 'Model3d') {
    return <Model3dView media={media} />;
  }

  return media.previewImage ? <Image data={media.previewImage} aspectRatio="1/1" sizes="(min-width: 900px) 500px, 100vw" /> : null;
}

type Model3dMedia = Extract<GalleryMedia, {__typename: 'Model3d'}>;

function Model3dView({media}: {media: Model3dMedia}) {
  const glb = media.sources.find((s) => s.format === 'GLB' || s.mimeType === 'model/gltf-binary') ?? media.sources[0];
  if (!glb) return null;
  return (
    <model-viewer
      src={glb.url}
      poster={media.previewImage?.url}
      alt={media.alt ?? 'Modelo 3D del producto'}
      camera-controls
      auto-rotate
      shadow-intensity="1"
      style={{width: '100%', height: '100%'}}
    />
  );
}
