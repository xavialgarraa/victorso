import {data, useLoaderData} from 'react-router';
import type {Route} from './+types/admin-interno.historial';
import {requireAdminUser} from '~/lib/adminSession.server';
import {AdminShell} from '~/components/admin/AdminShell';
import {listRecentSyncRuns} from '~/lib/connectors/suppliers.server';
import {SyncRunHistoryTable} from '~/components/admin/SyncRunHistoryTable';

export const meta: Route.MetaFunction = () => {
  return [{title: 'Historial — Panel interno'}];
};

export async function loader({request, context}: Route.LoaderArgs) {
  const {user, headers} = await requireAdminUser(request, context.env);
  const runs = await listRecentSyncRuns(context.env, 200);
  return data({user, runs}, {headers});
}

export default function AdminHistorial() {
  const {user, runs} = useLoaderData<typeof loader>();

  return (
    <AdminShell user={user} wide>
      <h1>Historial</h1>
      <p style={{color: '#6b6b73', fontSize: '.9rem'}}>
        Todas las sincronizaciones lanzadas (comparar y aplicar), más recientes primero. Pulsa una fila para
        ver el desglose completo, igual que se ve antes de confirmar.
      </p>

      <div className="admin-card" style={{marginTop: 20}}>
        <SyncRunHistoryTable runs={runs} tall />
      </div>
    </AdminShell>
  );
}
