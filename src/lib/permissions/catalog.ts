/**
 * Catálogo canônico de permissões — FONTE DA VERDADE.
 *
 * Este arquivo é a única definição de permissão do sistema. Duas consumidores:
 *  1. A aplicação TypeScript (`can()`), que decide o que renderizar e o que
 *     uma Server Action permite.
 *  2. O banco (tabelas `permissions` / `role_permissions`), populados a partir
 *     deste catálogo por `scripts/db-seed.ts`.
 *
 * O script `scripts/check-permission-parity.ts` falha o CI se houver divergência
 * entre este arquivo e o banco. Ver docs/02-permissoes.md.
 */

export const ACTIONS = [
  'read',
  'create',
  'update',
  'delete',
  'approve',
  'release',
  'assign',
  'manage',
  'export',
  'financial',
  'use',
] as const;

export type Action = (typeof ACTIONS)[number];

export const MODULES = [
  'crm',
  'client',
  'project',
  'demand',
  'workflow',
  'calendar',
  'production',
  'file',
  'team',
  'contract',
  'onboarding',
  'invoice',
  'payment',
  'expense',
  'kpi',
  'notification',
  'assistant',
  'settings',
  'audit',
] as const;

export type Module = (typeof MODULES)[number];

/** Recursos por módulo. O nome do recurso vira o segundo segmento da chave. */
const RESOURCES: Record<Module, readonly string[]> = {
  crm: ['lead', 'stage'],
  client: ['record', 'contact'],
  project: ['record', 'member'],
  demand: ['record', 'comment', 'mention', 'task', 'dependency', 'event'],
  workflow: ['stage', 'transition'],
  calendar: ['event'],
  production: ['piece', 'version', 'delivery', 'metric'],
  file: ['record', 'folder', 'link'],
  team: ['member', 'time'],
  contract: ['record', 'item', 'deliverable', 'event'],
  onboarding: ['template', 'response', 'reference'],
  invoice: ['record', 'item'],
  payment: ['record'],
  expense: ['record', 'category', 'budget'],
  kpi: ['record', 'financial'],
  notification: ['record', 'preference', 'template'],
  assistant: ['record'],
  settings: ['record', 'permissions', 'integration', 'retention'],
  audit: ['record'],
};

/**
 * Quais ações existem por recurso. Ações ausentes não existem — evita criar
 * permissões sem.lastro (ex.: não existe `invoice.approve`).
 */
const ACTIONS_BY_RESOURCE: Record<string, readonly Action[]> = {
  // CRM
  'crm.lead': ['read', 'create', 'update', 'delete', 'assign', 'export'],
  'crm.stage': ['manage'],
  // Clientes
  'client.record': ['read', 'create', 'update', 'delete', 'export', 'financial'],
  'client.contact': ['read', 'create', 'update', 'delete'],
  // Projetos
  'project.record': ['read', 'create', 'update', 'delete', 'assign', 'export'],
  'project.member': ['read', 'create', 'delete'],
  // Demandas
  'demand.record': [
    'read',
    'create',
    'update',
    'delete',
    'assign',
    'approve',
    'release',
    'export',
  ],
  'demand.comment': ['read', 'create', 'update', 'delete'],
  'demand.mention': ['read', 'create'],
  'demand.task': ['read', 'create', 'update', 'delete', 'assign'],
  'demand.dependency': ['read', 'create', 'delete'],
  'demand.event': ['read'],
  // Workflow
  'workflow.stage': ['read', 'manage'],
  'workflow.transition': ['manage'],
  // Calendário
  'calendar.event': ['read', 'create', 'update', 'delete'],
  // Produção
  'production.piece': ['read', 'create', 'update', 'delete', 'approve', 'release'],
  'production.version': ['read', 'create', 'update', 'approve'],
  'production.delivery': ['read', 'create', 'update', 'approve', 'release'],
  'production.metric': ['read', 'update'],
  // Arquivos
  'file.record': ['read', 'create', 'update', 'delete', 'release', 'export'],
  'file.folder': ['read', 'create', 'update', 'delete'],
  'file.link': ['read', 'create', 'delete'],
  // Equipe
  'team.member': ['read', 'create', 'update', 'delete', 'manage'],
  'team.time': ['read', 'create', 'update'],
  // Contratos
  'contract.record': ['read', 'create', 'update', 'delete', 'approve', 'export', 'financial'],
  'contract.item': ['read', 'create', 'update', 'delete'],
  'contract.deliverable': ['read', 'create', 'update', 'delete'],
  'contract.event': ['read', 'create'],
  // Onboarding
  'onboarding.template': ['manage'],
  'onboarding.response': ['read', 'create', 'update', 'approve'],
  'onboarding.reference': ['read', 'create', 'delete'],
  // Financeiro
  'invoice.record': ['read', 'create', 'update', 'delete', 'export', 'financial'],
  'invoice.item': ['read', 'create', 'update', 'delete'],
  'payment.record': ['read', 'create', 'update'],
  'expense.record': ['read', 'create', 'update', 'delete', 'export', 'financial'],
  'expense.category': ['read', 'create', 'update', 'delete', 'manage'],
  'expense.budget': ['read', 'create', 'update', 'delete'],
  // Indicadores
  'kpi.record': ['read', 'export'],
  'kpi.financial': ['read', 'export'],
  // Notificações
  'notification.record': ['read', 'create'],
  'notification.preference': ['read', 'create', 'update'],
  'notification.template': ['manage'],
  // IA
  'assistant.record': ['read', 'use'],

  // Configurações
  'settings.record': ['read', 'manage'],
  'settings.permissions': ['read', 'manage'],
  'settings.integration': ['read', 'manage'],
  'settings.retention': ['read', 'manage'],
  // Auditoria
  'audit.record': ['read'],
};

/** Rótulos em pt-BR para a tela de Configurações › Permissões. */
const RESOURCE_LABELS: Record<string, string> = {
  lead: 'Lead',
  stage: 'Etapa do funil',
  record: 'Registro',
  contact: 'Contato',
  comment: 'Comentário',
  mention: 'Menção',
  task: 'Tarefa',
  dependency: 'Dependência',
  event: 'Evento',
  member: 'Membro',
  version: 'Versão',
  delivery: 'Entrega',
  metric: 'Métrica',
  folder: 'Pasta',
  link: 'Vínculo',
  time: 'Apontamento de horas',
  item: 'Item',
  deliverable: 'Entregável',
  template: 'Template',
  response: 'Resposta',
  reference: 'Referência',
  category: 'Categoria',
  budget: 'Orçamento',
  preference: 'Preferência',
  transition: 'Transição',
  use: 'Uso',
  permissions: 'Papéis e permissões',
  integration: 'Integração',
  retention: 'Retenção',
};

export type PermissionKey = string;

export type PermissionDefinition = {
  key: PermissionKey;
  module: Module;
  resource: string;
  action: Action;
  label: string;
  description: string;
};

function buildCatalog(): PermissionDefinition[] {
  const out: PermissionDefinition[] = [];
  // `module` não pode ser nome de variável: o Next.js proíbe atribuir a
  // `module` (a regra `no-assign-module-variable` existe porque `module` é
  // o objeto CommonJS do escopo do módulo).
  for (const moduleKey of MODULES) {
    for (const resource of RESOURCES[moduleKey]) {
      const actions = ACTIONS_BY_RESOURCE[`${moduleKey}.${resource}`];
      if (!actions) continue;
      const resourceLabel = RESOURCE_LABELS[resource] ?? resource;
      const moduleLabel = MODULE_LABELS[moduleKey];
      for (const action of actions) {
        out.push({
          key: `${moduleKey}.${resource}.${action}`,
          module: moduleKey,
          resource,
          action,
          label: `${moduleLabel} › ${resourceLabel} › ${ACTION_LABELS[action]}`,
          description: `${ACTION_DESCRIPTIONS[action]} em ${moduleLabel}.${resource}`,
        });
      }
    }
  }
  return out;
}

const MODULE_LABELS: Record<Module, string> = {
  crm: 'CRM',
  client: 'Clientes',
  project: 'Projetos',
  demand: 'Demandas',
  workflow: 'Workflow',
  calendar: 'Calendário',
  production: 'Produção',
  file: 'Arquivos',
  team: 'Equipe',
  contract: 'Contratos',
  onboarding: 'Onboarding',
  invoice: 'Receitas',
  payment: 'Pagamentos',
  expense: 'Despesas',
  kpi: 'Indicadores',
  notification: 'Notificações',
  assistant: 'Assistente IA',
  settings: 'Configurações',
  audit: 'Auditoria',
};

const ACTION_LABELS: Record<Action, string> = {
  read: 'Visualizar',
  create: 'Criar',
  update: 'Editar',
  delete: 'Excluir',
  approve: 'Aprovar',
  release: 'Liberar',
  assign: 'Atribuir',
  manage: 'Gerenciar',
  export: 'Exportar',
  financial: 'Ver valores',
  use: 'Utilizar',
};

const ACTION_DESCRIPTIONS: Record<Action, string> = {
  read: 'Consultar',
  create: 'Criar',
  update: 'Alterar',
  delete: 'Excluir',
  approve: 'Aprovar ou rejeitar',
  release: 'Liberar para o cliente',
  assign: 'Atribuir responsável',
  manage: 'Administrar a configuração de',
  export: 'Exportar dados de',
  financial: 'Ver valores financeiros de',
  use: 'Utilizar',
};

export const PERMISSIONS: readonly PermissionDefinition[] = buildCatalog();

export const PERMISSION_KEYS: readonly PermissionKey[] = PERMISSIONS.map((p) => p.key);

/**
 * Auto-verificação em tempo de carga: nenhuma concessão pode referenciar uma
 * permissão que não existe no catálogo. Isso pega o erro na CI, no typecheck
 * e no seed — não em produção, meses depois.
 */
function assertGrantsAreValid(): void {
  const known = new Set(PERMISSION_KEYS);
  const invalid: string[] = [];

  for (const role of ROLES) {
    for (const key of ROLE_PERMISSIONS[role]) {
      if (!known.has(key)) invalid.push(`${role} → ${key}`);
    }
  }

  if (invalid.length > 0) {
    throw new Error(
      `Concessões referenciam permissões inexistentes no catálogo:\n  ${invalid.join('\n  ')}`,
    );
  }
}

/** Conjunto para lookup O(1). */
export const PERMISSION_SET: ReadonlySet<PermissionKey> = new Set(PERMISSION_KEYS);

// ---------------------------------------------------------------------------
// Papéis
// ---------------------------------------------------------------------------

export const ROLES = ['owner', 'admin', 'editor', 'client'] as const;
export type Role = (typeof ROLES)[number];

export const ROLE_LABELS: Record<Role, string> = {
  owner: 'Sócio',
  admin: 'Administrador técnico',
  editor: 'Editor',
  client: 'Cliente',
};

export const ROLE_DESCRIPTIONS: Record<Role, string> = {
  owner:
    'Acesso administrativo completo a todos os módulos, incluindo financeiro, exclusões e gestão de papéis.',
  admin:
    'Gerencia configurações, usuários, integrações e templates. Sem acesso financeiro por padrão (ADR-005).',
  editor:
    'Acesso apenas às demandas atribuídas, arquivos, briefings e comentários necessários à produção.',
  client: 'Acesso somente ao próprio espaço: solicitações, materiais enviados e entregas liberadas.',
};

/**
 * Concessões por papel.
 *
 * `owner` recebe tudo — gerado, não listado (evita que o catálogo cresça e o
 * sócio fique sem uma permissão nova).
 * `admin` recebe o operacional, SEM as ações `*.financial` (ADR-005).
 * `editor` recebe o operacional de produção, SEM clientes/crm/financeiro/contratos.
 * `client` recebe um subconjunto fechado do portal.
 */
const EDITOR_PERMISSIONS: readonly PermissionKey[] = [
  'demand.record.read',
  'demand.record.update',
  'demand.record.assign',
  'demand.record.approve',
  'demand.comment.read',
  'demand.comment.create',
  'demand.comment.update',
  'demand.mention.read',
  'demand.mention.create',
  'demand.task.read',
  'demand.task.create',
  'demand.task.update',
  'demand.task.delete',
  'demand.task.assign',
  'demand.dependency.read',
  'demand.dependency.create',
  'demand.event.read',
  'project.record.read',
  'project.member.read',
  'production.piece.read',
  'production.piece.update',
  'production.version.read',
  'production.version.create',
  'production.version.update',
  'production.delivery.read',
  'production.delivery.update',
  'production.metric.read',
  'file.record.read',
  'file.record.create',
  'file.folder.read',
  'file.link.read',
  'file.link.create',
  'team.member.read',
  'team.time.read',
  'team.time.create',
  'calendar.event.read',
  'calendar.event.create',
  'calendar.event.update',
  'workflow.stage.read',
  'notification.record.read',
  'notification.preference.read',
  'notification.preference.create',
  'notification.preference.update',
  'assistant.record.use',
];

const CLIENT_PERMISSIONS: readonly PermissionKey[] = [
  'demand.record.read',
  'demand.record.create',
  // O cliente pode complementar a própria solicitação (acrescentar detalhe,
  // anexo). O escopo é o da PRÓPRIA empresa e apenas demandas visíveis —
  // a policy restringe, e o trigger impede trocar o client_id.
  'demand.record.update',
  'demand.comment.read',
  'demand.comment.create',
  'demand.mention.read',
  'demand.mention.create',
  'demand.event.read',
  'file.record.read',
  'file.record.create',
  'file.folder.read',
  'file.link.read',
  'onboarding.response.read',
  'onboarding.response.create',
  'onboarding.response.update',
  'onboarding.reference.read',
  'onboarding.reference.create',
  'contract.record.read',
  'notification.record.read',
  'notification.preference.read',
  'notification.preference.create',
  'notification.preference.update',
  'assistant.record.use',
];

const ADMIN_PERMISSIONS: readonly PermissionKey[] = [
  'crm.lead.read',
  'crm.lead.create',
  'crm.lead.update',
  'crm.lead.delete',
  'crm.lead.assign',
  'crm.lead.export',
  'crm.stage.manage',
  'client.record.read',
  'client.record.create',
  'client.record.update',
  'client.record.delete',
  'client.record.export',
  'client.contact.read',
  'client.contact.create',
  'client.contact.update',
  'client.contact.delete',
  'project.record.read',
  'project.record.create',
  'project.record.update',
  'project.record.delete',
  'project.record.assign',
  'project.member.read',
  'project.member.create',
  'project.member.delete',
  'demand.record.read',
  'demand.record.create',
  'demand.record.update',
  'demand.record.delete',
  'demand.record.assign',
  'demand.record.approve',
  'demand.record.release',
  'demand.comment.read',
  'demand.comment.create',
  'demand.comment.update',
  'demand.comment.delete',
  'demand.mention.read',
  'demand.mention.create',
  'demand.task.read',
  'demand.task.create',
  'demand.task.update',
  'demand.task.delete',
  'demand.task.assign',
  'demand.dependency.read',
  'demand.dependency.create',
  'demand.dependency.delete',
  'demand.event.read',
  'workflow.stage.read',
  'workflow.stage.manage',
  'workflow.transition.manage',
  'calendar.event.read',
  'calendar.event.create',
  'calendar.event.update',
  'calendar.event.delete',
  'production.piece.read',
  'production.piece.create',
  'production.piece.update',
  'production.piece.delete',
  'production.piece.approve',
  'production.piece.release',
  'production.version.read',
  'production.version.create',
  'production.version.update',
  'production.version.approve',
  'production.delivery.read',
  'production.delivery.create',
  'production.delivery.update',
  'production.delivery.approve',
  'production.delivery.release',
  'production.metric.read',
  'production.metric.update',
  'file.record.read',
  'file.record.create',
  'file.record.update',
  'file.record.delete',
  'file.record.release',
  'file.record.export',
  'file.folder.read',
  'file.folder.create',
  'file.folder.update',
  'file.folder.delete',
  'file.link.read',
  'file.link.create',
  'file.link.delete',
  'team.member.read',
  'team.member.create',
  'team.member.update',
  'team.member.delete',
  'team.member.manage',
  'team.time.read',
  'team.time.create',
  'team.time.update',
  'contract.record.read',
  'contract.record.create',
  'contract.record.update',
  'contract.item.read',
  'contract.item.create',
  'contract.item.update',
  'contract.deliverable.read',
  'contract.deliverable.create',
  'contract.deliverable.update',
  'onboarding.template.manage',
  'onboarding.response.read',
  'onboarding.response.create',
  'onboarding.response.update',
  'onboarding.response.approve',
  'onboarding.reference.read',
  'onboarding.reference.create',
  'onboarding.reference.delete',
  'expense.record.read',
  'expense.record.create',
  'expense.record.update',
  'expense.record.delete',
  'expense.category.read',
  'expense.category.create',
  'expense.category.update',
  'expense.category.delete',
  'expense.category.manage',
  'expense.budget.read',
  'expense.budget.create',
  'expense.budget.update',
  'expense.budget.delete',
  'kpi.record.read',
  'kpi.record.export',
  'notification.record.read',
  'notification.preference.read',
  'notification.preference.create',
  'notification.preference.update',
  'notification.template.manage',
  'assistant.record.use',
  'settings.record.read',
  'settings.record.manage',
  'settings.permissions.read',
  'settings.integration.read',
  'settings.integration.manage',
  'settings.retention.read',
  'settings.retention.manage',
  'audit.record.read',
];

export const ROLE_PERMISSIONS: Record<Role, readonly PermissionKey[]> = {
  owner: PERMISSION_KEYS,
  admin: ADMIN_PERMISSIONS,
  editor: EDITOR_PERMISSIONS,
  client: CLIENT_PERMISSIONS,
};

/**
 * Papéis que recebem ação `financial`. O `admin` NÃO está aqui — por ADR-005,
 * a permissão financeira do administrador técnico só pode ser concedida
 * explicitamente por um sócio, via `user_permission_overrides`.
 */
export const FINANCIAL_PERMISSION_KEYS: readonly PermissionKey[] = PERMISSIONS.filter(
  (p) => p.action === 'financial',
).map((p) => p.key);

assertGrantsAreValid();

