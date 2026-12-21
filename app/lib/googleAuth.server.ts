/**
 * OAuth2 "JWT Bearer" flow para autenticar como la cuenta de servicio de
 * Firebase contra APIs de Google (Firestore) desde el servidor, sin el SDK
 * "firebase-admin" (no compatible con el runtime de Oxygen/Workers — ver
 * la nota igual en firebaseAuth.server.ts). Es el mismo patrón: firmamos
 * un JWT con la clave privada de la cuenta de servicio usando Web Crypto,
 * lo cambiamos por un access_token en el endpoint de Google, y lo
 * cacheamos hasta que caduque.
 */

const FIRESTORE_SCOPE = 'https://www.googleapis.com/auth/datastore';
const TOKEN_URL = 'https://oauth2.googleapis.com/token';

let cachedToken: {accessToken: string; expiresAt: number} | null = null;
// En un arranque en frío (worker recién despertado), el loader de
// /admin-interno/distribuidores pide varias cosas de Firestore A LA VEZ
// (Promise.all) — sin esto, cada una ve el caché vacío y le pide a Google
// SU PROPIO token al mismo tiempo, varias peticiones idénticas en el
// mismo segundo. Google puede rechazar ese JWT ya usado en la segunda
// petición en adelante, y eso era el 500 real que solo pasaba "la
// primera vez" (recargar ya encontraba el token cacheado de la primera
// que sí había tenido éxito). Con esto, las llamadas concurrentes
// comparten la misma promesa en vez de duplicar la petición.
let pendingTokenRequest: Promise<string> | null = null;

function base64UrlEncode(bytes: Uint8Array): string {
  let binary = '';
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

function pemToDer(pem: string): Uint8Array {
  const base64 = pem
    .replace(/-----BEGIN PRIVATE KEY-----/, '')
    .replace(/-----END PRIVATE KEY-----/, '')
    .replace(/\s+/g, '');
  const binary = atob(base64);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
  return bytes;
}

async function signServiceAccountJwt(env: Env): Promise<string> {
  if (!env.FIREBASE_CLIENT_EMAIL || !env.FIREBASE_PRIVATE_KEY) {
    throw new Error('Faltan FIREBASE_CLIENT_EMAIL / FIREBASE_PRIVATE_KEY en las variables de entorno.');
  }

  const now = Math.floor(Date.now() / 1000);
  const header = {alg: 'RS256', typ: 'JWT'};
  const claims = {
    iss: env.FIREBASE_CLIENT_EMAIL,
    scope: FIRESTORE_SCOPE,
    aud: TOKEN_URL,
    iat: now,
    exp: now + 3600,
  };

  const encoder = new TextEncoder();
  const headerB64 = base64UrlEncode(encoder.encode(JSON.stringify(header)));
  const claimsB64 = base64UrlEncode(encoder.encode(JSON.stringify(claims)));
  const signingInput = `${headerB64}.${claimsB64}`;

  // El .env guarda la private key con los saltos de línea escapados
  // (\n literal) porque no puede contener saltos de línea reales.
  const pem = env.FIREBASE_PRIVATE_KEY.replace(/\\n/g, '\n');
  const key = await crypto.subtle.importKey(
    'pkcs8',
    pemToDer(pem).buffer as ArrayBuffer,
    {name: 'RSASSA-PKCS1-v1_5', hash: 'SHA-256'},
    false,
    ['sign'],
  );

  const signature = await crypto.subtle.sign(
    'RSASSA-PKCS1-v1_5',
    key,
    encoder.encode(signingInput),
  );

  return `${signingInput}.${base64UrlEncode(new Uint8Array(signature))}`;
}

/** Access token para llamar a la Firestore REST API como la cuenta de
 * servicio. Se cachea en memoria del proceso hasta ~5 min antes de caducar. */
export async function getGoogleAccessToken(env: Env): Promise<string> {
  if (cachedToken && cachedToken.expiresAt > Date.now()) {
    return cachedToken.accessToken;
  }

  if (pendingTokenRequest) {
    return pendingTokenRequest;
  }

  pendingTokenRequest = (async () => {
    const assertion = await signServiceAccountJwt(env);
    const response = await fetch(TOKEN_URL, {
      method: 'POST',
      headers: {'Content-Type': 'application/x-www-form-urlencoded'},
      body: new URLSearchParams({
        grant_type: 'urn:ietf:params:oauth:grant-type:jwt-bearer',
        assertion,
      }),
    });

    const data = (await response.json()) as {
      access_token?: string;
      expires_in?: number;
      error?: string;
      error_description?: string;
    };

    if (!response.ok || !data.access_token) {
      throw new Error(
        `No se pudo autenticar con la cuenta de servicio de Google: ${data.error_description || data.error || response.status}`,
      );
    }

    cachedToken = {
      accessToken: data.access_token,
      expiresAt: Date.now() + (data.expires_in ?? 3600) * 1000 - 5 * 60 * 1000,
    };

    return cachedToken.accessToken;
  })();

  try {
    return await pendingTokenRequest;
  } finally {
    // Se limpia tanto si ha ido bien (ya está cachedToken, no hace falta
    // seguir compartiendo esta promesa) como si ha fallado (para que la
    // siguiente llamada lo intente de nuevo en vez de quedarse pegada a
    // una promesa ya rechazada para siempre).
    pendingTokenRequest = null;
  }
}
