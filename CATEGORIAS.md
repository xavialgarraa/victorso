# Categorías y subcategorías — qué es automático y qué no

Notas sobre cómo se comporta el sistema de categorías (mega-menú, home,
páginas de categoría) cuando cambia el catálogo en Shopify. Escrito el
2026-11-18, ampliado el 2026-11-28 con la guía paso a paso de abajo, y el
2026-11-30 con el cambio de abajo (quitar la IA de categorizar).

## Cambio importante (2026-11-30): ya no hay IA decidiendo categorías

Antes, cuando se creaba un producto desde StelOrder o un distribuidor, una
IA adivinaba una categoría y el producto se metía solo en una colección a
partir de esa adivinanza. Esto generaba líos: la IA metía el producto en
una colección "de tipo" (p. ej. "Accesorios y Cables") que **no forma
parte del menú real de la web** ni de ninguna de las categorías/
subcategorías de verdad — así que el producto quedaba "categorizado" de
cara al sistema pero invisible/mal ubicado de cara a la tienda, y luego no
había forma sencilla de saber que estaba ahí.

**Ahora ya no pasa.** Todo producto nuevo (venga de StelOrder, de un
distribuidor, o se cree a mano en `/admin-interno/crear-producto`) se crea
**sin categoría**, y Víctor es quien decide siempre dónde va, a mano,
siguiendo el paso 1 de la guía de abajo. La única excepción es la marca
Pioneer DJ/AlphaTheta, que se sigue metiendo sola en su colección de marca
porque es un dato exacto (el fabricante), no una adivinanza.

**Resuelto (2026-12-05):** las 10 colecciones antiguas que la IA había
creado/rellenado (Reproductores DJ, Controladoras DJ, Mixers y
Mezcladores, Auriculares, Altavoces, Flight Cases y Bolsas, Giradiscos,
Accesorios y Cables, Sistemas All-in-One, Instrumentos y Teclados MIDI)
ya no existen — se comprobó producto a producto que 154 de los 166 que
tenían dentro ya estaban también en su subcategoría real (el problema
era solo que, además, seguían en esta colección vieja e invisible), y
los 12 que de verdad no estaban en ningún sitio navegable (p. ej. el
Decksaver RMX-Ignite del aviso original) se movieron a su subcategoría
real antes de borrar las colecciones viejas. No hace falta revisión
manual.

**Resuelto (2026-12-05, 2ª parte) — un 11º huérfano que se nos había
pasado:** la colección automática `pioneer-dj-alphatheta` (de cuando la
IA categorizaba por marca, ver más arriba) tenía 45 productos reales y
el banner activo, pero el menú de navegación la había dejado de enlazar
hace tiempo a favor de una colección manual `alphatheta-pioneer-dj` con
0 productos propios. Se migraron los 45 productos y el banner a la
colección manual, se borró la automática — y al hacerlo se descubrió que
el **menú de Shopify seguía apuntando a la automática que acabábamos de
borrar** (la página de la categoría daba 404 un rato, hasta que se
corrigió el enlace a mano en Shopify Admin → Contenido → Menús). Lección
para la próxima vez que se encuentre un par de colecciones "duplicadas":
comprobar primero a cuál de las dos apunta de verdad el menú antes de
borrar ninguna, no fiarse del nombre con mejor pinta.

De paso se encontró que la colección "Iluminación" (categoría principal,
0 productos) no estaba publicada en ningún canal de ventas — por eso no
salía ni en el panel ni en la web. Ya está publicada igual que el resto;
sigue sin productos propios ni en sus 9 subcategorías porque, de
momento, no hay ningún producto de iluminación cargado en el catálogo.

**Regla de las categorías principales, confirmada (2026-12-05):** la
página de cualquier categoría principal (Zona DJ, Cables...) siempre
enseña la unión de sus productos propios + los de todas sus
subcategorías, sin duplicar — nunca solo una cosa o la otra. Si algún día
un producto se cuela mal clasificado directamente en la categoría
principal (en vez de en su subcategoría concreta), no desaparece: sigue
saliendo igual en el listado combinado.

## Cómo modificar todo desde Shopify (paso a paso)

Desde hoy, **todo lo que se ve como categoría/subcategoría en la web
sale de dos sitios de Shopify Admin, nunca de código**: el menú de
navegación "Categorías" (la estructura: qué es grupo y qué es
subcategoría) y las Colecciones (los productos de cada subcategoría).
No hace falta avisarnos para ninguno de estos cambios ni esperar a que
redesplieguemos nada — se ve en la web en cuanto se guarda en Shopify
(unos segundos, como mucho el tiempo de caché de la página).

1. **Mover un producto a otra subcategoría, o quitarlo de una.**
   Shopify Admin → **Productos** → abrir el producto → sección
   "Organización del producto" → **Colecciones**. Quitar la colección
   vieja y añadir la nueva (puede estar en varias a la vez si hace
   falta). Aparece solo en el mega-menú, en la cuadrícula de su
   categoría y en el listado combinado — no hace falta tocar nada más.

2. **Añadir una subcategoría nueva dentro de un grupo que ya existe**
   (p. ej. una "Cajas de ritmo" nueva dentro de "Zona DJ"):
   - Shopify Admin → **Productos → Colecciones → Crear colección**.
     Dale el título con el que quieres que se vea en la web y
     asígnale al menos 1 producto (si se crea vacía, no sale en
     ningún sitio hasta que tenga producto — es lo mismo que ya pasa
     con las categorías principales "bare", ver más abajo).
   - **Importante, no es automático:** en esa misma pantalla de la
     colección, en "Disponibilidad de venta" (abajo a la derecha),
     comprueba que está marcada para los 4 canales (Tienda online,
     Shop, Point of Sale y el canal "VictorSo" — este último es el que
     usa de verdad la web). Se encontró el 2026-12-05 una categoría
     ("Iluminación") creada sin publicar en ningún canal — no salía ni
     en el panel ni en la web, aunque la colección existía bien.
   - Shopify Admin → **Contenido → Menús** → abrir el menú principal
     (el que tiene "Categorías" como uno de sus ítems) → dentro de
     "Categorías", dentro del grupo que toque (p. ej. "Zona DJ") →
     **Añadir elemento del menú** → enlazar a esa colección nueva.
   - Opcional: en `/admin-interno/categorias` se puede elegir a mano
     la foto/icono de esa subcategoría en vez de que coja la del
     primer producto.

3. **Crear una categoría principal nueva** (un grupo al mismo nivel
   que "Zona DJ" o "Cables", no una subcategoría dentro de una que ya
   existe):
   - Crear su colección en Shopify igual que en el paso 2 (puede
     quedarse vacía de producto propio — las categorías principales
     normalmente son "bare", ver la última sección de este documento).
   - En **Contenido → Menús**, añadirla como hijo directo de
     "Categorías" (al mismo nivel que "Zona DJ", "Cables", etc.), y
     luego sus subcategorías como hijos de ella (como el paso 2).
   - Esto es **el único paso** — no hay ninguna lista en código que
     haya que tocar aparte (ver el cambio del 2026-11-30 más arriba:
     ya no hay IA que necesite conocer las categorías para clasificar).

4. **Reordenar** una categoría/subcategoría: se arrastra directamente
   en **Contenido → Menús** — se ve en el orden nuevo en la web sin
   nada más.

5. **Renombrar una categoría/subcategoría**: se puede renombrar solo el
   ítem del menú (lo que ve el cliente) sin miedo a que se "parta" nada,
   siempre que la colección que enlaza siga siendo la misma (el menú
   apunta a la colección por enlace, no por nombre). Si además se quiere
   que el nombre de la colección en Shopify coincida (por orden, no es
   obligatorio), se puede renombrar también sin problema — ya no hay
   ninguna IA que busque colecciones por título exacto, así que no hay
   riesgo de que se cree una duplicada por esto.

## Se actualiza solo (sin tocar código ni volver a desplegar)

- **Añadir productos a una subcategoría que ya existe en Shopify**
  (p. ej. meter productos en "Cables instrumento — Cables", que ahora
  está vacía): en cuanto tenga al menos 1 producto, empieza a salir
  sola en el mega-menú, en la cuadrícula de su categoría y en el
  listado combinado de esa categoría. No hace falta avisar a nadie.
- **El icono de cada subcategoría**: si no hay una carátula elegida a
  mano en `/admin-interno/categorias`, se usa la foto del primer
  producto de esa subcategoría — también se actualiza sola si cambia
  el catálogo.
- **Las 7 categorías de "Encuentra tu equipo" (home)**: salen todas
  las que son una de las 7 categorías reales, tengan producto directo
  o no (ver más abajo por qué).

## Necesita un cambio de código (un aviso rápido, no un rediseño)

- **(Actualizado 2026-11-27 — el mega-menú ya no es el de la nota
  anterior.)** El panel del mega-menú de escritorio es ahora una
  cuadrícula de 4 columnas dentro de un panel de ancho acotado
  (500-780px, ver `.mega-menu__tiles-wrap`/`.mega-menu__tiles` en
  `app/styles/app.css`) con **scroll propio pasados 460px de alto** —
  una categoría con muchas subcategorías simplemente scrollea dentro de
  su panel, no hace falta tocar nada en código cuando crece.
- **Añadir una categoría principal nueva de verdad** (no una
  subcategoría dentro de una que ya existe, sino un grupo nuevo al
  nivel de "Zona DJ" o "Cables"): sigue haciendo falta crear su
  colección "bare" en Shopify y darla de alta como hijo de "Categorías"
  en el menú de Navegación — eso es una decisión de estructura, no algo
  que Shopify pueda inventarse solo. No hace falta tocar código aparte
  para esto.

## Por qué algunas categorías no muestran productos todavía

Las 7 categorías principales son colecciones "bare" en Shopify (0
productos propios, solo organizan sus subcategorías) — salvo
"Alphatheta & Pioneer DJ", que usa la colección real de siempre
("PIONEER DJ & ALPHATHETA", con sus 46 productos). Para las otras 6,
la página de la categoría junta en el momento los productos de todas
sus subcategorías que sí tienen stock — si ahora mismo una categoría
sale con pocos productos o ninguno (como "Iluminación", vacía del
todo), es porque sus subcategorías todavía no tienen producto asignado
en Shopify, no un error de la web. En cuanto se les asigne, aparecen
solas.

## Dónde tocar si un icono no coincide

El icono genérico que se adivina por nombre para cada subcategoría sin
foto propia está en `app/lib/categoryIcons.ts` — una lista de palabras
clave (p.ej. "altavoz" → icono de altavoz). Si una subcategoría nueva
sale con el icono genérico de etiqueta por defecto, es que su nombre no
coincide con ninguna palabra clave de esa lista — se puede ampliar sin
tocar nada más. (Subirle una foto propia en `/admin-interno/categorias`
siempre tiene prioridad sobre el icono adivinado.)
