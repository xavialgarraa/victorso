import {addDoc} from '~/lib/firestore.server';

/** Escapa texto que viene de un formulario público (nombre, mensaje,
 * comentario...) antes de meterlo en el HTML del email — sin esto, alguien
 * podría meter `<a>`/`<img>` en un campo de texto y que el cliente de
 * correo del admin lo renderice como HTML real (phishing, enlaces falsos). */
function escapeHtml(text: string): string {
  return text
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

const EMAIL_QUEUE_COLLECTION = 'pending_emails';
// Avisos al equipo comercial (precios pendientes, reseñas por moderar,
// solicitudes de presupuesto).
const ADMIN_ALERT_TO = 'info@victorso.com';
// Avisos de infraestructura / errores de la web a corregir (fallos de
// sincronización, resúmenes técnicos) — van al programador, no al comercial.
const DEV_ALERT_TO = 'xavieralgarraperez@gmail.com';
const CONSTRUCTION_PREFIX = '';

/** Deja un correo listo en Firestore para que lo mande de verdad el runner
 * de GitHub Actions (scripts/send-emails/, cada pocos minutos, remitente
 * victorsodev@gmail.com — ver GMAIL_USER en send-emails.yml) — Oxygen no
 * puede abrir una conexión SMTP cruda (mismo motivo por el que el FTP de
 * distribuidores se sacó a scripts/supplier-feeds/), así que aquí solo se
 * encola. No es instantáneo: puede tardar hasta ~10 minutos en salir. */
async function queueEmail(env: Env, {to, subject, html}: {to: string; subject: string; html: string}): Promise<void> {
  await addDoc(env, EMAIL_QUEUE_COLLECTION, {to, subject, html, createdAt: new Date().toISOString()});
}

/** Igual que queueEmail, pero para avisos al propio admin (no al cliente)
 * — ver ADMIN_ALERT_TO/CONSTRUCTION_PREFIX arriba. */
async function queueAdminAlert(env: Env, {subject, html}: {subject: string; html: string}): Promise<void> {
  await queueEmail(env, {to: ADMIN_ALERT_TO, subject: `${CONSTRUCTION_PREFIX}${subject}`, html});
}

/** Igual que queueAdminAlert, pero para avisos de infraestructura / errores
 * de la web a corregir — van al programador (DEV_ALERT_TO), no al comercial. */
async function queueDevAlert(env: Env, {subject, html}: {subject: string; html: string}): Promise<void> {
  await queueEmail(env, {to: DEV_ALERT_TO, subject: `${CONSTRUCTION_PREFIX}${subject}`, html});
}

/** Para avisos sueltos que no encajan en ninguna de las funciones de abajo
 * (resúmenes, errores de infraestructura puntuales...) — mismo mecanismo,
 * sin tener que añadir una función nueva cada vez. */
export async function sendAdminAlertEmail(env: Env, {subject, html}: {subject: string; html: string}): Promise<void> {
  await queueDevAlert(env, {subject, html});
}

/** Envía el aviso de restock via Resend. Si RESEND_API_KEY no está
 * configurado todavía, se omite el envío real (queda registrado en
 * consola) sin romper el resto del flujo. */
export async function sendRestockEmail(
  env: Env,
  {to, productTitle, productUrl}: {to: string; productTitle: string; productUrl: string},
): Promise<void> {
  if (!env.RESEND_API_KEY) {
    console.warn(
      `[restock] RESEND_API_KEY no configurado: se omite el email a ${to} para "${productTitle}".`,
    );
    return;
  }

  const from = env.RESEND_FROM_EMAIL || 'Victor So Professional <info@victorso.com>';

  const response = await fetch('https://api.resend.com/emails', {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${env.RESEND_API_KEY}`,
    },
    body: JSON.stringify({
      from,
      to,
      subject: `Ya está disponible: ${productTitle}`,
      html: `
        <p>¡Buenas noticias!</p>
        <p><strong>${productTitle}</strong> ya está disponible de nuevo.</p>
        <p><a href="${productUrl}">Ver el producto</a></p>
        <p>— Victor So Professional</p>
      `,
    }),
  });

  if (!response.ok) {
    console.error(`[restock] Error enviando email a ${to}:`, await response.text());
  }
}

const REQUEST_TYPE_LABEL: Record<string, string> = {
  reparacion: 'Reparación',
  instalacion: 'Instalación',
  otro: 'Otro',
};

/** Avisa por email de una solicitud de presupuesto (servicio técnico /
 * instalaciones) nueva. Igual que sendRestockEmail: si RESEND_API_KEY no
 * está configurado, no rompe nada — la solicitud ya ha quedado guardada
 * en Firestore de todas formas. */
export async function sendServiceRequestEmail(
  env: Env,
  {name, contact, type, message}: {name: string; contact: string; type: string; message: string},
): Promise<void> {
  await queueAdminAlert(env, {
    subject: `Nueva solicitud de presupuesto (${REQUEST_TYPE_LABEL[type] || type}) — ${escapeHtml(name)}`,
    html: `
      <p>Nueva solicitud desde la web:</p>
      <p><strong>Nombre:</strong> ${escapeHtml(name)}</p>
      <p><strong>Contacto:</strong> ${escapeHtml(contact)}</p>
      <p><strong>Tipo:</strong> ${REQUEST_TYPE_LABEL[type] || type}</p>
      <p><strong>Mensaje:</strong><br>${escapeHtml(message).replace(/\n/g, '<br>')}</p>
    `,
  });
}

/** Confirmación al propio cliente de que su solicitud se ha recibido
 * (solo si el contacto que dejó es un email). Mejor esfuerzo, como el resto. */
export async function sendServiceRequestConfirmationEmail(
  env: Env,
  {to, name, type}: {to: string; name: string; type: string},
): Promise<void> {
  if (!env.RESEND_API_KEY) {
    console.warn(`[solicitud] RESEND_API_KEY no configurado: se omite la confirmación a ${to}.`);
    return;
  }

  const from = env.RESEND_FROM_EMAIL || 'Victor So Professional <info@victorso.com>';

  const response = await fetch('https://api.resend.com/emails', {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${env.RESEND_API_KEY}`,
    },
    body: JSON.stringify({
      from,
      to,
      subject: 'Hemos recibido tu solicitud — Victor So Professional',
      html: `
        <p>Hola ${escapeHtml(name)},</p>
        <p>Hemos recibido tu solicitud de ${REQUEST_TYPE_LABEL[type] || type.toLowerCase()} y nos pondremos en contacto contigo en breve.</p>
        <p>Si lo necesitas antes, puedes escribirnos por WhatsApp al <a href="https://wa.me/34619406443">619 406 443</a> o llamar al 972 364 114.</p>
        <p>— Victor So Professional</p>
      `,
    }),
  });

  if (!response.ok) {
    console.error(`[solicitud] Error enviando confirmación a ${to}:`, await response.text());
  }
}

/** Avisa al admin de que hay una reseña nueva esperando moderación. */
export async function sendNewReviewPendingEmail(
  env: Env,
  {productTitle, name, rating, comment, adminUrl}: {
    productTitle: string;
    name: string;
    rating: number;
    comment: string;
    adminUrl: string;
  },
): Promise<void> {
  await queueAdminAlert(env, {
    subject: `Nueva reseña pendiente de moderación — ${productTitle}`,
    html: `
      <p>Nueva reseña en <strong>${escapeHtml(productTitle)}</strong>:</p>
      <p><strong>${escapeHtml(name)}</strong> — ${'★'.repeat(rating)}${'☆'.repeat(5 - rating)}</p>
      <p>${escapeHtml(comment).replace(/\n/g, '<br>')}</p>
      <p><a href="${adminUrl}">Moderar reseñas</a></p>
    `,
  });
}

/** Avisa al cliente que su reseña ya está publicada (solo si dejó email). */
export async function sendReviewApprovedEmail(
  env: Env,
  {to, name, productTitle, productUrl}: {to: string; name: string; productTitle: string; productUrl: string},
): Promise<void> {
  if (!env.RESEND_API_KEY) {
    console.warn(`[reseñas] RESEND_API_KEY no configurado: se omite el aviso de reseña aprobada a ${to}.`);
    return;
  }

  const from = env.RESEND_FROM_EMAIL || 'Victor So Professional <info@victorso.com>';

  const response = await fetch('https://api.resend.com/emails', {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${env.RESEND_API_KEY}`,
    },
    body: JSON.stringify({
      from,
      to,
      subject: '¡Tu reseña ya está publicada!',
      html: `
        <p>Hola ${escapeHtml(name)},</p>
        <p>Gracias por tu opinión sobre <strong>${escapeHtml(productTitle)}</strong> — ya está publicada en la ficha del producto.</p>
        <p><a href="${productUrl}">Ver la reseña</a></p>
        <p>— Victor So Professional</p>
      `,
    }),
  });

  if (!response.ok) {
    console.error(`[reseñas] Error enviando aviso de reseña aprobada a ${to}:`, await response.text());
  }
}

/** Avisa al admin de que una sincronización automática (cron) ha fallado. */
export async function sendSyncFailureEmail(
  env: Env,
  {supplierName, error}: {supplierName: string; error: string},
): Promise<void> {
  await queueDevAlert(env, {
    subject: `⚠️ Fallo en la sincronización automática — ${supplierName}`,
    html: `
      <p>La sincronización automática de <strong>${supplierName}</strong> ha fallado:</p>
      <p style="font-family: monospace; background: #f4f4f4; padding: 8px 12px; border-radius: 6px;">${error}</p>
      <p>Revisa el panel de sincronización para más detalle.</p>
    `,
  });
}

/** Avisa al admin de que una sincronización automática ha encontrado
 * cambios de precio pendientes de confirmar a mano (nunca se aplican solos)
 * — StelOrder, StelOrder por SKU y Walkasse. Mismo diseño que el de la
 * vigilancia de precio de distribuidores (sendDistributorPriceWatchEmail):
 * asunto profesional sin emojis, tabla con enlace directo a la ficha del
 * producto en Shopify Admin. A diferencia de ese otro correo, aquí no hay
 * seguimiento día a día — es simplemente el diff de hoy contra Shopify. */
type PriceChangeRow = {title: string; productId: string; priceFrom: number; priceTo: number};

export async function sendPriceChangesPendingEmail(
  env: Env,
  {
    supplierName,
    storeHandle,
    rows,
    adminUrl,
  }: {supplierName: string; storeHandle: string; rows: PriceChangeRow[]; adminUrl: string},
): Promise<void> {
  const count = rows.length;
  const today = new Date().toLocaleDateString('es-ES', {day: '2-digit', month: '2-digit', year: 'numeric'});

  const rowsHtml = rows
    .slice(0, 60)
    .map((r) => {
      const up = r.priceTo > r.priceFrom;
      const arrow = up ? '&#9650;' : '&#9660;';
      const color = up ? '#b05a00' : '#1f7a3d';
      return `
        <tr>
          <td style="padding:6px 10px;border-bottom:1px solid #e4e4e8;">
            <a href="${adminProductHref(storeHandle, r.productId)}" style="color:#1a1a1a;text-decoration:underline;">${escapeHtml(r.title)}</a>
          </td>
          <td style="padding:6px 10px;border-bottom:1px solid #e4e4e8;white-space:nowrap;">${r.priceFrom.toFixed(2)}€</td>
          <td style="padding:6px 10px;border-bottom:1px solid #e4e4e8;white-space:nowrap;color:${color};font-weight:600;">${arrow} ${r.priceTo.toFixed(2)}€</td>
        </tr>`;
    })
    .join('');

  await queueAdminAlert(env, {
    subject: `[${today}] Actualización de ${count} precio${count === 1 ? '' : 's'} — ${supplierName}`,
    html: `
      <p>La sincronización de <strong>${escapeHtml(supplierName)}</strong> ha detectado ${count}
      cambio${count === 1 ? '' : 's'} de precio frente al actual en Shopify. <strong>No se ha aplicado
      ningún cambio</strong> — hace falta confirmarlo a mano.</p>
      <table cellpadding="0" cellspacing="0" style="width:100%;border-collapse:collapse;margin:8px 0 20px;font-size:14px;">
        <thead>
          <tr style="text-align:left;background:#f7f6f3;">
            <th style="padding:6px 10px;border-bottom:2px solid #ccc;">Producto</th>
            <th style="padding:6px 10px;border-bottom:2px solid #ccc;">Shopify</th>
            <th style="padding:6px 10px;border-bottom:2px solid #ccc;">${escapeHtml(supplierName)}</th>
          </tr>
        </thead>
        <tbody>${rowsHtml}</tbody>
      </table>
      <p>Pincha en el nombre de un producto para abrirlo directamente en Shopify Admin, o revisa todo junto en el panel:</p>
      <p><a href="${adminUrl}">Ir al panel de sincronización</a></p>
    `,
  });
}

/** Resumen diario (9am) de salud de todas las sincronizaciones nocturnas:
 * StelOrder, StelOrder por SKU, Walkasse (vía /api/sync-trigger, cron de
 * Cloudflare), y Zentralmedia/Midwich tanto la descarga FTP real (corre en
 * el runner self-hosted de Oracle, GitHub Actions) como la vigilancia de
 * precio posterior. Un único correo con el estado de todo, para no tener
 * que entrar a comprobarlo cada mañana. */
export type DailyHealthItem = {
  label: string;
  ok: boolean;
  /** false si no hay ninguna ejecución reciente (no se ha ejecutado esta
   * noche) — se distingue de un fallo real porque el aviso es distinto. */
  ranRecently: boolean;
  /** Texto corto con las cifras relevantes (aplicado, pendiente, etc.), o
   * el mensaje de error si ok es false. */
  detail: string;
  at?: string;
};

export async function sendDailyHealthReportEmail(
  env: Env,
  {items, adminUrl}: {items: DailyHealthItem[]; adminUrl: string},
): Promise<void> {
  const allOk = items.every((i) => i.ok && i.ranRecently);
  const rows = items
    .map((i) => {
      const status = !i.ranRecently ? '⚪ No ejecutado' : i.ok ? '✅ OK' : '❌ Fallo';
      const when = i.at ? new Date(i.at).toLocaleString('es-ES', {timeZone: 'Europe/Madrid'}) : '—';
      return `
        <tr>
          <td style="padding:6px 12px;border-bottom:1px solid #eee;"><strong>${escapeHtml(i.label)}</strong></td>
          <td style="padding:6px 12px;border-bottom:1px solid #eee;">${status}</td>
          <td style="padding:6px 12px;border-bottom:1px solid #eee;">${escapeHtml(i.detail)}</td>
          <td style="padding:6px 12px;border-bottom:1px solid #eee;color:#888;font-size:12px;">${when}</td>
        </tr>`;
    })
    .join('');

  await queueDevAlert(env, {
    subject: allOk
      ? '✅ Resumen diario — todo OK (sincronización nocturna + Oracle)'
      : '⚠️ Resumen diario — hay algo que revisar (sincronización nocturna + Oracle)',
    html: `
      <p>${allOk ? 'Todo ha ido bien esta noche:' : 'Esto es lo que ha pasado esta noche — revisa lo marcado en rojo o en blanco:'}</p>
      <table style="border-collapse:collapse;width:100%;max-width:640px;font-family:sans-serif;font-size:14px;">
        <thead>
          <tr style="text-align:left;">
            <th style="padding:6px 12px;border-bottom:2px solid #ccc;">Sistema</th>
            <th style="padding:6px 12px;border-bottom:2px solid #ccc;">Estado</th>
            <th style="padding:6px 12px;border-bottom:2px solid #ccc;">Valor</th>
            <th style="padding:6px 12px;border-bottom:2px solid #ccc;">Última ejecución</th>
          </tr>
        </thead>
        <tbody>${rows}</tbody>
      </table>
      <p style="margin-top:16px;"><a href="${adminUrl}">Ver detalle en el panel</a></p>
    `,
  });
}

/** Aviso de la "vigilancia de precio" automática de los distribuidores
 * conectados por FTP (Zentralmedia, Midwich) — nunca aplica nada, solo
 * avisa de que el precio del distribuidor y el de Shopify ya no
 * coinciden, tanto si ha subido como si ha bajado, para que se revise y
 * se aplique a mano desde /admin-interno/distribuidores si corresponde.
 *
 * Cada fila compara SIEMPRE tres precios, no dos: el de Shopify ahora
 * mismo, el del distribuidor hoy, y el que tenía el distribuidor la
 * última vez que se avisó de este mismo hueco (priceYesterday — null si
 * es la primera vez que se detecta). Así se distingue un cambio nuevo de
 * verdad de un recordatorio de algo que ya se vio y no se ha decidido
 * todavía (ver priceWatchState.server.ts para el silencio a los
 * PRICE_WATCH_GRACE_DAYS días). */
type PriceWatchRow = {
  title: string;
  productId: string;
  priceFrom: number;
  priceTo: number;
  priceYesterday: number | null;
  isNew: boolean;
};

function adminProductHref(storeHandle: string, productId: string): string {
  return `https://admin.shopify.com/store/${storeHandle}/products/${productId.split('/').pop()}`;
}

export async function sendDistributorPriceWatchEmail(
  env: Env,
  {
    supplierName,
    storeHandle,
    increases,
    decreases,
    adminUrl,
  }: {
    supplierName: string;
    storeHandle: string;
    increases: PriceWatchRow[];
    decreases: PriceWatchRow[];
    adminUrl: string;
  },
): Promise<void> {
  const total = increases.length + decreases.length;
  const newCount = [...increases, ...decreases].filter((r) => r.isNew).length;
  const reminderCount = total - newCount;
  const today = new Date().toLocaleDateString('es-ES', {day: '2-digit', month: '2-digit', year: 'numeric'});

  function rowsHtml(rows: PriceWatchRow[], direction: 'up' | 'down'): string {
    const arrow = direction === 'up' ? '&#9650;' : '&#9660;';
    const arrowColor = direction === 'up' ? '#b05a00' : '#1f7a3d';
    return rows
      .slice(0, 60)
      .map((r) => {
        const tag = r.isNew
          ? '<span style="color:#b05a00;font-weight:600;">Nuevo</span>'
          : '<span style="color:#6b6b73;">Recordatorio</span>';
        return `
          <tr>
            <td style="padding:6px 10px;border-bottom:1px solid #e4e4e8;">
              <a href="${adminProductHref(storeHandle, r.productId)}" style="color:#1a1a1a;text-decoration:underline;">${escapeHtml(r.title)}</a>
            </td>
            <td style="padding:6px 10px;border-bottom:1px solid #e4e4e8;white-space:nowrap;">${r.priceFrom.toFixed(2)}€</td>
            <td style="padding:6px 10px;border-bottom:1px solid #e4e4e8;white-space:nowrap;color:${arrowColor};font-weight:600;">${arrow} ${r.priceTo.toFixed(2)}€</td>
            <td style="padding:6px 10px;border-bottom:1px solid #e4e4e8;white-space:nowrap;">${r.priceYesterday !== null ? `${r.priceYesterday.toFixed(2)}€` : '—'}</td>
            <td style="padding:6px 10px;border-bottom:1px solid #e4e4e8;white-space:nowrap;">${tag}</td>
          </tr>`;
      })
      .join('');
  }

  function tableHtml(rows: PriceWatchRow[], direction: 'up' | 'down'): string {
    if (rows.length === 0) return '';
    return `
      <table cellpadding="0" cellspacing="0" style="width:100%;border-collapse:collapse;margin:8px 0 20px;font-size:14px;">
        <thead>
          <tr style="text-align:left;background:#f7f6f3;">
            <th style="padding:6px 10px;border-bottom:2px solid #ccc;">Producto</th>
            <th style="padding:6px 10px;border-bottom:2px solid #ccc;">Shopify</th>
            <th style="padding:6px 10px;border-bottom:2px solid #ccc;">${escapeHtml(supplierName)} hoy</th>
            <th style="padding:6px 10px;border-bottom:2px solid #ccc;">${escapeHtml(supplierName)} ayer</th>
            <th style="padding:6px 10px;border-bottom:2px solid #ccc;">Estado</th>
          </tr>
        </thead>
        <tbody>${rowsHtml(rows, direction)}</tbody>
      </table>`;
  }

  await queueAdminAlert(env, {
    subject: `[${today}] Actualización de ${total} precio${total === 1 ? '' : 's'} — ${supplierName}`,
    html: `
      <p>La vigilancia automática de precios de <strong>${escapeHtml(supplierName)}</strong> compara, para cada
      producto, el precio actual en Shopify con el precio de hoy del distribuidor y con el que tenía el
      distribuidor la última vez que se avisó de este mismo hueco. <strong>No se ha aplicado ningún cambio</strong>
      — es solo un aviso para revisar y decidir a mano.</p>
      <p>${newCount} cambio${newCount === 1 ? '' : 's'} nuevo${newCount === 1 ? '' : 's'}
      ${reminderCount > 0 ? `y ${reminderCount} recordatorio${reminderCount === 1 ? '' : 's'} de un cambio ya avisado antes que sigue sin reflejarse en Shopify` : ''}.
      Un recordatorio deja de avisar solo pasados unos días sin que se decida nada, asumiendo que se ha dejado así a propósito.</p>
      ${increases.length > 0 ? `<p><strong>${increases.length} subida${increases.length === 1 ? '' : 's'} de precio del distribuidor:</strong></p>${tableHtml(increases, 'up')}` : ''}
      ${decreases.length > 0 ? `<p><strong>${decreases.length} bajada${decreases.length === 1 ? '' : 's'} de precio del distribuidor:</strong></p>${tableHtml(decreases, 'down')}` : ''}
      <p>Pincha en el nombre de un producto para abrirlo directamente en Shopify Admin, o revisa todo junto en el panel:</p>
      <p><a href="${adminUrl}">Ir a Distribuidores</a></p>
    `,
  });
}
