import {getDoc, setDoc} from '~/lib/firestore.server';
import type {StelOrderProduct} from '~/lib/connectors/stelorder.server';
import type {StelOrderCategory} from '~/lib/connectors/stelorderCategories.server';
import {buildProductDescriptionHtml, type DescriptionFeature, type DescriptionSpec} from '~/lib/productDescriptionTemplate';

/**
 * Descripción de cada producto: SIEMPRE pasa por IA, en español (la tienda
 * usa "es" como idioma principal — Translate & Adapt se encarga de las
 * demás). Si StelOrder ya trae una descripción, se usa como base real (la
 * IA la traduce/pule pero no puede inventar ni quitar datos técnicos que
 * ya aparezcan ahí); si no hay ninguna, se genera desde cero a partir de
 * título+marca+categoría. Se cachea en Firestore (colección
 * "stelorder_descriptions", 1 doc por id de producto) para no regenerarla
 * en cada sincronización.
 */

const COLLECTION = 'stelorder_descriptions';

type DescriptionDoc = {
  intro: string;
  features: DescriptionFeature[];
  specs: DescriptionSpec[];
  basedOnOriginal: boolean;
  generatedAt: string;
};

// Las entradas de antes de separar intro/features/specs solo tenían
// "description" (un texto suelto) — se detectan así para regenerarlas en
// vez de servirlas tal cual del caché (saldrían sin specs ni
// características, aunque la plantilla ya las soporte).
function isStructuredDoc(doc: unknown): doc is DescriptionDoc {
  return Boolean(doc) && typeof (doc as DescriptionDoc).intro === 'string';
}

function stripHtml(html: string): string {
  return html.replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim();
}

// Misma plantilla que el resto de la web (ver productDescriptionTemplate.ts)
function wrapAsTemplate(doc: Pick<DescriptionDoc, 'intro' | 'features' | 'specs'>): string {
  return buildProductDescriptionHtml({intro: doc.intro, features: doc.features, specs: doc.specs, videos: []});
}

type AIResult = {intro: string; features: DescriptionFeature[]; specs: DescriptionSpec[]};

function parseAIResponse(raw: string): AIResult {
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
  category: StelOrderCategory,
  originalText: string | null,
): Promise<AIResult> {
  const schemaNote = `Responde SOLO con un JSON válido (sin \`\`\`, sin explicaciones), con esta forma exacta:
{"intro": "2-4 frases, sin listas, español de España", "features": [{"icon": "", "title": "Título corto", "text": "1-2 frases"}], "specs": [{"label": "Campo", "value": "Valor"}]}

"features": 3-5 características destacadas, cualitativas (no inventes cifras si no las tienes). "icon" es opcional, déjalo como "" casi siempre.
"specs": SOLO datos técnicos concretos que aparezcan explícitamente en lo que te doy (potencias, medidas, frecuencias, resoluciones, entradas/salidas, alimentación, etc.) — convertidos a filas "campo: valor". Si no hay ningún dato técnico concreto, devuelve "specs": [].`;

  const prompt = originalText
    ? `Eres redactor de una tienda española de equipamiento profesional de DJ, sonido, iluminación y AV. Te doy la descripción ORIGINAL de un producto, tal como la escribió el proveedor (puede estar en catalán, castellano, o mezcla, y puede ser muy escueta, o tener los datos técnicos enterrados en un único párrafo). A partir de ella, escribe una introducción corta de venta, y separa aparte las características destacadas y las especificaciones técnicas — sin inventar ni quitar ningún dato técnico real que aparezca en el original: tradúcelos y consérvalos tal cual, solo reorganizados.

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
  const data = (await response.json()) as {content?: Array<{text?: string}>};
  return parseAIResponse(data.content?.[0]?.text || '');
}

/** Devuelve la descripción final (siempre pasada por IA) a usar para un producto. */
export async function getStelOrderDescription(
  env: Env,
  product: StelOrderProduct,
  category: StelOrderCategory,
  vendor: string,
): Promise<{html: string; basedOnOriginal: boolean}> {
  const originalText = product.description ? stripHtml(product.description) : null;
  const hasOriginal = Boolean(originalText);

  const cached = await getDoc<DescriptionDoc>(env, COLLECTION, String(product.id));
  if (isStructuredDoc(cached)) return {html: wrapAsTemplate(cached), basedOnOriginal: cached.basedOnOriginal};

  if (!env.ANTHROPIC_API_KEY) {
    // Sin IA disponible: mejor usar el original tal cual (si hay) que
    // dejar el producto sin descripción.
    return {html: originalText ? wrapAsTemplate({intro: originalText, features: [], specs: []}) : '', basedOnOriginal: hasOriginal};
  }

  let aiResult: AIResult;
  try {
    aiResult = await generateWithAI(env.ANTHROPIC_API_KEY, product.name, vendor, category, originalText);
  } catch (error) {
    console.error('[stelorderDescriptions] generate', product.id, error);
    return {html: originalText ? wrapAsTemplate({intro: originalText, features: [], specs: []}) : '', basedOnOriginal: hasOriginal};
  }

  await setDoc(env, COLLECTION, String(product.id), {
    ...aiResult,
    basedOnOriginal: hasOriginal,
    generatedAt: new Date().toISOString(),
  } satisfies DescriptionDoc);

  return {html: wrapAsTemplate(aiResult), basedOnOriginal: hasOriginal};
}
