/**
 * Sessão e autorização no lado do servidor.
 *
 * Este é o guard de camada 2 (a camada 1 é a RLS no banco; a camada 3 é a
 * UI). Nenhuma Server Action ou Server Component pode ler dado sem passar
 * por aqui ou pelo DAL — que por sua vez consulta o banco com a sessão do
 * usuário, submeter à RLS.
 */

import 'server-only';

import { cache } from 'react';
import { redirect } from 'next/navigation';
import type { SupabaseClient } from '@supabase/supabase-js';
import { createServerSupabaseClient } from '@/lib/supabase/server';
import type { Database } from '@/lib/supabase/database.types';
import type { Role } from '@/lib/permissions/catalog';

export type SessionUser = {
  id: string;
  email: string;
  role: Role;
  clientId: string | null;
  fullName: string | null;
  organizationId: string | null;
};

export type Session = {
  user: SessionUser;
} | null;

/**
 * Resolve o perfil (papel e escopo) de um usuário a partir de um cliente
 * Supabase **já autenticado**.
 *
 * O papel vem do BANCO, nunca do JWT: suspender um usuário ou trocar o
 * papel tem efeito imediato, sem esperar o token expirar.
 *
 * Extraído de `getSession` de propósito: o callback de autenticação
 * precisa resolver o perfil com a sessão que acabou de nascer — antes de
 * o cookie existir no navegador. Se a lógica morasse só em `getSession`,
 * o callback teria duas implementações para manter em sincronia.
 */
export async function resolveSessionUser(
  supabase: SupabaseClient<Database>,
  userId: string,
  fallbackEmail: string,
): Promise<SessionUser | null> {
  const { data: profile } = await supabase
    .from('app_users')
    .select('id, email, full_name, role, organization_id, default_client_id')
    .eq('id', userId)
    .is('deleted_at', null)
    .maybeSingle();

  if (!profile) return null;

  // O client_id efetivo vem da membership, com fallback para o padrão.
  const { data: membership } = await supabase
    .from('memberships')
    .select('client_id')
    .eq('user_id', userId)
    .not('client_id', 'is', null)
    .order('created_at', { ascending: true })
    .limit(1)
    .maybeSingle();

  return {
    id: profile.id,
    email: profile.email ?? fallbackEmail,
    role: profile.role as Role,
    clientId: membership?.client_id ?? profile.default_client_id ?? null,
    fullName: profile.full_name ?? null,
    organizationId: profile.organization_id ?? null,
  };
}

/**
 * Carrega a sessão atual a partir do cookie e do banco.
 *
 * `cache()` deduplica a chamada dentro do mesmo render.
 */
export const getSession = cache(async (): Promise<Session> => {
  const supabase = await createServerSupabaseClient();

  // getUser() valida o token contra o servidor de auth.
  const {
    data: { user },
    error,
  } = await supabase.auth.getUser();

  if (error || !user) return null;

  const profile = await resolveSessionUser(supabase, user.id, user.email ?? '');
  if (!profile) return null;

  return { user: profile };
});

/** Exige sessão autenticada; redireciona para o login se não houver. */
export async function requireUser(returnTo?: string): Promise<SessionUser> {
  const session = await getSession();
  if (!session) {
    const next = returnTo ? `?next=${encodeURIComponent(returnTo)}` : '';
    redirect(`/login${next}`);
  }
  return session.user;
}

/** Exige sessão com um dos papéis informados. */
export async function requireRole(
  roles: readonly Role[],
  returnTo?: string,
): Promise<SessionUser> {
  const user = await requireUser(returnTo);
  if (!roles.includes(user.role)) {
    // 404 em vez de 403: não revelamos a existência da rota.
    redirect('/acesso-negado');
  }
  return user;
}

/**
 * Resolve o shell correto para o papel do usuário.
 *
 * Um usuário que chega à rota do shell errado NÃO é um erro de permissão:
 * é alguém que deveria estar no outro shell. Mandá-lo para `/acesso-negado`
 * seria errado — ele tem acesso legítimo, só não a esta área.
 */
export async function requireShell(
  shell: 'internal' | 'portal',
  returnTo?: string,
): Promise<SessionUser> {
  const user = await requireUser(returnTo);

  const isInternal = user.role === 'owner' || user.role === 'admin' || user.role === 'editor';

  if (shell === 'internal' && user.role === 'client') {
    redirect('/portal');
  }
  if (shell === 'portal' && isInternal) {
    redirect('/app');
  }

  return user;
}

/** Exige sessão de papel interno (sócio, admin ou editor). */
export async function requireInternal(returnTo?: string): Promise<SessionUser> {
  return requireRole(['owner', 'admin', 'editor'], returnTo);
}

/** Exige sessão de cliente. */
export async function requireClient(returnTo?: string): Promise<SessionUser> {
  return requireRole(['client'], returnTo);
}
