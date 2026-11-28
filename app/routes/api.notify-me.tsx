import type {Route} from './+types/api.notify-me';
import {addRestockSubscriber} from '~/lib/restockSubscribers.server';
import {checkRateLimit} from '~/lib/rateLimit.server';

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

export async function action({request, context}: Route.ActionArgs) {
  if (!checkRateLimit('notify-me', request, {limit: 10, windowMs: 60 * 60_000})) {
    return {ok: false, error: 'Demasiados intentos seguidos. Prueba de nuevo en un rato.'};
  }

  const formData = await request.formData();
  const email = String(formData.get('email') || '').trim();
  const productId = String(formData.get('productId') || '');

  if (!productId) {
    return {ok: false, error: 'Falta el producto.'};
  }
  if (!EMAIL_RE.test(email)) {
    return {ok: false, error: 'Introduce un email válido.'};
  }

  try {
    await addRestockSubscriber(context.env, productId, email);
    return {ok: true};
  } catch (error) {
    console.error('[notify-me]', error);
    return {
      ok: false,
      error: 'No se pudo guardar tu email ahora mismo. Inténtalo de nuevo en un momento.',
    };
  }
}
