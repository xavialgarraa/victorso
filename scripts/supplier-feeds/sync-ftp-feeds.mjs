#!/usr/bin/env node
/**
 * Descarga por FTP el feed de los distribuidores que Oxygen no puede leer
 * directamente (ver app/lib/connectors/distributorFeed.server.ts — Oxygen
 * no soporta sockets TCP crudos, solo fetch HTTP). Este script corre fuera
 * de Oxygen (GitHub Actions, Node normal) y deja el catálogo troceado en
 * Firestore, usando la misma cuenta de servicio que ya usa la web.
 *
 * Variables de entorno esperadas (ver .github/workflows/sync-supplier-feeds.yml):
 *   FIREBASE_PROJECT_ID, FIREBASE_CLIENT_EMAIL, FIREBASE_PRIVATE_KEY
 *   ZENTRALMEDIA_FTP_HOST/USER/PASSWORD
 *   MIDWICH_FTP_HOST/USER/PASSWORD
 *   ALGAM_EMAIL/PASSWORD (login normal de usuario, no FTP — ver fetchAlgamiberica)
 */
import {Client} from 'basic-ftp';
import {webcrypto} from 'crypto';
import {Writable} from 'stream';

function collectorStream() {
  const chunks = [];
  const stream = new Writable({
    write(chunk, _encoding, callback) {
      chunks.push(chunk);
      callback();
    },
  });
  return {stream, chunks};
}

const CHUNK_SIZE = 80; // ver nota de tamaño máximo de documento en distributorFeed.server.ts

// --- Firestore REST, igual que app/lib/firestore.server.ts + googleAuth.server.ts,
// reescrito en JS plano porque este script corre en Node normal, no en Oxygen. ---

// Firma el JWT importando la clave como PKCS8 vía Web Crypto, igual que
// app/lib/googleAuth.server.ts (que sí funciona en producción) — evita
// depender del parser de strings PEM de Node, que en el runner de GitHub
// Actions (Node 20 + OpenSSL 3) dio "DECODER routines::unsupported" con
// createSign().sign(pem) aunque la misma clave funcionaba en local.
function pemToDer(pem) {
  const base64 = pem
    .replace(/-----BEGIN PRIVATE KEY-----/, '')
    .replace(/-----END PRIVATE KEY-----/, '')
    .replace(/\s+/g, '');
  return Buffer.from(base64, 'base64');
}

async function getGoogleAccessToken() {
  const clientEmail = (process.env.FIREBASE_CLIENT_EMAIL || '').trim().replace(/^"|"$/g, '');
  // El valor en .env va entre comillas dobles con "\n" escapado en una sola
  // línea (p.ej. "-----BEGIN...-----\nMII...\n-----END...-----\n") — si se
  // pegó tal cual en un secreto de GitHub, las comillas quedan como
  // caracteres literales y rompen el PEM, así que se quitan aquí por si acaso.
  const privateKeyPem = (process.env.FIREBASE_PRIVATE_KEY || '')
    .trim()
    .replace(/^"|"$/g, '')
    .replace(/\\n/g, '\n');
  if (!clientEmail || !privateKeyPem) throw new Error('Faltan FIREBASE_CLIENT_EMAIL / FIREBASE_PRIVATE_KEY.');

  const now = Math.floor(Date.now() / 1000);
  const header = {alg: 'RS256', typ: 'JWT'};
  const claims = {
    iss: clientEmail,
    scope: 'https://www.googleapis.com/auth/datastore',
    aud: 'https://oauth2.googleapis.com/token',
    iat: now,
    exp: now + 3600,
  };
  const b64 = (obj) => Buffer.from(JSON.stringify(obj)).toString('base64url');
  const signingInput = `${b64(header)}.${b64(claims)}`;

  const key = await webcrypto.subtle.importKey(
    'pkcs8',
    pemToDer(privateKeyPem),
    {name: 'RSASSA-PKCS1-v1_5', hash: 'SHA-256'},
    false,
    ['sign'],
  );
  const signatureBuffer = await webcrypto.subtle.sign('RSASSA-PKCS1-v1_5', key, new TextEncoder().encode(signingInput));
  const signature = Buffer.from(signatureBuffer).toString('base64url');
  const assertion = `${signingInput}.${signature}`;

  const response = await fetch('https://oauth2.googleapis.com/token', {
    method: 'POST',
    headers: {'Content-Type': 'application/x-www-form-urlencoded'},
    body: new URLSearchParams({grant_type: 'urn:ietf:params:oauth:grant-type:jwt-bearer', assertion}),
  });
  const data = await response.json();
  if (!response.ok || !data.access_token) {
    throw new Error(`No se pudo autenticar con Google: ${data.error_description || data.error || response.status}`);
  }
  return data.access_token;
}

function toFirestoreValue(value) {
  if (value === null || value === undefined) return {nullValue: null};
  if (typeof value === 'string') return {stringValue: value};
  if (typeof value === 'boolean') return {booleanValue: value};
  if (typeof value === 'number') {
    return Number.isInteger(value) ? {integerValue: String(value)} : {doubleValue: value};
  }
  if (Array.isArray(value)) return {arrayValue: {values: value.map(toFirestoreValue)}};
  if (typeof value === 'object') return {mapValue: {fields: toFirestoreFields(value)}};
  return {stringValue: String(value)};
}

function toFirestoreFields(obj) {
  const fields = {};
  for (const [key, value] of Object.entries(obj)) {
    if (value === undefined) continue;
    fields[key] = toFirestoreValue(value);
  }
  return fields;
}

async function firestoreSetDoc(token, projectId, collection, id, data) {
  const url = `https://firestore.googleapis.com/v1/projects/${projectId}/databases/(default)/documents/${collection}/${id}`;
  const response = await fetch(url, {
    method: 'PATCH',
    headers: {Authorization: `Bearer ${token}`, 'Content-Type': 'application/json'},
    body: JSON.stringify({fields: toFirestoreFields(data)}),
  });
  if (!response.ok) {
    throw new Error(`Firestore PATCH ${collection}/${id} -> ${response.status}: ${await response.text()}`);
  }
}

async function firestoreListIds(token, projectId, collection) {
  const ids = [];
  let pageToken;
  do {
    const query = pageToken ? `?pageSize=300&pageToken=${encodeURIComponent(pageToken)}&mask.fieldPaths=supplierId` : '?pageSize=300&mask.fieldPaths=supplierId';
    const url = `https://firestore.googleapis.com/v1/projects/${projectId}/databases/(default)/documents/${collection}${query}`;
    const response = await fetch(url, {headers: {Authorization: `Bearer ${token}`}});
    if (response.status === 404) break;
    if (!response.ok) throw new Error(`Firestore GET ${collection} -> ${response.status}: ${await response.text()}`);
    const data = await response.json();
    for (const doc of data.documents ?? []) ids.push(doc.name.split('/').pop());
    pageToken = data.nextPageToken;
  } while (pageToken);
  return ids;
}

function fromFirestoreValue(value) {
  if ('stringValue' in value) return value.stringValue;
  if ('integerValue' in value) return Number(value.integerValue);
  if ('doubleValue' in value) return value.doubleValue;
  if ('booleanValue' in value) return value.booleanValue;
  if ('nullValue' in value) return null;
  if ('arrayValue' in value) return (value.arrayValue.values ?? []).map(fromFirestoreValue);
  if ('mapValue' in value) return fromFirestoreFields(value.mapValue.fields ?? {});
  return null;
}

function fromFirestoreFields(fields) {
  const obj = {};
  for (const [k, v] of Object.entries(fields)) obj[k] = fromFirestoreValue(v);
  return obj;
}

async function firestoreGetDoc(token, projectId, collection, id) {
  const url = `https://firestore.googleapis.com/v1/projects/${projectId}/databases/(default)/documents/${collection}/${id}`;
  const response = await fetch(url, {headers: {Authorization: `Bearer ${token}`}});
  if (response.status === 404) return null;
  if (!response.ok) throw new Error(`Firestore GET ${collection}/${id} -> ${response.status}: ${await response.text()}`);
  const doc = await response.json();
  return fromFirestoreFields(doc.fields ?? {});
}

// Trae el catálogo que ya hubiera en Firestore ANTES de pisarlo con el
// nuevo — para poder calcular el diff del historial (altas, bajas,
// cambios de precio/stock) sin depender de que el script de la web lo
// recalcule luego.
async function fetchExistingProducts(token, projectId, supplierId) {
  const existingIds = await firestoreListIds(token, projectId, 'distributor_feed_chunks');
  const ourIds = existingIds.filter((id) => id.startsWith(`${supplierId}__`));
  const docs = await Promise.all(
    ourIds.map((id) => firestoreGetDoc(token, projectId, 'distributor_feed_chunks', id)),
  );
  return docs.flatMap((d) => d?.items ?? []);
}

async function firestoreDeleteDoc(token, projectId, collection, id) {
  const url = `https://firestore.googleapis.com/v1/projects/${projectId}/databases/(default)/documents/${collection}/${id}`;
  const response = await fetch(url, {method: 'DELETE', headers: {Authorization: `Bearer ${token}`}});
  if (!response.ok && response.status !== 404) {
    throw new Error(`Firestore DELETE ${collection}/${id} -> ${response.status}`);
  }
}

// --- CSV: parser consciente de comillas (coma o punto y coma como delimitador). ---

function splitCsvLine(line, delimiter) {
  const fields = [];
  let current = '';
  let inQuotes = false;
  for (let i = 0; i < line.length; i++) {
    const char = line[i];
    if (inQuotes) {
      if (char === '"') {
        if (line[i + 1] === '"') {
          current += '"';
          i++;
        } else {
          inQuotes = false;
        }
      } else {
        current += char;
      }
    } else if (char === '"') {
      inQuotes = true;
    } else if (char === delimiter) {
      fields.push(current);
      current = '';
    } else {
      current += char;
    }
  }
  fields.push(current);
  return fields;
}

function parseCsv(text, delimiter) {
  const lines = text.split(/\r\n|\n|\r/).filter((l) => l.trim().length > 0);
  if (lines.length === 0) return {header: [], rows: []};
  const header = splitCsvLine(lines[0], delimiter);
  const rows = lines.slice(1).map((line) => splitCsvLine(line, delimiter));
  return {header, rows};
}

// Igual que parseCsv, pero sin partir primero por líneas: el feed de Algam
// mete descripciones con saltos de línea reales dentro de campos entre
// comillas, y partir por línea antes de mirar las comillas corta esos
// campos a la mitad y desalinea todas las filas siguientes.
function parseCsvMultiline(text, delimiter) {
  const rows = [];
  let row = [];
  let field = '';
  let inQuotes = false;
  for (let i = 0; i < text.length; i++) {
    const char = text[i];
    if (inQuotes) {
      if (char === '"') {
        if (text[i + 1] === '"') {
          field += '"';
          i++;
        } else {
          inQuotes = false;
        }
      } else {
        field += char;
      }
    } else if (char === '"') {
      inQuotes = true;
    } else if (char === delimiter) {
      row.push(field);
      field = '';
    } else if (char === '\r') {
      // se ignora, \n cierra la fila
    } else if (char === '\n') {
      row.push(field);
      rows.push(row);
      row = [];
      field = '';
    } else {
      field += char;
    }
  }
  if (field.length > 0 || row.length > 0) {
    row.push(field);
    rows.push(row);
  }
  const [header, ...dataRows] = rows;
  return {header: header ?? [], rows: dataRows.filter((r) => r.length > 1)};
}

function parseEsNumber(raw) {
  const cleaned = String(raw ?? '').trim().replace(/\./g, '').replace(',', '.');
  const value = Number(cleaned);
  return Number.isFinite(value) ? value : 0;
}

function normalizeEan(raw) {
  return String(raw ?? '').trim().replace(/^0+(?=\d)/, '');
}

// Zentralmedia y Midwich mandan las fotos en http:// — en producción
// (la web va por https) el navegador las bloquea como "contenido mixto".
// Ambos dominios sí responden por https, así que basta con forzarlo aquí.
function toHttps(url) {
  return url.replace(/^http:\/\//i, 'https://');
}

// --- Zentralmedia: un único CSV, ; delimitado, todo en una fila. ---

async function fetchZentralmedia() {
  const client = new Client(20000);
  try {
    await client.access({
      host: process.env.ZENTRALMEDIA_FTP_HOST,
      user: process.env.ZENTRALMEDIA_FTP_USER,
      password: process.env.ZENTRALMEDIA_FTP_PASSWORD,
      secure: false,
    });
    const {stream, chunks} = collectorStream();
    await client.downloadTo(stream, 'articulos.csv');
    const text = Buffer.concat(chunks).toString('latin1');
    const {rows} = parseCsv(text, ';');
    const products = [];
    for (const r of rows) {
      const ean = normalizeEan(r[11]);
      if (!ean) continue;
      products.push({
        supplierId: 'zentralmedia',
        ean,
        sku: (r[0] || '').trim(),
        title: (r[6] || '').trim(),
        brand: (r[1] || '').trim(),
        category: (r[5] || '').trim(),
        description: (r[8] || '').trim().slice(0, 2000),
        imageUrl: toHttps((r[16] || '').trim()),
        price: parseEsNumber(r[14]), // PVP_ConIVA
        stock: Math.max(0, Math.round(parseEsNumber(r[12]))),
      });
    }
    return products;
  } finally {
    client.close();
  }
}

// --- Midwich: catálogo + stock en ficheros separados, cruzados por EAN. ---

async function downloadText(client, remoteFile) {
  const {stream, chunks} = collectorStream();
  await client.downloadTo(stream, remoteFile);
  return Buffer.concat(chunks).toString('latin1');
}

async function fetchMidwich() {
  const client = new Client(20000);
  try {
    await client.access({
      host: process.env.MIDWICH_FTP_HOST,
      user: process.env.MIDWICH_FTP_USER,
      password: process.env.MIDWICH_FTP_PASSWORD,
      secure: false,
    });
    // No se pueden descargar dos ficheros a la vez con el mismo cliente FTP
    // (basic-ftp no soporta operaciones concurrentes en una sola conexión).
    const catalogText = await downloadText(client, 'EARPRO_Tarifa_Prosumer_Premium_con_imagenes.csv');
    const stockText = await downloadText(client, 'EARPRO_stock_report.csv');

    const stockByEan = new Map();
    const {rows: stockRows} = parseCsv(stockText, ',');
    for (const r of stockRows) {
      const ean = normalizeEan(r[1]);
      if (ean) stockByEan.set(ean, Math.max(0, Math.round(parseEsNumber(r[2]))));
    }

    // Ojo: la cabecera de este fichero usa comas, pero las filas de datos
    // vienen separadas por ";" — confirmado inspeccionando el feed real.
    const {rows: catalogRows} = parseCsv(catalogText, ';');
    const products = [];
    for (const r of catalogRows) {
      const ean = normalizeEan(r[8]);
      if (!ean) continue;
      products.push({
        supplierId: 'midwich',
        ean,
        sku: (r[1] || '').trim(),
        title: (r[5] || '').trim(),
        brand: '',
        category: (r[0] || '').trim(),
        description: (r[6] || '').trim().slice(0, 2000),
        imageUrl: toHttps((r[14] || '').trim()),
        price: parseEsNumber(r[2]), // STREET PRICE IVA Incl
        stock: stockByEan.get(ean) ?? 0,
      });
    }
    return products;
  } finally {
    client.close();
  }
}

// --- Algam Ibérica: no es FTP, es un CSV autenticado tras un login normal
// de usuario (email + contraseña) contra su IAM, que es un Keycloak
// estándar (iam.algamiberica.com). Como no hay API de token directo
// documentada, se simula el mismo viaje que hace el navegador: pedir la
// página de login, rellenar el formulario y seguir las redirecciones hasta
// que la web (www.algamiberica.com) deja su propia cookie de sesión. ---

const ALGAM_BASE_URL = 'https://www.algamiberica.com';
const ALGAM_AUTH_URL = 'https://iam.algamiberica.com/realms/AlgamIberica/protocol/openid-connect/auth';

function decodeHtmlAttr(value) {
  return value.replace(/&amp;/g, '&').replace(/&quot;/g, '"').replace(/&#0?39;/g, "'");
}

// Cookies por dominio (Keycloak y la web no comparten las suyas) — fetch de
// Node no las gestiona solo entre llamadas, hay que ir guardándolas a mano.
class CookieJar {
  constructor() {
    this.byHost = new Map();
  }
  capture(response, url) {
    const host = new URL(url).hostname;
    const setCookies = typeof response.headers.getSetCookie === 'function' ? response.headers.getSetCookie() : [];
    if (setCookies.length === 0) return;
    if (!this.byHost.has(host)) this.byHost.set(host, new Map());
    const map = this.byHost.get(host);
    for (const raw of setCookies) {
      const pair = raw.split(';')[0];
      const eq = pair.indexOf('=');
      if (eq === -1) continue;
      map.set(pair.slice(0, eq).trim(), pair.slice(eq + 1).trim());
    }
  }
  header(url) {
    const host = new URL(url).hostname;
    const map = this.byHost.get(host);
    if (!map || map.size === 0) return undefined;
    return Array.from(map.entries()).map(([k, v]) => `${k}=${v}`).join('; ');
  }
}

async function jarFetch(jar, url, init = {}) {
  const headers = new Headers(init.headers || {});
  const cookie = jar.header(url);
  if (cookie) headers.set('cookie', cookie);
  const response = await fetch(url, {...init, headers, redirect: 'manual'});
  jar.capture(response, url);
  return response;
}

// Sigue a mano las redirecciones 3xx (en vez de dejar que fetch lo haga
// solo) para poder capturar las cookies de CADA salto — el login pasa por
// dos dominios (iam.algamiberica.com para Keycloak, www.algamiberica.com
// para la sesión de la web) y cada uno deja las suyas, que hacen falta
// para el siguiente paso.
async function followRedirects(jar, startUrl, init, maxHops = 8) {
  let url = startUrl;
  let response = await jarFetch(jar, url, init);
  let hops = 0;
  while ([301, 302, 303, 307, 308].includes(response.status) && hops < maxHops) {
    const location = response.headers.get('location');
    if (!location) break;
    url = new URL(location, url).toString();
    response = await jarFetch(jar, url);
    hops++;
  }
  return {response, url};
}

function parseAlgamNumber(raw) {
  // A diferencia de Zentralmedia/Midwich, este feed usa el punto como
  // separador decimal (86.73, no 86,73) — parseEsNumber le quitaría el
  // punto como si fuera de millar y lo destrozaría.
  const value = Number(String(raw ?? '').trim().replace(',', '.'));
  return Number.isFinite(value) ? value : 0;
}

async function fetchAlgamiberica() {
  const email = (process.env.ALGAM_EMAIL || '').trim();
  const password = process.env.ALGAM_PASSWORD || '';
  if (!email || !password) throw new Error('Faltan ALGAM_EMAIL / ALGAM_PASSWORD.');

  const jar = new CookieJar();
  const authUrl = `${ALGAM_AUTH_URL}?${new URLSearchParams({
    client_id: 'login',
    redirect_uri: `${ALGAM_BASE_URL}/callback`,
    response_type: 'code',
    scope: 'openid',
  })}`;

  const {response: loginPage, url: loginPageUrl} = await followRedirects(jar, authUrl);
  if (loginPage.status !== 200) {
    throw new Error(`No se pudo abrir el login de Algam (status ${loginPage.status} en ${loginPageUrl}).`);
  }
  const loginHtml = await loginPage.text();
  // No se busca por un id concreto (p.ej. "kc-form-login", el de los temas
  // por defecto de Keycloak) porque esta instalación usa un tema propio —
  // comprobado a mano que la página de login solo tiene un <form>, así que
  // basta con coger el primero que tenga un atributo "action".
  const formMatch =
    loginHtml.match(/<form\b[^>]*\baction="([^"]*)"[^>]*>/i) ||
    loginHtml.match(/<form\b[^>]*\baction='([^']*)'[^>]*>/i) ||
    loginHtml.match(/"loginAction"\s*:\s*"((?:[^"\\]|\\.)*)"/);
  if (!formMatch) {
    const loginActionIdx = loginHtml.indexOf('loginAction');
    throw new Error(
      `No se encontró el formulario de login de Algam (puede que hayan cambiado la página). ` +
        `Diagnóstico: url=${loginPageUrl} length=${loginHtml.length} ` +
        `aroundLoginAction=${JSON.stringify(loginHtml.slice(Math.max(0, loginActionIdx - 50), loginActionIdx + 300))}`,
    );
  }
  // Puede venir de un <form action="..."> (HTML, entidades &amp;) o de un
  // "loginAction":"..." embebido en un <script> como JSON (temas a medida
  // tipo Keycloakify — barras escapadas como \/) — se decodifica cada uno
  // a su manera.
  const actionUrl = formMatch[1].includes('\\')
    ? JSON.parse(`"${formMatch[1]}"`)
    : decodeHtmlAttr(formMatch[1]);

  const {response: afterLogin, url: afterLoginUrl} = await followRedirects(jar, actionUrl, {
    method: 'POST',
    headers: {'content-type': 'application/x-www-form-urlencoded'},
    body: new URLSearchParams({username: email, password, credentialId: ''}),
  });

  // Si tras enviar el formulario seguimos en iam.algamiberica.com (no nos
  // ha devuelto a la web), el login no se ha completado — credenciales
  // incorrectas o Keycloak pidiendo algo más (verificación extra, cambio
  // de contraseña obligatorio...).
  if (!afterLoginUrl.startsWith(ALGAM_BASE_URL)) {
    throw new Error(`El login de Algam no terminó en la web (se quedó en ${afterLoginUrl}) — revisa ALGAM_EMAIL/ALGAM_PASSWORD o si pide algo más que email+contraseña.`);
  }
  if (afterLogin.status !== 200) {
    throw new Error(`La sesión de Algam no se estableció bien (status ${afterLogin.status} en ${afterLoginUrl}).`);
  }

  const csvResponse = await jarFetch(jar, `${ALGAM_BASE_URL}/es/usuari/descarregues/marques`);
  if (csvResponse.status !== 200) {
    throw new Error(`No se pudo descargar el CSV de Algam (status ${csvResponse.status}) — ¿sigue siendo válida la sesión?`);
  }
  const buffer = Buffer.from(await csvResponse.arrayBuffer());
  // Igual que Zentralmedia/Midwich: el feed viene en Windows-1252/Latin-1,
  // no UTF-8 (si no, los acentos salen rotos).
  const text = buffer.toString('latin1');
  const {header, rows} = parseCsvMultiline(text, ';');

  const col = (name) => header.indexOf(name);
  const idxEan = col('Código EAN');
  const idxId = col('ID');
  const idxNombre = col('Nombre');
  const idxDescripcion = col('Descripción');
  const idxMarca = col('Marca');
  const idxFamilia = col('Familia');
  const idxStockFlag = col('Stock');
  const idxCantidad = col('Cantidad');
  const idxPVPii = col('PVPii');
  const idxImg1 = col('img_1');
  if (idxEan === -1) {
    throw new Error('El CSV de Algam no tiene la columna "Código EAN" esperada — puede que hayan cambiado el formato.');
  }

  const products = [];
  for (const r of rows) {
    const ean = normalizeEan(r[idxEan]);
    if (!ean) continue; // sin EAN no hay forma de cruzarlo con Shopify
    const hasStock = (r[idxStockFlag] || '').trim().toLowerCase().startsWith('s');
    products.push({
      supplierId: 'algamiberica',
      ean,
      sku: (r[idxId] || '').trim(),
      title: (r[idxNombre] || '').trim(),
      brand: (r[idxMarca] || '').trim(),
      category: (r[idxFamilia] || '').trim(),
      description: (r[idxDescripcion] || '').trim().slice(0, 2000),
      imageUrl: toHttps((r[idxImg1] || '').trim()),
      price: parseAlgamNumber(r[idxPVPii]),
      stock: hasStock ? Math.max(0, Math.round(parseAlgamNumber(r[idxCantidad]))) : 0,
    });
  }
  return products;
}

// Tope por lista — con esto hay de sobra para un día normal (altas/bajas/
// cambios suelen ser un puñado), y evita que un día con un cambio masivo de
// verdad (p. ej. el distribuidor manda el feed vacío por error) reviente el
// límite de 1 MiB por documento de Firestore. Si se corta, el total de
// arriba (added/removed/...) sigue siendo el real — solo la lista detallada
// se queda corta, nunca al revés.
const DETAIL_LIST_CAP = 200;

// Compara el catálogo de antes y el de ahora (por EAN) para el historial
// del panel — no solo cuántos han cambiado, sino CUÁLES (ver "details" más
// abajo), para poder desplegar la fila y verlo sin tener que ir a buscarlo
// a mano en el feed del distribuidor.
function diffProducts(oldProducts, newProducts) {
  const oldByEan = new Map(oldProducts.map((p) => [p.ean, p]));
  const newByEan = new Map(newProducts.map((p) => [p.ean, p]));

  const added = [];
  const removed = [];
  const changed = [];
  let priceChanged = 0;
  let stockChanged = 0;

  for (const [ean, newP] of newByEan) {
    if (!oldByEan.has(ean)) added.push({ean, title: newP.title, sku: newP.sku});
  }
  for (const [ean, oldP] of oldByEan) {
    if (!newByEan.has(ean)) removed.push({ean, title: oldP.title, sku: oldP.sku});
  }
  for (const [ean, oldP] of oldByEan) {
    const newP = newByEan.get(ean);
    if (!newP) continue;
    const priceDiff = oldP.price !== newP.price;
    const stockDiff = oldP.stock !== newP.stock;
    if (priceDiff) priceChanged++;
    if (stockDiff) stockChanged++;
    if (priceDiff || stockDiff) {
      changed.push({
        ean,
        title: newP.title,
        sku: newP.sku,
        priceFrom: priceDiff ? oldP.price : null,
        priceTo: priceDiff ? newP.price : null,
        stockFrom: stockDiff ? oldP.stock : null,
        stockTo: stockDiff ? newP.stock : null,
      });
    }
  }

  return {
    added: added.length,
    removed: removed.length,
    priceChanged,
    stockChanged,
    details: {
      added: added.slice(0, DETAIL_LIST_CAP),
      removed: removed.slice(0, DETAIL_LIST_CAP),
      changed: changed.slice(0, DETAIL_LIST_CAP),
    },
  };
}

// Id de documento válido para Firestore (sin "/") y ordenable por fecha
// a simple vista en el panel — un documento por ejecución, no uno por
// día, así que si alguna vez se relanza a mano en el mismo día no se
// pisan entre sí.
function historyDocId(supplierId, isoDate) {
  return `${supplierId}__${isoDate.replace(/[:.]/g, '-')}`;
}

const HISTORY_KEEP = 60; // ~2 meses de sync diaria — de sobra para el panel.

// Corre una vez al día, así que sin esto el historial crecería para
// siempre — se queda solo con las últimas HISTORY_KEEP ejecuciones de
// cada proveedor (el id ya ordena por fecha al ser ISO).
async function pruneHistory(token, projectId, supplierId) {
  const allIds = await firestoreListIds(token, projectId, 'distributor_sync_history');
  const ourIds = allIds.filter((id) => id.startsWith(`${supplierId}__`)).sort();
  const toDelete = ourIds.slice(0, Math.max(0, ourIds.length - HISTORY_KEEP));
  for (const id of toDelete) {
    await firestoreDeleteDoc(token, projectId, 'distributor_sync_history', id);
  }
}

// --- Orquestación: descarga, trocea y escribe en Firestore. ---

async function syncSupplier(token, projectId, supplierId, fetchFn) {
  const ranAt = new Date().toISOString();
  let oldProducts = [];
  try {
    console.log(`[${supplierId}] descargando...`);
    const products = await fetchFn();
    console.log(`[${supplierId}] ${products.length} productos con EAN.`);

    const existingIds = await firestoreListIds(token, projectId, 'distributor_feed_chunks');
    const staleIds = existingIds.filter((id) => id.startsWith(`${supplierId}__`));
    // El catálogo de antes se trae ANTES de pisar los chunks, para el
    // diff del historial — solo hace falta si de verdad había algo ya.
    if (staleIds.length > 0) {
      const docs = await Promise.all(staleIds.map((id) => firestoreGetDoc(token, projectId, 'distributor_feed_chunks', id)));
      oldProducts = docs.flatMap((d) => d?.items ?? []);
    }

    const chunkCount = Math.ceil(products.length / CHUNK_SIZE) || 0;
    for (let i = 0; i < chunkCount; i++) {
      const items = products.slice(i * CHUNK_SIZE, (i + 1) * CHUNK_SIZE);
      await firestoreSetDoc(token, projectId, 'distributor_feed_chunks', `${supplierId}__${i}`, {
        supplierId,
        chunkIndex: i,
        items,
      });
    }

    // Borra los chunks que ya no hacen falta si el catálogo se ha reducido.
    for (const id of staleIds) {
      const idx = Number(id.split('__')[1]);
      if (!(idx < chunkCount)) await firestoreDeleteDoc(token, projectId, 'distributor_feed_chunks', id);
    }

    await firestoreSetDoc(token, projectId, 'distributor_feed_meta', supplierId, {
      supplierId,
      updatedAt: ranAt,
      totalCount: products.length,
      chunkCount,
    });
    console.log(`[${supplierId}] escrito en Firestore (${chunkCount} chunks).`);

    const diff = diffProducts(oldProducts, products);
    await firestoreSetDoc(token, projectId, 'distributor_sync_history', historyDocId(supplierId, ranAt), {
      supplierId,
      ranAt,
      ok: true,
      totalCount: products.length,
      ...diff,
    });
    await pruneHistory(token, projectId, supplierId);
  } catch (error) {
    // Un fallo (FTP caído, fichero con formato distinto...) también
    // queda anotado — si no, un día sin sync pasa desapercibido en el
    // panel hasta que alguien se fija en la fecha de "última sync".
    await firestoreSetDoc(token, projectId, 'distributor_sync_history', historyDocId(supplierId, ranAt), {
      supplierId,
      ranAt,
      ok: false,
      error: error instanceof Error ? error.message : String(error),
    }).catch((e) => console.error(`[${supplierId}] no se pudo anotar el fallo en el historial:`, e));
    throw error;
  }
}

async function main() {
  const projectId = process.env.FIREBASE_PROJECT_ID;
  if (!projectId) throw new Error('Falta FIREBASE_PROJECT_ID.');
  const token = await getGoogleAccessToken();

  const results = await Promise.allSettled([
    syncSupplier(token, projectId, 'zentralmedia', fetchZentralmedia),
    syncSupplier(token, projectId, 'midwich', fetchMidwich),
    syncSupplier(token, projectId, 'algamiberica', fetchAlgamiberica),
  ]);

  let failed = false;
  for (const r of results) {
    if (r.status === 'rejected') {
      failed = true;
      console.error(r.reason);
    }
  }
  if (failed) process.exit(1);
}

main();
