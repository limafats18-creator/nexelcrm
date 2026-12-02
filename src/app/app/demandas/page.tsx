import type { Metadata } from 'next';
import { requireInternal } from '@/lib/auth/session';
import { listDemands, listClients, listWorkflowStages } from '@/lib/db/demands';
import { PageHeader } from '@/components/layout/shell';
import { EmptyState } from '@/components/layout/empty-state';
import { Card, CardBody } from '@/components/ui/card';
import { Badge } from '@/components/ui/badge';
import { formatDate } from '@/lib/format';

export const metadata: Metadata = { title: 'Demandas' };

const PRIORITY_TONE = {
  urgent: 'danger',
  high: 'warning',
  normal: 'neutral',
  low: 'neutral',
} as const;

export default async function DemandsPage() {
  await requireInternal('/app/demandas');

  const [demands, stages, clients] = await Promise.all([
    listDemands({ limit: 100 }),
    listWorkflowStages(),
    listClients(),
  ]);

  const clientName = new Map(clients.map((c) => [c.id, c.name as string]));
  const stageName = new Map(stages.map((s) => [s.id, s.name as string]));

  return (
    <>
      <PageHeader
        title="Demandas"
        description="Todas as demandas que a sua conta pode ver, conforme as políticas de acesso do banco."
      />

      <Card>
        <CardBody>
          {demands.length === 0 ? (
            <EmptyState
              title="Nenhuma demanda visível"
              description="Não existe demanda no seu escopo de acesso. Editores veem apenas as demandas atribuídas a si; clientes veem as do próprio espaço."
            />
          ) : (
            <div className="overflow-x-auto">
              <table className="w-full border-collapse text-[13px]">
                <thead>
                  <tr className="border-b border-border text-left text-[11px] uppercase tracking-[0.08em] text-text-subtle">
                    <th className="py-2 pr-4 font-medium">Código</th>
                    <th className="py-2 pr-4 font-medium">Título</th>
                    <th className="py-2 pr-4 font-medium">Cliente</th>
                    <th className="py-2 pr-4 font-medium">Etapa</th>
                    <th className="py-2 pr-4 font-medium">Prioridade</th>
                    <th className="py-2 font-medium">Prazo</th>
                  </tr>
                </thead>
                <tbody>
                  {demands.map((demand) => {
                    const stage = stageName.get(demand.stage_id);
                    const client = clientName.get(demand.client_id);
                    const overdue =
                      demand.due_date !== null &&
                      demand.due_date < new Date().toISOString().slice(0, 10);
                    return (
                      <tr key={demand.id} className="border-b border-border/60 last:border-0">
                        <td className="tabular py-2.5 pr-4 font-mono text-[12px] text-text-subtle">
                          {demand.code}
                        </td>
                        <td className="max-w-[320px] py-2.5 pr-4">
                          <span className="block truncate-1 text-text">{demand.title}</span>
                        </td>
                        <td className="py-2.5 pr-4 text-text-muted">
                          {client ?? '—'}
                        </td>
                        <td className="py-2.5 pr-4 text-text-muted">{stage ?? '—'}</td>
                        <td className="py-2.5 pr-4">
                          <Badge
                            tone={PRIORITY_TONE[demand.priority as keyof typeof PRIORITY_TONE] ?? 'neutral'}
                          >
                            {demand.priority}
                          </Badge>
                        </td>
                        <td className="py-2.5">
                          <span
                            className={`tabular ${overdue ? 'text-danger' : 'text-text-muted'}`}
                          >
                            {formatDate(demand.due_date)}
                          </span>
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          )}
        </CardBody>
      </Card>
    </>
  );
}
