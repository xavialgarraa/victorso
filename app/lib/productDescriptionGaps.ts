// Sin sufijo ".server" a propósito: a diferencia de productDescriptionAI.server.ts
// (que llama a Firestore/Anthropic), esto es lógica pura y se usa también
// desde el componente de admin-interno/descripcion.tsx, no solo desde su
// loader/action — un módulo ".server" ahí rompería el bundle de cliente.
function stripHtml(html: string): string {
  return html.replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim();
}

/** Un producto "sin descripción de verdad" — vacío, o con un texto tan
 * corto que es claramente un título pegado sin más. Nunca decide
 * sobrescribir algo que ya parece una descripción real. */
export function looksLikeMissingDescription(descriptionHtml: string): boolean {
  const text = stripHtml(descriptionHtml || '');
  return text.length < 25;
}

/** Si la descripción está hecha con nuestra plantilla (ver
 * productDescriptionTemplate.ts, reconocible por la clase "ps-wrap") — la
 * genere quien la genere: a mano desde admin-interno/descripcion.tsx, o
 * automáticamente desde la IA (ver productDescriptionAI.server.ts /
 * stelorderDescriptions.server.ts, que ahora envuelven su texto con la
 * misma plantilla en vez de un <p> suelto). */
export function looksLikeTemplatedDescription(descriptionHtml: string): boolean {
  return (descriptionHtml || '').includes('class="ps-wrap"');
}

/** Tiene contenido real, pero no está hecho con nuestra plantilla — el caso
 * típico es un párrafo suelto pegado tal cual del proveedor/ERP, o escrito
 * a mano sin pasar por el formulario. Distinto de "sin descripción": aquí
 * SÍ hay texto que conservar (como base para la IA), solo falta darle el
 * formato acordado. */
export function looksLikeUnstructuredDescription(descriptionHtml: string): boolean {
  return !looksLikeMissingDescription(descriptionHtml) && !looksLikeTemplatedDescription(descriptionHtml);
}

/** Ya está hecha con la plantilla, pero solo tiene la introducción — sin
 * ninguna característica destacada ni tabla de especificaciones (el "diseño"
 * de verdad: bullets con icono, tabla de specs). Pasaba con las primeras
 * versiones de la IA, que solo generaban un párrafo y lo envolvían con la
 * plantilla, sin sacar características/specs del texto original. */
export function looksLikeIntroOnlyTemplate(descriptionHtml: string): boolean {
  const html = descriptionHtml || '';
  return looksLikeTemplatedDescription(html) && !html.includes('class="ps-feature"') && !html.includes('class="ps-specs"');
}
