import {getDoc, setDoc} from '~/lib/firestore.server';
import {buildProductDescriptionHtml, type DescriptionFeature, type DescriptionSpec} from '~/lib/productDescriptionTemplate';

/**
 * Versión genérica de la IA de descripciones que antes solo usaba StelOrder
 * (ver stelorderDescriptions.server.ts, que sigue el mismo esquema). Esta la
 * usan los demás sitios donde se crean productos sin que una persona
 * escriba la descripción a mano: la creación desde distribuidores
 * (Zentralmedia/Midwich/Walkasse, ver distributorSync.server.ts), "Crear
 * producto" y el relleno de huecos/formato en productos ya existentes (ver
 * admin-interno/descripcion.tsx).
 *
 * Se cachea en Firestore (colección "product_descriptions_ai") para no
 * regenerar ni gastar tokens de más si se vuelve a procesar el mismo
 * producto — la clave la decide quien llama (EAN para productos que
 * todavía no existen en Shopify, id de Shopify para los que ya existen).
 */

const COLLECTION = 'product_descriptions_ai';

type DescriptionDoc = {
  intro: string;
  features: DescriptionFeature[];
  specs: DescriptionSpec[];
  basedOnOriginal: boolean;
  generatedAt: string;
};

// Las entradas de antes de separar intro/features/specs solo tenían
// "description" (un texto suelto) — se detectan así para regenerarlas en
// vez de servirlas tal cual del caché (que saldrían sin specs ni
// características, aunque la plantilla ya las soporte).
function isStructuredDoc(doc: unknown): doc is DescriptionDoc {
  return Boolean(doc) && typeof (doc as DescriptionDoc).intro === 'string';
}

function stripHtml(html: string): string {
  return html.replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim();
}

function wrapAsTemplate(doc: Pick<DescriptionDoc, 'intro' | 'features' | 'specs'>): string {
  return buildProductDescriptionHtml({intro: doc.intro, features: doc.features, specs: doc.specs, videos: []});
}

type AIResult = {intro: string; features: DescriptionFeature[]; specs: DescriptionSpec[]};

function parseAIResponse(raw: string): AIResult {
  // La IA a veces envuelve el JSON en ```json ... ``` pese a que se le pide
  // que no lo haga — se quita antes de parsear en vez de fallar por eso.
  const cleaned = raw.trim().replace(/^```(?:json)?\s*/i, '').replace(/```\s*$/, '');
  const parsed = JSON.parse(cleaned) as {
    intro?: unknown;
    features?: Array<{icon?: unknown; title?: unknown; text?: unknown}>;
    specs?: Array<{label?: unknown; value?: unknown}>;
  };
  const intro = typeof parsed.intro === 'string' ? parsed.intro.trim() : '';
  const features = Array.isArray(parsed.features)
    ? parsed.features
        .map((f) => ({icon: String(f.icon ?? '').trim(), title: String(f.title ?? '').trim(), text: String(f.text ?? '').trim()}))
        .filter((f) => f.title && f.text)
    : [];
  const specs = Array.isArray(parsed.specs)
    ? parsed.specs
        .map((s) => ({label: String(s.label ?? '').trim(), value: String(s.value ?? '').trim()}))
        .filter((s) => s.label && s.value)
    : [];
  if (!intro) throw new Error('La IA no devolvió "intro".');
  return {intro, features, specs};
}

async function generateWithAI(
  apiKey: string,
  title: string,
  vendor: string,
  category: string,
  originalText: string | null,
): Promise<AIResult> {
  const schemaNote = `Responde SOLO con un JSON válido (sin \`\`\`, sin explicaciones), con esta forma exacta:
{"intro": "2-4 frases, sin listas, español de España", "features": [{"icon": "", "title": "Título corto", "text": "1-2 frases"}], "specs": [{"label": "Campo", "value": "Valor"}]}

"features": 3-5 características destacadas, cualitativas (no inventes cifras si no las tienes). "icon" es opcional, déjalo como "" casi siempre.
"specs": SOLO datos técnicos concretos que aparezcan explícitamente en lo que te doy (potencias, medidas, frecuencias, resoluciones, entradas/salidas, alimentación, etc.) — convertidos a filas "campo: valor". Si no hay ningún dato técnico concreto, devuelve "specs": [].`;

  const prompt = originalText
    ? `Eres redactor de una tienda española de equipamiento profesional de DJ, sonido, iluminación y AV. Te doy la descripción ORIGINAL de un producto, tal como la escribió el proveedor (puede estar en catalán, castellano, inglés, o mezcla, y puede ser muy escueta, o tener los datos técnicos enterrados en un único párrafo). A partir de ella, escribe una introducción corta de venta, y separa aparte las características destacadas y las especificaciones técnicas — sin inventar ni quitar ningún dato técnico real que aparezca en el original: tradúcelos y consérvalos tal cual, solo reorganizados.

Producto: ${title}
Marca: ${vendor}
Categoría: ${category}
Descripción original: ${originalText}

${schemaNote}`
    : `Escribe una descripción de producto para una tienda de equipamiento profesional de DJ, sonido, iluminación y AV. No inventes especificaciones técnicas concretas (potencias, medidas, etc.) que no te doy — la introducción y las características describen de forma genérica pero útil qué es y para qué sirve, y "specs" se queda vacío.

Producto: ${title}
Marca: ${vendor}
Categoría: ${category}

${schemaNote}`;

  const response = await fetch('https://api.anthropic.com/v1/messages', {
    method: 'POST',
    headers: {
      'x-api-key': apiKey,
      'anthropic-version': '2023-06-01',
      'content-type': 'application/json',
    },
    body: JSON.stringify({
      model: 'claude-haiku-4-5-20251001',
      max_tokens: 900,
      messages: [{role: 'user', content: prompt}],
    }),
  });

  if (!response.ok) throw new Error(`Anthropic API error (${response.status}) generando descripción.`);
  const result = (await response.json()) as {content?: Array<{text?: string}>};
  return parseAIResponse(result.content?.[0]?.text || '');
}

/** Devuelve la descripción final (pasada por IA cuando hay clave disponible)
 * para un producto, identificado por "cacheKey" (EAN si todavía no existe
 * en Shopify, id de Shopify si ya existe). */
export async function getAIProductDescription(
  env: Env,
  cacheKey: string,
  {
    title,
    vendor,
    category,
    originalText,
    force,
  }: {title: string; vendor: string; category: string; originalText: string | null; force?: boolean},
): Promise<{html: string; basedOnOriginal: boolean}> {
  const cleanOriginal = originalText ? stripHtml(originalText) : null;
  const hasOriginal = Boolean(cleanOriginal);

  // "force" se usa desde "Completar con características y specs" (ver
  // admin-interno/descripcion.tsx): ahí el objetivo es precisamente
  // regenerar un producto cuyo caché ya existe pero se quedó solo con la
  // intro (de cuando la IA todavía no sacaba características/specs) — sin
  // esto, servir ese caché tal cual hacía que el lote no cambiara nada.
  const cached = force ? null : await getDoc<DescriptionDoc>(env, COLLECTION, cacheKey);
  if (isStructuredDoc(cached)) return {html: wrapAsTemplate(cached), basedOnOriginal: cached.basedOnOriginal};

  if (!env.ANTHROPIC_API_KEY) {
    // Sin IA disponible: mejor el original tal cual (si hay) que nada.
    return {html: cleanOriginal ? wrapAsTemplate({intro: cleanOriginal, features: [], specs: []}) : '', basedOnOriginal: hasOriginal};
  }

  let aiResult: AIResult;
  try {
    aiResult = await generateWithAI(env.ANTHROPIC_API_KEY, title, vendor, category, cleanOriginal);
  } catch (error) {
    console.error('[productDescriptionAI]', cacheKey, error);
    return {html: cleanOriginal ? wrapAsTemplate({intro: cleanOriginal, features: [], specs: []}) : '', basedOnOriginal: hasOriginal};
  }

  await setDoc(env, COLLECTION, cacheKey, {
    ...aiResult,
    basedOnOriginal: hasOriginal,
    generatedAt: new Date().toISOString(),
  } satisfies DescriptionDoc);

  return {html: wrapAsTemplate(aiResult), basedOnOriginal: hasOriginal};
}
