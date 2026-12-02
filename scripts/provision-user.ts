/**
 * Provisiona um usuário em um projeto Supabase HOSPEDADO.
 *
 * O script local (`scripts/create-local-user.ts`) escreve direto em
 * `auth.users`, porque no ambiente local o espelho do Auth é uma tabela
 * comum. Em produção isso não serve: `auth.users` é gerenciado pelo
 * GoTrue, e a forma correta de criar uma conta é pela Admin API.
 *
 * Este script faz o que o ambiente hospedado exige:
 *   1. cria (ou atualiza) o usuário na autenticação pela Admin API;
 *   2. escreve o perfil em `public.app_users` — dado nosso, nosso banco;
 *   3. cria o vínculo em `public.memberships`;
 *   4. registra a operação em `public.audit_log`.
 *
 * É o caminho que materializa o primeiro acesso ao ambiente hospedado —
 * o equivalente ao que a D-P2 chamou de "onboarding por token individual",
 * antes de a interface de onboarding existir.
 *
 * Uso:
 *   npm run user:provision -- --email "voce@empresa.com" --name "Nome" --role owner
 *
 * Exige (no ambiente):
 *   NEXT_PUBLIC_SUPABASE_URL     — Project URL
 *   SUPABASE_SERVICE_ROLE_KEY     — service_role (Settings > API)
 *   DATABASE_URL                  — conexão com o Postgres do projeto
 */

import { randomBytes } from 'node:crypto';
import { appendFileSync, mkdirSync } from 'node:fs';
import path from 'node:path';
import { createClient } from '@supabase/supabase-js';
import { Client } from 'pg';
import { loadEnv } from './lib/env';
import { isMainModule } from './lib/main';
import { ROLES, type Role } from '../src/lib/permissions/catalog';

type Args = {
  email: string;
  name: string;
  role: Role;
  organization: string;
};

function parseArgs(argv: string[]): Args {
  const args: Args = {
    email: '',
    name: '',
    role: 'owner',
    organization: 'nexel',
  };

  for (let i = 0; i < argv.length; i += 1) {
    const next = () => {
      const value = argv[i + 1] ?? '';
      i += 1;
      return value;
    };

    switch (argv[i]) {
      case '--email':
        args.email = next().toLowerCase().trim();
        break;
      case '--name':
        args.name = next();
        break;
      case '--role':
        args.role = next() as Role;
        break;
      case '--organization':
        args.organization = next();
        break;
      default:
        break;
    }
  }

  return args;
}

/**
 * Senha forte e aleatória.
 *
 * A senha NUNCA vem por argumento de linha de comando: ela ficaria
 * visível na lista de processos da máquina e no histórico do shell.
 */
function generatePassword(): string {
  return randomBytes(18).toString('base64url');
}

/** Grava a senha num arquivo local ignorado pelo Git. */
function saveCredential(email: string, password: string): string {
  const dir = path.join(process.cwd(), '.local');
  mkdirSync(dir, { recursive: true });
  const file = path.join(dir, 'provisioned-credentials.txt');
  appendFileSync(
    file,
    [
      '# Credenciais de ambiente hospedado — geradas por `npm run user:provision`.',
      '# Este arquivo está no .gitignore. NÃO versione.',
      `${email}\t${password}`,
      '',
    ].join('\n'),
    'utf8',
  );
  return file;
}

async function main(): Promise<void> {
  const args = parseArgs(process.argv.slice(2));
  const env = loadEnv();

  if (!args.email.includes('@')) {
    throw new Error('Informe um e-mail válido: --email voce@exemplo.com');
  }
  if (!args.name) {
    throw new Error('Informe o nome: --name "Nome Completo"');
  }
  if (!ROLES.includes(args.role)) {
    throw new Error(`Papel inválido. Use um de: ${ROLES.join(', ')}`);
  }

  const url = env.NEXT_PUBLIC_SUPABASE_URL;
  const serviceRoleKey = env.SUPABASE_SERVICE_ROLE_KEY;

  if (!url || !serviceRoleKey) {
    throw new Error(
      'NEXT_PUBLIC_SUPABASE_URL e SUPABASE_SERVICE_ROLE_KEY são obrigatórios. ' +
        'Aponte para o projeto SUPABASE HOSPEDADO (não para o gateway local).',
    );
  }
  if (url.includes('127.0.0.1') || url.includes('localhost')) {
    throw new Error(
      `A URL ${url} é do gateway local. Este script provisiona no Supabase hospedado.`,
    );
  }

  const admin = createClient(url, serviceRoleKey, {
    auth: { autoRefreshToken: false, persistSession: false },
  });

  const password = generatePassword();

  // ------------------------------------------------------------- 1. Auth
  const { data: created, error: createError } = await admin.auth.admin.createUser({
    email: args.email,
    password,
    email_confirm: true,
    user_metadata: { full_name: args.name },
  });

  let userId = created.user?.id ?? null;

  if (createError) {
    // Já existe: recuperamos o id no banco e redefinimos a senha.
    const probe = new Client({ connectionString: env.DATABASE_URL });
    await probe.connect();
    try {
      const { rows } = await probe.query<{ id: string }>(
        'SELECT id FROM auth.users WHERE email = $1',
        [args.email],
      );
      userId = rows[0]?.id ?? null;
    } finally {
      await probe.end();
    }

    if (!userId) {
      throw new Error(`Falha ao criar o usuário: ${createError.message}`);
    }

    const { error: updateError } = await admin.auth.admin.updateUserById(userId, {
      password,
      email_confirm: true,
      user_metadata: { full_name: args.name },
    });

    if (updateError) {
      throw new Error(`Falha ao atualizar o usuário: ${updateError.message}`);
    }

    console.log(`↻ Usuário existente atualizado: ${args.email}`);
  } else {
    console.log(`+ Usuário de autenticação criado: ${args.email}`);
  }

  if (!userId) {
    throw new Error('Não foi possível determinar o id do usuário.');
  }

  // --------------------------------------------- 2-4. Perfil, vínculo, trilha
  const client = new Client({ connectionString: env.DATABASE_URL });
  await client.connect();

  try {
    await client.query('BEGIN');

    const { rows: orgRows } = await client.query<{ id: string }>(
      'SELECT id FROM public.organizations WHERE slug = $1 LIMIT 1',
      [args.organization],
    );
    const organizationId = orgRows[0]?.id;

    if (!organizationId) {
      throw new Error(
        `Organização "${args.organization}" não existe. ` +
          'Rode `npm run db:seed` no ambiente hospedado antes de provisionar usuários.',
      );
    }

    await client.query(
      `INSERT INTO public.app_users
         (id, organization_id, email, full_name, role, status)
       VALUES ($1, $2, $3, $4, $5, 'active')
       ON CONFLICT (id) DO UPDATE
         SET full_name = EXCLUDED.full_name,
             role = EXCLUDED.role,
             status = 'active',
             deleted_at = NULL`,
      [userId, organizationId, args.email, args.name, args.role],
    );

    await client.query(
      `INSERT INTO public.memberships (user_id, organization_id, client_id, role)
       VALUES ($1, $2, NULL, $3)
       ON CONFLICT (user_id, organization_id, client_id) DO NOTHING`,
      [userId, organizationId, args.role],
    );

    await client.query(
      `INSERT INTO public.audit_log
         (organization_id, actor_user_id, action, entity_type, entity_id, after_state)
       VALUES ($1, NULL, 'user.provisioned', 'app_user', $2, $3::jsonb)`,
      [
        organizationId,
        userId,
        JSON.stringify({ email: args.email, role: args.role, via: 'admin-api' }),
      ],
    );

    await client.query('COMMIT');
  } catch (error) {
    await client.query('ROLLBACK');
    throw error;
  } finally {
    await client.end();
  }

  const file = saveCredential(args.email, password);

  console.log('\n✓ Usuário provisionado no ambiente hospedado.');
  console.log(`  E-mail: ${args.email}`);
  console.log(`  Papel:  ${args.role}`);
  console.log(`  Senha:  gravada em ${file} (ignorada pelo git)`);
  console.log('\n  Entre pela tela de login com esta senha, ou solicite um link mágico.');
}

if (isMainModule(import.meta.url)) {
  main().catch((error: unknown) => {
    console.error('✗ Falha no provisionamento:', error);
    process.exitCode = 1;
  });
}
