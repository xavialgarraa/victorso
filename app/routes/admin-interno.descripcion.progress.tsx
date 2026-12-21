import type {Route} from './+types/admin-interno.descripcion.progress';
import {requireAdminUser} from '~/lib/adminSession.server';
import {getDoc} from '~/lib/firestore.server';

const COLLECTION = 'description_ai_batch_progress';

// Ruta auxiliar: el panel de descripciones hace polling aquí mientras un
// lote de IA está en marcha, para mostrar un porcentaje en vez de dejar el
// botón en "Completando…" sin más info (ver admin-interno.descripcion.tsx).
export async function loader({request, context}: Route.LoaderArgs) {
  await requireAdminUser(request, context.env);
  const id = new URL(request.url).searchParams.get('id');
  if (!id) return Response.json({total: 0, done: 0});

  const doc = await getDoc<{total: number; done: number}>(context.env, COLLECTION, id).catch(() => null);
  return Response.json(doc ?? {total: 0, done: 0});
}
