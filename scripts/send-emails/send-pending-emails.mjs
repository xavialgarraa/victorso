#!/usr/bin/env node
/**
 * Manda de verdad los avisos al admin que Oxygen deja en cola en Firestore
 * (colección "pending_emails", ver app/lib/email.server.ts) — Oxygen no
 * puede abrir una conexión SMTP cruda (el mismo motivo por el que el FTP de
 * distribuidores se sacó a scripts/supplier-feeds/, solo que allí es FTP y
 * aquí es SMTP), así que esto corre aparte en GitHub Actions, con Node
 * normal, usando una contraseña de aplicación de Gmail para
 * info@victorso.com.
 *
 * Variables de entorno esperadas (ver .github/workflows/send-emails.yml):
 *   FIREBASE_PROJECT_ID, FIREBASE_CLIENT_EMAIL, FIREBASE_PRIVATE_KEY
 *   GMAIL_USER, GMAIL_APP_PASSWORD
 */
import nodemailer from 'nodemailer';
import {webcrypto} from 'crypto';

// --- Firestore REST, igual que scripts/supplier-feeds/sync-ftp-feeds.mjs
// (reescrito en JS plano porque esto corre en Node normal, no en Oxygen). ---

function pemToDer(pem) {
  const base64 = pem
    .replace(/-----BEGIN PRIVATE KEY-----/, '')
    .replace(/-----END PRIVATE KEY-----/, '')
    .replace(/\s+/g, '');
  return Buffer.from(base64, 'base64');
}

async function getGoogleAccessToken() {
  const clientEmail = (process.env.FIREBASE_CLIENT_EMAIL || '').trim().replace(/^"|"$/g, '');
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

/** Trae todos los documentos de una colección con sus campos completos,
 * paginando de verdad (igual que listDocs en app/lib/firestore.server.ts). */
async function firestoreListDocs(token, projectId, collection) {
  const all = [];
  let pageToken;
  do {
    const query = pageToken ? `?pageSize=300&pageToken=${encodeURIComponent(pageToken)}` : '?pageSize=300';
    const url = `https://firestore.googleapis.com/v1/projects/${projectId}/databases/(default)/documents/${collection}${query}`;
    const response = await fetch(url, {headers: {Authorization: `Bearer ${token}`}});
    if (response.status === 404) return all;
    if (!response.ok) throw new Error(`Firestore GET ${collection} -> ${response.status}: ${await response.text()}`);
    const data = await response.json();
    for (const doc of data.documents ?? []) {
      all.push({id: doc.name.split('/').pop(), data: fromFirestoreFields(doc.fields ?? {})});
    }
    pageToken = data.nextPageToken;
  } while (pageToken);
  return all;
}

async function firestoreDeleteDoc(token, projectId, collection, id) {
  const url = `https://firestore.googleapis.com/v1/projects/${projectId}/databases/(default)/documents/${collection}/${encodeURIComponent(id)}`;
  const response = await fetch(url, {method: 'DELETE', headers: {Authorization: `Bearer ${token}`}});
  if (!response.ok && response.status !== 404) {
    throw new Error(`Firestore DELETE ${collection}/${id} -> ${response.status}`);
  }
}

const QUEUE_COLLECTION = 'pending_emails';

async function main() {
  const projectId = process.env.FIREBASE_PROJECT_ID;
  if (!projectId) throw new Error('Falta FIREBASE_PROJECT_ID.');
  const gmailUser = process.env.GMAIL_USER;
  const gmailPassword = process.env.GMAIL_APP_PASSWORD;
  if (!gmailUser || !gmailPassword) throw new Error('Falta GMAIL_USER / GMAIL_APP_PASSWORD.');

  const token = await getGoogleAccessToken();
  const pending = await firestoreListDocs(token, projectId, QUEUE_COLLECTION);

  if (pending.length === 0) {
    console.log('Nada pendiente de enviar.');
    return;
  }

  const transporter = nodemailer.createTransport({
    service: 'gmail',
    auth: {user: gmailUser, pass: gmailPassword},
  });

  let sent = 0;
  let failed = 0;
  for (const {id, data} of pending) {
    try {
      await transporter.sendMail({
        from: `Victor So Professional <${gmailUser}>`,
        to: data.to,
        subject: data.subject,
        html: data.html,
      });
      await firestoreDeleteDoc(token, projectId, QUEUE_COLLECTION, id);
      sent++;
      console.log(`[ok] ${id} -> ${data.to}: ${data.subject}`);
    } catch (error) {
      failed++;
      // No se borra: se reintenta en la próxima pasada (cada pocos
      // minutos, ver .github/workflows/send-emails.yml).
      console.error(`[error] ${id} -> ${data.to}:`, error instanceof Error ? error.message : error);
    }
  }

  console.log(`Enviados ${sent}, fallados ${failed} (de ${pending.length}).`);
  if (failed > 0) process.exit(1);
}

main();
