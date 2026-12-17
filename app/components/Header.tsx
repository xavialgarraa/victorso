import {Suspense, useEffect, useRef, useState} from 'react';
import {Await, Link, NavLink, useAsyncValue, useFetcher, useLocation, useNavigate} from 'react-router';
import {Image, Money, type CartViewPayload, useAnalytics, useOptimisticCart} from '@shopify/hydrogen';
import type {HeaderQuery, CartApiQueryFragment} from 'storefrontapi.generated';
import {useAside} from '~/components/Aside';
import {Icon, type IconName} from '~/lib/icons';
import {guessCategoryIcon} from '~/lib/categoryIcons';
import {useWishlistHandles} from '~/lib/wishlist';
import {
  findCategoriesMenuItem,
  toRelativeUrl,
  collectionHandleFromUrl,
  NAV_STANDALONE_HANDLES,
  type ShopifyMenuItemLike,
} from '~/lib/categoryMenu';
import {ThemeToggle} from '~/components/ThemeToggle';
import {LOCALES, useI18n, type LocaleCode} from '~/lib/i18n';
import {
  SEARCH_ENDPOINT,
  SearchFormPredictive,
} from '~/components/SearchFormPredictive';
import {SearchResultsPredictive} from '~/components/SearchResultsPredictive';
import type {PopularProduct} from '~/routes/api.popular-products';

interface HeaderProps {
  header: HeaderQuery;
  cart: Promise<CartApiQueryFragment | null>;
  isLoggedIn: Promise<boolean>;
  publicStoreDomain: string;
  categoryCovers?: Record<string, string>;
}

export function Header({header, isLoggedIn, cart, categoryCovers}: HeaderProps) {
  const {shop} = header;
  const {t} = useI18n();
  const mainNav = useMainNav();
  // Item "Categorías" del menú de Shopify (Admin > Contenido >
  // Navegación), si Víctor lo ha montado con subcategorías anidadas —
  // ver buildMegaMenuGroups y ~/lib/categoryMenu.
  const categoriesMenuItem = findCategoriesMenuItem(header.menu);

  return (
    <>
      <div className="topbar">
        <div className="topbar__inner container">
          <div className="topbar__ship">
            <Icon name="truck" />
            <span>
              {t('shipBar')} <strong>149€</strong>
            </span>
          </div>
          <div className="topbar__contact">
            <a href="tel:+34972364114">
              <Icon name="phone" />
              972 364 114
            </a>
            <a href="https://wa.me/34619406443" target="_blank" rel="noopener noreferrer">
              <Icon name="whatsapp" />
              {/* En escritorio se muestra el número en vez de "WhatsApp": mucha
                  gente no tiene WhatsApp Web y así el dato es útil igualmente
                  (para apuntarlo o llamarlo). En móvil sigue diciendo
                  "WhatsApp" porque ahí sí abre la app directamente. */}
              <span className="topbar__whatsapp-mobile">WhatsApp</span>
              <span className="topbar__whatsapp-desktop">619 406 443</span>
            </a>
            {/* destination sin origin: Google Maps pide el origen a quien
                hace clic (su ubicación actual si la comparte) y traza la
                ruta hasta la tienda — mismo enlace que en el pie y en
                "Quiénes somos". */}
            <a
              href="https://www.google.com/maps/dir/?api=1&destination=Avda.+Vila+de+Tossa+50-52,+17310+Lloret+de+Mar,+Girona"
              target="_blank"
              rel="noopener noreferrer"
            >
              <Icon name="pin" />
              {t('topbarStore')}
            </a>
            <LangSelect />
            <Link className="theme-toggle" to="/account" aria-label={t('loginCta')}>
              <Icon name="user" />
            </Link>
            <ThemeToggle />
          </div>
        </div>
      </div>

      <header className="header">
        <div className="header__inner container">
          <Burger state={mainNav.state} toggleBurger={mainNav.toggleBurger} />
          <Link to="/" className="logo" prefetch="intent">
            <img
              className="logo__full"
              src="https://www.victorso.com/victorso/uploads/imagenes/logos/Logo_WEB_Blanco2.png"
              alt={shop.name}
              width={186}
              height={44}
            />
            <img
              className="logo__compact"
              src="/assets/logo-icon.png"
              alt={shop.name}
              width={36}
              height={30}
            />
          </Link>

          <div className="header__right">
            <HeaderSearch />
            <nav className="header__actions">
              <WishlistNavButton />
              <CartToggle cart={cart} />
            </nav>
          </div>
        </div>
        <MainNavPanel
          collections={header.collections.nodes}
          categoriesMenuItem={categoriesMenuItem}
          categoryCovers={categoryCovers}
          state={mainNav.state}
          top={mainNav.top}
          closeNav={mainNav.closeNav}
          handleLinkClick={mainNav.handleLinkClick}
        />
      </header>
    </>
  );
}

function LangSelect() {
  const {locale, setLocale} = useI18n();
  const [open, setOpen] = useState(false);

  return (
    <div className="lang-select" onBlur={(e) => {
      if (!e.currentTarget.contains(e.relatedTarget)) setOpen(false);
    }}>
      <button
        type="button"
        className="lang-select__btn"
        aria-haspopup="listbox"
        aria-expanded={open}
        onClick={() => setOpen((o) => !o)}
      >
        <span className="lang-select__flag"><img src={LOCALES[locale].flag} alt="" width={18} height={18} /></span>
        <span>{locale.toUpperCase()}</span>
        <span className="icon"><Icon name="chevronDown" /></span>
      </button>
      <ul className={`lang-select__menu${open ? ' open' : ''}`} role="listbox">
        {Object.entries(LOCALES).map(([code, l]) => (
          <li
            key={code}
            role="option"
            aria-selected={code === locale}
            className={code === locale ? 'active' : ''}
            onMouseDown={(e) => {
              // mousedown se dispara antes que el blur del boton, que si no
              // cerraria el menu (desmontando el <li>) antes de que llegue
              // el click.
              e.preventDefault();
              setLocale(code as LocaleCode);
              setOpen(false);
            }}
          >
            <span className="lang-select__flag"><img src={l.flag} alt="" width={18} height={18} /></span>
            <span className="lang-select__name">{l.label}</span>
          </li>
        ))}
      </ul>
    </div>
  );
}

type NavCollection = {
  id: string;
  title: string;
  handle: string;
  products: {nodes: Array<{id: string; featuredImage?: {url: string} | null}>};
};

type NavLinkData = {href: string; label: string; cls?: string; icon?: IconName};
type MegaMenuTile = {href: string; label: string; photo?: string; fallbackIcon: IconName};
type NavEntry =
  | ({type: 'link'} & NavLinkData)
  | {type: 'dropdown'; label: string; items: Array<{href: string; label: string}>}
  | {type: 'megamenu'; label: string; items: MegaMenuTile[]; viewAllHref?: string};

// ShopifyMenuItemLike, toRelativeUrl y collectionHandleFromUrl viven en
// ~/lib/categoryMenu (compartidas con las páginas de colección y la
// home, ver CATEGORIAS.md) — una sola fuente de verdad para parsear el
// menú "Categorías" de Shopify.

type ProductInfoMap = Map<string, {hasProducts: boolean; photo: string | null}>;

/** Un icono del mega-menú a partir de un item del menú de Shopify (una
 * subcategoría) — null si no tiene URL válida o si todavía no tiene
 * ningún producto (llevaría a una página vacía desde el menú). */
function tile(
  entry: {title: string; url?: string | null},
  categoryCovers: Record<string, string>,
  productInfo: ProductInfoMap,
): MegaMenuTile | null {
  const href = toRelativeUrl(entry.url);
  if (!href) return null;
  const handle = collectionHandleFromUrl(href);
  const info = handle ? productInfo.get(handle) : undefined;
  if (info && !info.hasProducts) return null;
  return {
    href,
    label: entry.title,
    photo: (handle ? categoryCovers[handle] : undefined) ?? info?.photo ?? undefined,
    fallbackIcon: guessCategoryIcon(entry.title),
  };
}

/** El mega-menú de una sola categoría suelta en la barra (ver
 * useNavLinks) — un panel plano con sus propias subcategorías como
 * iconos, sin columna de grupos (cada categoría ya es su propio item
 * de la barra, no hace falta elegir entre varias). null si no le queda
 * ninguna subcategoría con producto. */
function buildCategoryTiles(
  categoryItem: {title: string; items?: Array<{title: string; url?: string | null}> | null},
  categoryCovers: Record<string, string>,
  productInfo: ProductInfoMap,
): MegaMenuTile[] | null {
  const items = (categoryItem.items ?? [])
    .map((child) => tile(child, categoryCovers, productInfo))
    .filter((t): t is MegaMenuTile => t !== null);
  return items.length > 0 ? items : null;
}

function useNavLinks(
  collections: NavCollection[] = [],
  categoriesMenuItem: ShopifyMenuItemLike | undefined,
  categoryCovers: Record<string, string>,
): NavEntry[] {
  const {t} = useI18n();
  // "frontpage" es la colección automática de Shopify con todos los
  // productos; no es una categoría real, ya existe "Todos los productos".
  // "novedades-destacadas-home" es de uso interno (elige qué sale en el
  // hero de la home) y no debe aparecer como categoría navegable.
  // El nombre de estas colecciones viene de Shopify tal cual está en el
  // admin, así que no se traduce con este sistema de idiomas de interfaz.
  const realCollections = collections.filter(
    (c) =>
      c.handle !== 'frontpage' &&
      c.handle !== 'novedades-destacadas-home' &&
      c.products.nodes.length > 0,
  );

  // Para que el mega-menú solo enseñe subcategorías con al menos un
  // producto (y use la foto de uno de ellos como icono si no hay
  // carátula propia en categoryCovers) — ver buildMegaMenuGroups.
  const productInfo = new Map(
    collections.map((c) => [
      c.handle,
      {hasProducts: c.products.nodes.length > 0, photo: c.products.nodes[0]?.featuredImage?.url ?? null},
    ]),
  );

  const standalone = NAV_STANDALONE_HANDLES.map((handle) =>
    realCollections.find((c) => c.handle === handle),
  ).filter((c): c is NavCollection => Boolean(c));

  // El resto de categorías se agrupan bajo "Categorías" para que la barra
  // no se alargue sin control cuando se añaden colecciones nuevas.
  const categoryItems = realCollections
    .filter((c) => !NAV_STANDALONE_HANDLES.includes(c.handle))
    .map((c) => ({href: `/collections/${c.handle}`, label: c.title}));

  const entries: NavEntry[] = [];
  // Cada categoría del menú "Categorías" de Shopify (Admin > Contenido >
  // Navegación) sale como su propio item en la barra, igual que OUTLET
  // — al pasar el ratón se abre un mega-menú plano con solo sus
  // subcategorías (sin columna de grupos, ya que cada categoría es su
  // propio item, no hay entre qué elegir). Incluye Alphatheta & Pioneer
  // DJ, que antes tenía un link suelto a parte sin subcategorías.
  const categoryChildren = categoriesMenuItem?.items ?? [];
  let addedAnyCategory = false;
  for (const child of categoryChildren) {
    const handle = collectionHandleFromUrl(toRelativeUrl(child.url));
    if (handle && NAV_STANDALONE_HANDLES.includes(handle)) continue;
    const tiles = buildCategoryTiles(child, categoryCovers, productInfo);
    if (!tiles) continue;
    entries.push({
      type: 'megamenu',
      label: child.title,
      items: tiles,
      viewAllHref: toRelativeUrl(child.url) ?? undefined,
    });
    addedAnyCategory = true;
  }
  // Si el menú "Categorías" todavía no existe en Shopify (no debería
  // pasar ya, pero por si acaso) cae al desplegable plano de toda la
  // vida con las colecciones tal cual, para no dejar la barra sin nada.
  if (!addedAnyCategory && categoryItems.length > 0) {
    entries.push({type: 'dropdown', label: t('navCategories'), items: categoryItems});
  }
  for (const c of standalone) {
    entries.push({
      type: 'link',
      href: `/collections/${c.handle}`,
      label: c.title,
      cls: c.handle === 'outlet' ? 'mainnav__outlet' : undefined,
    });
  }
  entries.push({type: 'link', href: '/servicio-tecnico', label: t('navServicio'), icon: 'wrench'});
  entries.push({type: 'link', href: '/quienes-somos', label: t('navAbout')});

  return entries;
}

type NavState = 'closed' | 'open' | 'closing';

/** Estado compartido del menu unificado: fila horizontal en desktop, panel a
 * pantalla completa en movil (misma etiqueta #mainNav/.mainnav que en el
 * demo), sin usar el patron de Aside/cajon lateral. El burger vive dentro de
 * header__inner y el panel <nav> como fila propia debajo, igual que en el
 * demo — por eso el estado se comparte via hook en vez de anidar uno dentro
 * del otro. */
function useMainNav() {
  const navigate = useNavigate();
  const [state, setState] = useState<NavState>('closed');
  const [top, setTop] = useState<string>();
  const headerElRef = useRef<HTMLElement | null>(null);

  useEffect(() => {
    headerElRef.current = document.querySelector('.header');
  }, []);

  // overflow:hidden solo en el body no basta para bloquear el scroll de
  // verdad en iOS Safari (sigue dejando arrastrar la página por detrás) —
  // hace falta además fijar el body en position:fixed mientras el menú
  // está abierto (o cerrándose, para no destraparlo a mitad de la
  // animación). Como siempre se abre con la página ya en la posición 0,
  // no hace falta guardar ni restaurar ningún scroll.
  function lockScroll(locked: boolean) {
    document.body.classList.toggle('nav-open', locked);
    document.body.style.position = locked ? 'fixed' : '';
    document.body.style.top = locked ? '0' : '';
    document.body.style.left = locked ? '0' : '';
    document.body.style.right = locked ? '0' : '';
  }

  useEffect(() => {
    lockScroll(state === 'open' || state === 'closing');
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [state]);

  function closeNav() {
    setState((s) => (s === 'open' ? 'closing' : s));
    setTimeout(() => setState((s) => (s === 'closing' ? 'closed' : s)), 220);
  }

  function toggleBurger() {
    if (state === 'open') {
      closeNav();
      return;
    }
    // Al abrir, la página salta siempre a arriba del todo primero — un
    // instante visible con las dos barras de arriba puestas, como si se
    // acabara de cargar la web — y SOLO ENTONCES se abre el menú, ya con
    // el hueco bien calculado (si se mide a la vez que se scrollea, sale
    // el alto de antes de saltar arriba, no el de después). Se bloquea el
    // scroll ya desde este mismo instante, para que no se pueda bajar
    // durante ese pequeño salto hacia arriba (por eso se bloquea DESPUÉS
    // de pedir el scroll a 0, no antes — position:fixed anularía el
    // scrollTo si se aplicara primero).
    window.scrollTo(0, 0);
    lockScroll(true);
    setTimeout(() => {
      const rect = headerElRef.current?.getBoundingClientRect();
      if (rect) setTop(`${rect.bottom}px`);
      setState('open');
    }, 180);
  }

  function handleLinkClick(e: React.MouseEvent<HTMLAnchorElement>, href: string) {
    if (state !== 'open') return;
    e.preventDefault();
    closeNav();
    setTimeout(() => navigate(href), 220);
  }

  return {state, top, toggleBurger, closeNav, handleLinkClick};
}

function Burger({state, toggleBurger}: {state: NavState; toggleBurger: () => void}) {
  return (
    <button
      type="button"
      className={`burger${state === 'open' ? ' open' : ''}`}
      aria-label={state === 'open' ? 'Cerrar menú' : 'Abrir menú'}
      onClick={toggleBurger}
    >
      <span></span>
      <span></span>
      <span></span>
    </button>
  );
}

/** Agrupa categorías bajo un solo item de la barra ("Categorías ▾") en vez
 * de una por una — en desktop se abre al pasar el ratón o al hacer click
 * (para que funcione también con teclado/touch), en el panel móvil a
 * pantalla completa se abre/cierra igual pero en línea, como un acordeón. */
function NavDropdown({
  label,
  items,
  handleLinkClick,
}: {
  label: string;
  items: Array<{href: string; label: string}>;
  handleLinkClick: (e: React.MouseEvent<HTMLAnchorElement>, href: string) => void;
}) {
  const [open, setOpen] = useState(false);

  return (
    <div
      className="mainnav__dropdown"
      onBlur={(e) => {
        if (!e.currentTarget.contains(e.relatedTarget)) setOpen(false);
      }}
    >
      <button
        type="button"
        className="mainnav__item mainnav__dropdown-trigger"
        aria-haspopup="true"
        aria-expanded={open}
        onClick={() => setOpen((o) => !o)}
      >
        {label} <Icon name="chevronDown" />
      </button>
      <div className={`mainnav__dropdown-panel${open ? ' open' : ''}`}>
        {items.map((item) => (
          <NavLink
            key={item.href}
            className="mainnav__dropdown-link"
            end
            prefetch="intent"
            to={item.href}
            onClick={(e) => {
              setOpen(false);
              handleLinkClick(e, item.href);
            }}
          >
            {item.label}
          </NavLink>
        ))}
      </div>
    </div>
  );
}

/** Icono redondo de una pestaña del mega-menú: la carátula subida desde
 * /admin-interno/categorias si existe, o un icono genérico si no (para
 * que nunca se quede un hueco vacío mientras no se haya subido ninguna). */
/** Icono de una pestaña (foto real si existe, si no el icono adivinado
 * por nombre — ver categoryIcons.ts). */
function MegaMenuTileIcon({photo, fallbackIcon}: {photo?: string; fallbackIcon: IconName}) {
  if (photo) {
    return (
      <span className="mega-menu__tile-icon">
        <img src={photo} alt="" loading="lazy" />
      </span>
    );
  }
  return (
    <span className="mega-menu__tile-icon mega-menu__tile-icon--placeholder">
      <Icon name={fallbackIcon} />
    </span>
  );
}

/** Un solo mega-menú abierto a la vez entre todas las categorías de la
 * barra, compartido vía label — ver la nota en NavMegaMenu de por qué
 * (saltar de una categoría a la de al lado dejaba las dos a la vez un
 * instante con un estado "open" propio de cada una). */
function useActiveMegaMenu() {
  const [activeLabel, setActiveLabel] = useState<string | null>(null);
  const closeTimer = useRef<ReturnType<typeof setTimeout>>();

  function openNow(label: string) {
    if (closeTimer.current) clearTimeout(closeTimer.current);
    setActiveLabel(label);
  }
  function close() {
    if (closeTimer.current) clearTimeout(closeTimer.current);
    setActiveLabel(null);
  }
  // 250ms de margen solo para cruzar en diagonal el hueco entre el
  // botón y el panel (que no cuelga pegado, ver CSS) sin que se cierre
  // de camino — saltar a OTRA categoría pasa por openNow, que cancela
  // este timer antes de que llegue a disparar.
  function closeSoon() {
    if (closeTimer.current) clearTimeout(closeTimer.current);
    closeTimer.current = setTimeout(() => setActiveLabel(null), 250);
  }

  return {activeLabel, openNow, closeSoon, close};
}

/** Desplegable de una categoría con iconos — cada categoría es ya su
 * propio item de la barra (ver useNavLinks), así que esto es siempre un
 * panel plano: una sola cuadrícula con sus subcategorías, sin columna
 * de grupos (no hay entre qué elegir, ya se eligió la categoría al
 * pasar el ratón por su propio item). En móvil se aplana a una lista
 * con acordeón (ver mobile CSS).
 *
 * open/openNow/closeSoon/close vienen del padre (useActiveMegaMenu) en
 * vez de un estado propio de cada categoría — con uno por categoría,
 * saltar de una a la de al lado dejaba las DOS abiertas a la vez un
 * instante (el margen de 250ms para cerrar la de antes no le daba
 * tiempo a terminar antes de que la siguiente ya estuviera abierta).
 * Con el estado compartido, abrir una cierra la anterior en el mismo
 * render — el margen de 250ms solo importa para el caso de salir del
 * todo de la barra sin entrar en ninguna otra categoría. */
function NavMegaMenu({
  label,
  items,
  viewAllHref,
  handleLinkClick,
  open,
  openNow,
  closeSoon,
  close,
}: {
  label: string;
  items: MegaMenuTile[];
  viewAllHref?: string;
  handleLinkClick: (e: React.MouseEvent<HTMLAnchorElement>, href: string) => void;
  open: boolean;
  openNow: () => void;
  closeSoon: () => void;
  close: () => void;
}) {
  return (
    <div
      className="mainnav__dropdown mega-menu"
      // Solo ratón de verdad — en touch, un toque dispara igualmente
      // "pointerenter" (abre) justo antes del "click" del propio botón
      // (abajo), que entonces ve open=true y lo vuelve a cerrar: hacía
      // falta tocar dos veces para que se quedara abierto. Con el
      // pointerType filtrado, en touch solo manda el click.
      onPointerEnter={(e) => {
        if (e.pointerType === 'mouse') openNow();
      }}
      onPointerLeave={(e) => {
        if (e.pointerType === 'mouse') closeSoon();
      }}
      onBlur={(e) => {
        if (!e.currentTarget.contains(e.relatedTarget)) close();
      }}
    >
      <button
        type="button"
        className="mainnav__item mainnav__dropdown-trigger"
        aria-haspopup="true"
        aria-expanded={open}
        onClick={() => (open ? close() : openNow())}
      >
        {label} <Icon name="chevronDown" />
      </button>
      <div className={`mega-menu__panel${open ? ' open' : ''}`}>
        <div className="mega-menu__tiles-wrap">
          <div className="mega-menu__tiles">
            {items.map((item) => (
              <NavLink
                key={item.href}
                className="mega-menu__tile"
                prefetch="intent"
                to={item.href}
                onClick={(e) => {
                  close();
                  handleLinkClick(e, item.href);
                }}
              >
                <MegaMenuTileIcon photo={item.photo} fallbackIcon={item.fallbackIcon} />
                <span>{item.label}</span>
              </NavLink>
            ))}
          </div>
          {viewAllHref && (
            <NavLink
              className="mega-menu__viewall"
              to={viewAllHref}
              onClick={(e) => {
                close();
                handleLinkClick(e, viewAllHref);
              }}
            >
              Ver toda la categoría <Icon name="arrowRight" />
            </NavLink>
          )}
        </div>
      </div>
    </div>
  );
}

function MainNavPanel({
  collections,
  categoriesMenuItem,
  categoryCovers,
  state,
  top,
  closeNav,
  handleLinkClick,
}: {
  collections?: NavCollection[];
  categoriesMenuItem?: ShopifyMenuItemLike;
  categoryCovers?: Record<string, string>;
  state: NavState;
  top?: string;
  closeNav: () => void;
  handleLinkClick: (e: React.MouseEvent<HTMLAnchorElement>, href: string) => void;
}) {
  const navLinks = useNavLinks(collections, categoriesMenuItem, categoryCovers ?? {});
  const {locale, setLocale} = useI18n();
  const isOpenish = state === 'open' || state === 'closing';
  const megaMenu = useActiveMegaMenu();

  return (
    <nav
      className={`mainnav${state === 'open' ? ' open' : ''}${state === 'closing' ? ' closing' : ''}`}
      role="navigation"
      style={isOpenish ? {top} : undefined}
      onClick={(e) => {
        if (e.target === e.currentTarget) closeNav();
      }}
    >
      {navLinks.map((entry) => {
        if (entry.type === 'megamenu') {
          return (
            <NavMegaMenu
              key={entry.label}
              label={entry.label}
              items={entry.items}
              viewAllHref={entry.viewAllHref}
              handleLinkClick={handleLinkClick}
              open={megaMenu.activeLabel === entry.label}
              openNow={() => megaMenu.openNow(entry.label)}
              closeSoon={megaMenu.closeSoon}
              close={megaMenu.close}
            />
          );
        }
        if (entry.type === 'dropdown') {
          return (
            <NavDropdown key={entry.label} label={entry.label} items={entry.items} handleLinkClick={handleLinkClick} />
          );
        }
        return (
          <NavLink
            className={`mainnav__item ${entry.cls ?? ''}`}
            end
            key={entry.href}
            prefetch="intent"
            to={entry.href}
            onClick={(e) => handleLinkClick(e, entry.href)}
          >
            {entry.icon && <Icon name={entry.icon} />} {entry.label}
          </NavLink>
        );
      })}
      <div className="mainnav__utils">
        <select
          className="mainnav__lang-select"
          aria-label="Idioma"
          value={locale}
          onChange={(e) => setLocale(e.target.value as LocaleCode)}
        >
          {Object.entries(LOCALES).map(([code, l]) => (
            <option key={code} value={code}>
              {l.label}
            </option>
          ))}
        </select>
        <ThemeToggle className="mainnav__theme" showLabel />
      </div>
    </nav>
  );
}

function HeaderSearch() {
  const {t} = useI18n();
  const [open, setOpen] = useState(false);
  // "active" = overlay de pantalla completa abierto, en cualquier tamaño
  // de pantalla (antes solo pasaba en móvil; ahora también en escritorio,
  // con "Productos populares" sugeridos antes de escribir nada).
  const [active, setActive] = useState(false);
  const location = useLocation();
  const popularFetcher = useFetcher<{products: PopularProduct[]}>();

  useEffect(() => {
    document.body.classList.toggle('search-open', active);
    return () => document.body.classList.remove('search-open');
  }, [active]);

  // Cierra el buscador al navegar (buscar con Enter, tocar una sugerencia,
  // una popular, o "ver todos los resultados").
  useEffect(() => {
    setActive(false);
    setOpen(false);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [location.pathname, location.search]);

  function openOverlay() {
    setActive(true);
    if (popularFetcher.state === 'idle' && !popularFetcher.data) {
      popularFetcher.load('/api/popular-products');
    }
  }

  function closeOverlay() {
    setActive(false);
    setOpen(false);
  }

  // Para abrir el buscador desde fuera (ej. el botón "Buscar" de la barra
  // inferior en móvil), sin tener que levantar este estado más arriba.
  useEffect(() => {
    function onOpenSearch() {
      openOverlay();
    }
    window.addEventListener('open-search-overlay', onOpenSearch);
    return () => window.removeEventListener('open-search-overlay', onOpenSearch);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useEffect(() => {
    if (!active) return;
    function onKeyDown(e: KeyboardEvent) {
      if (e.key === 'Escape') closeOverlay();
    }
    document.addEventListener('keydown', onKeyDown);
    return () => document.removeEventListener('keydown', onKeyDown);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [active]);

  const popularProducts = popularFetcher.data?.products ?? [];

  return (
    <div className="search-wrap">
      {/* Botón, no input: el input de verdad solo existe dentro del modal,
          para no duplicar el mismo campo en dos sitios a la vez. */}
      <button type="button" className="search search-trigger" onClick={openOverlay} aria-label="Buscar">
        <Icon name="search" />
        <span className="search-trigger__placeholder">{t('searchPlaceholder')}</span>
      </button>

      {active && (
        <div className="search-backdrop" onClick={closeOverlay}>
          <div className="search-modal" onClick={(e) => e.stopPropagation()}>
            <div className="search-modal__topbar">
              <SearchFormPredictive className="search search-modal__form">
                {({fetchResults, inputRef}) => (
                  <>
                    <Icon name="search" className="search-modal__lead-icon" />
                    <input
                      name="q"
                      type="search"
                      placeholder={t('searchPlaceholderShort')}
                      aria-label="Buscar"
                      autoComplete="off"
                      autoFocus
                      ref={inputRef}
                      onChange={(e) => {
                        setOpen(Boolean(e.target.value));
                        fetchResults(e);
                      }}
                    />
                    {/* type="submit": el Enter del teclado y este botón
                        hacen lo mismo (envían el <form>, que ya navega a
                        /search — ver SearchFormPredictive). Sin onClick
                        aquí: cerrar el overlay en el mismo click desmonta
                        el <form> antes de que el evento submit llegue a
                        dispararse, así que Enter/clic no hacían nada. El
                        overlay ya se cierra solo al cambiar de ruta (ver
                        el useEffect de location más arriba). */}
                    <button type="submit" aria-label="Buscar">
                      <Icon name="search" />
                    </button>
                    {/* Abre el asistente de IA ya existente (burbuja de
                        chat), pasándole lo que haya escrito como primera
                        pregunta — no es un buscador aparte, es el mismo. */}
                    <button
                      type="button"
                      className="search-ai-btn"
                      onClick={() => {
                        const query = inputRef.current?.value ?? '';
                        window.dispatchEvent(new CustomEvent('open-chat-assistant', {detail: {query}}));
                        closeOverlay();
                      }}
                    >
                      <Icon name="sparkle" />
                      <span>{t('searchAiMode')}</span>
                    </button>
                  </>
                )}
              </SearchFormPredictive>
              <button type="button" className="search-modal__close" aria-label="Cerrar buscador" onClick={closeOverlay}>
                <Icon name="close" />
              </button>
            </div>
            <p className="search-ai-hint">{t('searchAiHint')}</p>

            <div className="search-overlay-body">
          {open ? (
            <SearchResultsPredictive>
              {({items, total, term, state, closeSearch}) => {
                if (!total) {
                  if (state === 'loading' && term.current) {
                    return <div className="search-suggest__empty">Buscando…</div>;
                  }
                  return term.current ? (
                    <div className="search-suggest__empty">{t('searchNoMatches')}</div>
                  ) : null;
                }
                return (
                  <>
                    <div className="search-cards">
                      {items.products.slice(0, 10).map((product) => {
                        const price = product.selectedOrFirstAvailableVariant?.price;
                        const image = product.selectedOrFirstAvailableVariant?.image;
                        return (
                          <Link
                            key={product.id}
                            to={`/products/${product.handle}`}
                            className="search-card"
                            onClick={() => {
                              closeSearch();
                              closeOverlay();
                            }}
                          >
                            <div className="search-card__imgwrap">
                              {image && <Image data={image} width={160} height={160} />}
                            </div>
                            <span className="search-card__title">{product.title}</span>
                            {price && (
                              <span className="search-card__price">
                                <Money data={price} />
                              </span>
                            )}
                          </Link>
                        );
                      })}
                    </div>
                    <Link
                      className="search-suggest__all"
                      to={`${SEARCH_ENDPOINT}?q=${encodeURIComponent(term.current)}`}
                      onClick={() => {
                        closeSearch();
                        closeOverlay();
                      }}
                    >
                      {t('searchSeeAll')}
                    </Link>
                  </>
                );
              }}
            </SearchResultsPredictive>
          ) : (
            popularProducts.length > 0 && (
              <div className="search-popular">
                <h4>{t('searchPopularTitle')}</h4>
                <div className="search-cards search-cards--scroll">
                  {popularProducts.map((product) => (
                    <Link
                      key={product.handle}
                      to={`/products/${product.handle}`}
                      className="search-card"
                      onClick={closeOverlay}
                    >
                      <div className="search-card__imgwrap">
                        {product.image && <img src={product.image} alt="" width={160} height={160} />}
                      </div>
                      <span className="search-card__title">{product.title}</span>
                      <span className="search-card__price">
                        {new Intl.NumberFormat('es-ES', {style: 'currency', currency: product.currency}).format(
                          product.price,
                        )}
                      </span>
                    </Link>
                  ))}
                </div>
              </div>
            )
          )}
            </div>
          </div>
        </div>
      )}
    </div>
  );
}

/** Icono de favoritos en la cabecera, con el mismo estilo que el carrito
 * (burbuja con el número). Solo se pinta en el cliente (useWishlistHandles
 * devuelve [] en servidor) — no hay forma de saber desde el servidor
 * cuántos favoritos tiene un navegador, ya que la lista vive en
 * localStorage (ver ~/lib/wishlist). */
function WishlistNavButton() {
  const {t} = useI18n();
  const handles = useWishlistHandles();

  return (
    <Link to="/wishlist" className="cart-btn" aria-label={t('wishlistTitle')} prefetch="intent">
      <Icon name="heart" />
      {handles.length > 0 && <span className="cart-btn__count">{handles.length}</span>}
    </Link>
  );
}

function CartBadge({count}: {count: number}) {
  const {open} = useAside();
  const {publish, shop, cart, prevCart} = useAnalytics();
  const [bump, setBump] = useState(false);
  const prevCountRef = useRef(count);

  useEffect(() => {
    if (count > prevCountRef.current) {
      setBump(true);
      const timeout = setTimeout(() => setBump(false), 400);
      prevCountRef.current = count;
      return () => clearTimeout(timeout);
    }
    prevCountRef.current = count;
  }, [count]);

  return (
    <a
      href="/cart"
      className={`cart-btn${bump ? ' bump' : ''}`}
      onClick={(e) => {
        e.preventDefault();
        open('cart');
        publish('cart_viewed', {
          cart,
          prevCart,
          shop,
          url: window.location.href || '',
        } as CartViewPayload);
      }}
    >
      <Icon name="cart" />
      <span className={`cart-btn__count${bump ? ' bump' : ''}`}>{count}</span>
    </a>
  );
}

function CartToggle({cart}: Pick<HeaderProps, 'cart'>) {
  return (
    <Suspense fallback={<CartBadge count={0} />}>
      <Await resolve={cart}>
        <CartBanner />
      </Await>
    </Suspense>
  );
}

function CartBanner() {
  const originalCart = useAsyncValue() as CartApiQueryFragment | null;
  const cart = useOptimisticCart(originalCart);
  return <CartBadge count={cart?.totalQuantity ?? 0} />;
}
