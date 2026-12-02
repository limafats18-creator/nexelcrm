/**
 * Preparação do ambiente hospedado — um comando.
 *
 * Reúne, na ordem, tudo que precisa acontecer entre "criei o projeto no
 * Supabase" e "o app está no ar":
 *
 *   1. coleta as credenciais (sem eco no terminal, sem histórico de shell);
 *   2. aplica as migrations;
 *   3. roda o seed de referência;
 *   4. confere a paridade de permissões e a cobertura de RLS;
 *   5. provisiona o primeiro usuário;
 *   6. imprime as variáveis de ambiente para colar na Vercel.
 *
 * Uso:
 *   npm run hosted:setup -- --email "voce@empresa.com" --name "Seu Nome" --role owner
 *
 * As credenciais ficam em `.local/hosted.env` (ignorado pelo Git) para que
 * o comando possa ser repetido sem redigitá-las.
 */

import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { createInterface } from 'node:readline/promises';
import { stdin, stdout } from 'node:process';
import { ROLES, type Role } from '../src/lib/permissions/catalog';

type Credentials = {
  NEXT_PUBLIC_SUPABASE_URL: string;
  SUPABASE_SERVICE_ROLE_KEY: string;
  DATABASE_URL: string;
};

type Args = {
  email: string;
  name: string;
  role: Role;
};

const CREDS_FILE = path.join(process.cwd(), '.local', 'hosted.env');

function parseArgs(argv: string[]): Args {
  const args: Args = { email: '', name: '', role: 'owner' };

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
      default:
        break;
    }
  }

  return args;
}

/** Lê o arquivo de credenciais do ambiente hospedado. */
function readCredentials(): Partial<Credentials> {
  if (!existsSync(CREDS_FILE)) return {};

  const out: Partial<Credentials> = {};
  const content = readFileSync(CREDS_FILE, 'utf8');

  for (const rawLine of content.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line || line.startsWith('#')) continue;
    const eq = line.indexOf('=');
    if (eq === -1) continue;
    out[line.slice(0, eq).trim() as keyof Credentials] = line.slice(eq + 1).trim();
  }

  return out;
}

/** Lê uma linha do terminal, opcionalmente sem eco. */
async function prompt(label: string, hidden = false): Promise<string> {
  // Sem terminal, não há como perguntar — e um `undefined` silencioso
  // seria pior que uma recusa clara.
  if (!stdin.isTTY) {
    throw new Error(
      'Não há terminal para a entrada. Grave as credenciais em ' +
        `${CREDS_FILE} (ou rode o comando em um terminal interativo).`,
    );
  }

  const rl = createInterface({ input: stdin, output: stdout, terminal: true });

  if (hidden) {
    // Oculta a digitação: o segredo não aparece na tela nem no histórico.
    const originalWrite = stdout.write.bind(stdout);
    stdout.write = ((chunk: string | Uint8Array, ...rest: unknown[]) => {
      const text = typeof chunk === 'string' ? chunk : Buffer.from(chunk).toString('utf8');
      if (text.includes('\n') || text.includes('\r')) originalWrite('\n');
      return true;
    }) as typeof stdout.write;

    process.stdout.write(`${label}: `);
    const value = await rl.question('');
    process.stdout.write('\n');
    stdout.write = originalWrite;
    rl.close();
    return value.trim();
  }

  process.stdout.write(`${label}: `);
  const value = await rl.question('');
  rl.close();
  return value.trim();
}

/**
 * Valida as credenciais antes de tocar no banco.
 *
 * Errar aqui é barato; errar em produção, não. O caso que mais importa:
 * apontar para o banco LOCAL por engano — o resultado seria um ambiente
 * "hospedado" que na verdade é a máquina de desenvolvimento.
 */
function validate(creds: Credentials): void {
  const { NEXT_PUBLIC_SUPABASE_URL: url, DATABASE_URL: db } = creds;

  if (!url.startsWith('https://')) {
    throw new Error(
      `A URL do Supabase deve começar com https:// (recebido: ${url}). ` +
        'No painel: Project Settings → API → Project URL.',
    );
  }
  if (url.includes('127.0.0.1') || url.includes('localhost')) {
    throw new Error('A URL aponta para o gateway local, não para o Supabase hospedado.');
  }

  if (!db.startsWith('postgres://') && !db.startsWith('postgresql://')) {
    throw new Error('O DATABASE_URL precisa ser uma string de conexão do Postgres.');
  }
  if (db.includes(':5433')) {
    throw new Error(
      'O DATABASE_URL aponta para a porta 5433 — a do Postgres local. ' +
        'No Supabase, use o pooler em MODO SESSÃO, na porta 5432.',
    );
  }
  if (db.includes(':6543')) {
    throw new Error(
      'O pooler na porta 6543 é o modo TRANSAÇÃO: ele troca a conexão a cada ' +
        'transação e perde o estado de sessão de que as migrations dependem. ' +
        'Use a porta 5432 (modo sessão).',
    );
  }
}

/**
 * Como invocar o npm sem shell.
 *
 * Duas restrições se cruzam aqui:
 *
 *  · `shell: true` é proibido — um `--name` com metacaractere de shell
 *    seria interpretado pelo shell, não pelo npm (injeção de comando);
 *  · `shell: false` com `npm.cmd` também não funciona no Windows: desde
 *    a correção da CVE-2024-27980, o Node recusa executar `.cmd`/`.bat`
 *    sem shell, porque esses arquivos *precisam* do interpretador.
 *
 * A saída é executar o npm pelo seu entry point em JavaScript, pelo
 * próprio Node. Sem shell em nenhum ponto, em qualquer sistema.
 */
function npmInvocation(): { command: string; prefix: string[] } {
  const npmCli = path.join(
    path.dirname(process.execPath),
    'node_modules',
    'npm',
    'bin',
    'npm-cli.js',
  );

  if (existsSync(npmCli)) {
    return { command: process.execPath, prefix: [npmCli] };
  }

  // Fallback: o npm do sistema, sem shell. No Windows, isso exige que
  // o npm esteja no PATH como executável de verdade.
  return { command: process.platform === 'win32' ? 'npm.cmd' : 'npm', prefix: [] };
}

/** Roda um passo e interrompe se ele falhar. */
function run(label: string, scriptArgs: string[], env: NodeJS.ProcessEnv): void {
  console.log(`\n=== ${label} ===`);

  const { command, prefix } = npmInvocation();
  const result = spawnSync(command, [...prefix, ...scriptArgs], {
    stdio: 'inherit',
    shell: false,
    env,
    cwd: process.cwd(),
  });

  if (result.status !== 0) {
    console.error(`\n✗ Falhou em: ${label}`);
    process.exitCode = 1;
    throw new Error('passo falhou');
  }
  console.log(`✓ ${label}`);
}

async function main(): Promise<void> {
  const args = parseArgs(process.argv.slice(2));

  if (!args.email.includes('@')) {
    throw new Error('Informe o e-mail do primeiro usuário: --email voce@empresa.com');
  }
  if (!args.name) {
    throw new Error('Informe o nome: --name "Nome Completo"');
  }
  if (!ROLES.includes(args.role)) {
    throw new Error(`Papel inválido. Use um de: ${ROLES.join(', ')}`);
  }

  const saved = readCredentials();

  console.log('╔══════════════════════════════════════════════════════════╗');
  console.log('║  NEXEL — preparação do ambiente hospedado                ║');
  console.log('╚══════════════════════════════════════════════════════════╝');
  console.log('\nAs credenciais ficam em .local/hosted.env (ignorado pelo Git).');
  console.log('Onde encontrar:\n');
  console.log('  Project URL, anon key e service_role  →  Project Settings → API');
  console.log('  String de conexão do banco           →  Project Settings → Database\n');

  const credentials: Credentials = {
    NEXT_PUBLIC_SUPABASE_URL:
      saved.NEXT_PUBLIC_SUPABASE_URL ??
      (await prompt('Project URL (https://SEU_REF.supabase.co)')),

    SUPABASE_SERVICE_ROLE_KEY:
      saved.SUPABASE_SERVICE_ROLE_KEY ??
      (await prompt('service_role key', true)),

    DATABASE_URL:
      saved.DATABASE_URL ??
      (await prompt('String de conexão (pooler modo sessão, porta 5432)', true)),
  };

  validate(credentials);

  // Guarda para o comando poder ser repetido sem redigitá-las.
  mkdirSync(path.dirname(CREDS_FILE), { recursive: true });
  writeFileSync(
    CREDS_FILE,
    [
      '# Credenciais do ambiente hospedado — usadas por `npm run hosted:setup`.',
      '# Está no .gitignore. NÃO versione.',
      `NEXT_PUBLIC_SUPABASE_URL=${credentials.NEXT_PUBLIC_SUPABASE_URL}`,
      `SUPABASE_SERVICE_ROLE_KEY=${credentials.SUPABASE_SERVICE_ROLE_KEY}`,
      `DATABASE_URL=${credentials.DATABASE_URL}`,
      '',
    ].join('\n'),
    'utf8',
  );

  const env: NodeJS.ProcessEnv = {
    ...process.env,
    ...credentials,
    NEXT_PUBLIC_APP_URL:
      process.env.NEXT_PUBLIC_APP_URL ?? 'http://localhost:3000',
  };

  // ------------------------------------------------------------------
  // A sequência
  // ------------------------------------------------------------------
  run('Aplicar migrations', ['run', 'db:migrate'], env);
  run('Seed de referência', ['run', 'db:seed'], env);
  run('Conferir permissões', ['run', 'check:permissions'], env);
  run('Conferir RLS', ['run', 'check:rls'], env);

  run(
    `Provisionar ${args.email}`,
    [
      'run',
      'user:provision',
      '--',
      '--email',
      args.email,
      '--name',
      args.name,
      '--role',
      args.role,
    ],
    env,
  );

  // ------------------------------------------------------------------
  // O que falta, na mão da pessoa
  // ------------------------------------------------------------------
  const url = credentials.NEXT_PUBLIC_SUPABASE_URL;

  console.log('\n╔══════════════════════════════════════════════════════════╗');
  console.log('║  Pronto. Faltam dois passos manuais.                     ║');
  console.log('╚══════════════════════════════════════════════════════════╝');

  console.log('\n1) No painel do Supabase → Authentication → URL Configuration');
  console.log('   Site URL:      https://SEU-APP.vercel.app');
  console.log('   Redirect URLs: https://SEU-APP.vercel.app/auth/callback');
  console.log('                 http://localhost:3000/auth/callback');
  console.log('   (Sem o Redirect URL, o link mágico dá "link inválido".)');

  console.log('\n2) Na Vercel → Settings → Environment Variables (Production)');
  console.log('   Cole estas quatro:');
  console.log('');
  console.log('   NEXT_PUBLIC_SUPABASE_URL=' + url);
  console.log('   NEXT_PUBLIC_SUPABASE_ANON_KEY=<a anon public key de Project Settings → API>');
  console.log('   NEXT_PUBLIC_APP_URL=https://SEU-APP.vercel.app');
  console.log('   SUPABASE_SERVICE_ROLE_KEY=' + credentials.SUPABASE_SERVICE_ROLE_KEY);
  console.log('');
  console.log('   A SUPABASE_SERVICE_ROLE_KEY é de servidor: nunca no frontend.');
  console.log('   Depois de colar, REIMPLANTE — NEXT_PUBLIC_* são embutidas no build.');
}

main().catch((error: unknown) => {
  if (error instanceof Error && error.message === 'passo falhou') {
    console.error('\n✗ A preparação parou no passo acima. Corrija a causa e rode de novo —');
    console.error('  as credenciais já ficaram salvas em .local/hosted.env.');
    return;
  }
  console.error('\n✗ Erro:', error);
  process.exitCode = 1;
});
