/**
 * Simulação local do CI.
 *
 * O CI sobe um Postgres limpo e roda, nesta ordem:
 *   bootstrap -> migrate -> seed -> check:permissions -> check:rls -> test
 *
 * Este script faz o mesmo, contra um banco zerado na porta local, para
 * responder a uma pergunta que os testes normais não respondem: "o CI
 * passa aqui?" — com o `.env.local` presente, que a CI não tem.
 *
 * Ele existe porque três defeitos da CI só apareceram lá: os testes
 * normais rodam com o `.env.local` e o banco local já migrado, e nunca
 * exercitam o caminho "banco do zero, sem arquivo de ambiente".
 *
 *   npm run ci:sim            # job de banco
 *   npm run ci:sim -- e2e     # job de sessão (exige o gateway parado)
 *
 * O modo `e2e` sobe o próprio gateway contra o banco simulado. O app Next
 * fala com o Postgres ATRAVÉS do gateway, então não precisa ser reiniciado.
 */

import { spawnSync, type SpawnOptions } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { Client } from 'pg';
import { loadEnv } from './lib/env';

const SIM_DB = 'nexel_ci_sim';

/** Variáveis extras passadas a um passo. */
type EnvOverrides = Record<string, string | undefined>;

function urlFor(database: string): string {
  const base = loadEnv().DATABASE_URL;
  const url = new URL(base);
  url.pathname = `/${database}`;
  return url.toString();
}

/**
 * Como invocar o npm sem shell.
 *
 * `shell: true` é proibido (injeção de comando por argumento) e
 * `shell: false` com `npm.cmd` não funciona no Windows: desde a correção
 * da CVE-2024-27980 o Node recusa executar `.cmd`/`.bat` sem shell. A
 * saída é rodar o npm pelo seu entry point em JavaScript, pelo próprio
 * Node — sem shell em nenhum ponto.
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

  return { command: process.platform === 'win32' ? 'npm.cmd' : 'npm', prefix: [] };
}

/**
 * A simulação roda no Node da máquina de desenvolvimento; a CI roda no
 * Node do workflow (22).
 *
 * Quando os dois divergem, a simulação pode dar verde onde a CI dá
 * vermelho — foi o que aconteceu com o Node 20, em que criar um cliente
 * Supabase lança por falta do WebSocket global. Por isso a versão é
 * conferida e comparada com a da CI, em vez de assumida.
 */
function reportNodeVersion(): void {
  const parts = process.versions.node.split('.').map((n) => Number.parseInt(n, 10));
  const major = parts[0] ?? 0;
  const minor = parts[1] ?? 0;

  console.log(`Node ${process.versions.node}`);

  if (major < 22 || (major === 22 && minor < 4)) {
    console.warn(
      '⚠ Node antigo: o projeto exige 22.4 ou superior (o @supabase/realtime-js ' +
        'precisa do WebSocket global). Esta simulação pode dar verde onde a CI dá vermelho.',
    );
    return;
  }

  if (major !== 22) {
    console.warn(
      `⚠ A CI roda Node 22 e aqui é Node ${major}. Divergências de versão ` +
        'já esconderam defeitos reais — trate a diferença com desconfiança.',
    );
  }
}

function step(
  label: string,
  command: string,
  args: string[],
  env: EnvOverrides,
  extra: EnvOverrides = {},
): boolean {
  process.stdout.write(`\n=== ${label} ===\n`);

  const options: SpawnOptions = {
    stdio: 'inherit',
    shell: false,
    env: { ...env, ...extra } as NodeJS.ProcessEnv,
    cwd: process.cwd(),
  };

  const result = spawnSync(command, args, options);

  // Um spawn que nem chega a rodar tem `status` nulo e um `error` — sem
  // isso, a falha aparece como um passo vermelho sem explicação.
  if (result.error) {
    console.error(`✗ ${label} — não foi possível executar: ${result.error.message}`);
    return false;
  }

  const ok = result.status === 0;
  console.log(ok ? `✓ ${label}` : `✗ ${label}`);
  return ok;
}

async function main(): Promise<void> {
  reportNodeVersion();
  const env: EnvOverrides = { ...process.env, DATABASE_URL: urlFor(SIM_DB) };

  // ------------------------------------------------------------------
  // 1. Banco zerado
  // ------------------------------------------------------------------
  const admin = new Client({ connectionString: urlFor('postgres') });
  await admin.connect();
  await admin.query(`DROP DATABASE IF EXISTS ${SIM_DB} WITH (FORCE)`);
  await admin.query(`CREATE DATABASE ${SIM_DB}`);
  await admin.end();

  // ------------------------------------------------------------------
  // 2. A mesma sequência do CI
  // ------------------------------------------------------------------
  const bootstrap = readFileSync(
    path.join(process.cwd(), 'supabase', 'local', 'bootstrap.sql'),
    'utf8',
  );
  const boot = new Client({ connectionString: env.DATABASE_URL });
  await boot.connect();
  await boot.query(bootstrap);
  await boot.end();
  console.log('✓ Bootstrap');

  const npm = npmInvocation();

  const steps: [string, string[], EnvOverrides?][] = [
    ['Aplicar migrações', ['run', 'db:migrate']],
    ['Seed de referência', ['run', 'db:seed']],
    ['Guardas de permissão', ['run', 'check:permissions']],
    ['Guardas de RLS', ['run', 'check:rls']],
    [
      'Testes',
      ['test'],
      // No job de banco do CI não há servidor Next no ar, e os testes de
      // sessão são pulados. Apontamos para uma porta sem nada escutando
      // para reproduzir exatamente essa condição.
      { NEXEL_E2E_BASE_URL: 'http://127.0.0.1:9' },
    ],
  ];

  let failed = false;
  for (const [label, scriptArgs, extra] of steps) {
    if (!step(label, npm.command, [...npm.prefix, ...scriptArgs], env, extra ?? {})) {
      failed = true;
      break;
    }
  }

  if (!failed) {
    // O CI exige que os tipos versionados batam com o banco. Estes dois
    // passos reprovam a CI quando falham — então também reprovam a
    // simulação. Sem isso, a simulação dava "verde" com os tipos
    // divergidos, que é justamente o que a CI reprovaria.
    if (!step('Gerar tipos do banco', npm.command, [...npm.prefix, 'run', 'db:types'], env)) {
      failed = true;
    } else if (
      !step(
        'Conferir divergência dos tipos',
        'git',
        ['diff', '--exit-code', 'src/lib/supabase/database.types.ts'],
        env,
      )
    ) {
      failed = true;
    }
  }

  console.log(failed ? '\n✗ Simulação do CI falhou.' : '\n✓ Simulação do CI passou inteira.');
  process.exitCode = failed ? 1 : 0;
}

/** A porta do gateway está ocupada? */
async function portInUse(port: number): Promise<boolean> {
  try {
    const response = await fetch(`http://127.0.0.1:${port}/health`, {
      signal: AbortSignal.timeout(2000),
    });
    return response.status > 0;
  } catch {
    return false;
  }
}

/**
 * Job E2E do CI: sobe o gateway contra o banco limpo e roda os testes de
 * sessão.
 *
 * O app Next fala com o Postgres ATRAVÉS do gateway — ele não conecta
 * direto. Por isso, apontar o gateway para o banco simulado basta para
 * que o app inteiro (inclusive o callback de autenticação) trabalhe
 * contra o banco limpo, sem reiniciar o Next.
 */
async function runE2eJob(env: EnvOverrides): Promise<void> {
  reportNodeVersion();
  const { spawn } = await import('node:child_process');

  const GATEWAY_PORT = 9999;

  // O gateway da simulação precisa da porta. Se já houver um gateway
  // rodando, ele continuaria respondendo — e a checagem de saúde
  // passaria, com o gateway errado, contra o banco errado.
  if (await portInUse(GATEWAY_PORT)) {
    console.error(
      `✗ A porta ${GATEWAY_PORT} já está ocupada. Pare o gateway antes:\n` +
        '  (o processo que roda `npm run dev:gateway`)',
    );
    process.exitCode = 1;
    return;
  }

  console.log('→ Subindo o gateway contra o banco simulado...');
  const npm = npmInvocation();
  const gateway = spawn(npm.command, [...npm.prefix, 'run', 'dev:gateway'], {
    stdio: 'ignore',
    shell: false,
    env: env as NodeJS.ProcessEnv,
    cwd: process.cwd(),
  });

  let exited = false;
  gateway.on('exit', () => {
    exited = true;
  });

  try {
    let ready = false;
    for (let i = 0; i < 30; i += 1) {
      if (exited) break;
      try {
        const response = await fetch(`http://127.0.0.1:${GATEWAY_PORT}/health`);
        if (response.ok) {
          ready = true;
          break;
        }
      } catch {
        // Ainda subindo.
      }
      await new Promise((r) => setTimeout(r, 1000));
    }

    if (!ready) {
      console.error('✗ O gateway não respondeu.');
      process.exitCode = 1;
      return;
    }
    console.log('✓ Gateway no ar.');

    const ok = step('Testes de sessão', npm.command, [...npm.prefix, 'run', 'test:e2e'], env);
    console.log(ok ? '\n✓ Job E2E passou.' : '\n✗ Job E2E falhou.');
    if (!ok) process.exitCode = 1;
  } finally {
    // `kill()` derruba apenas o `npm`, e o processo `tsx` (filho) fica
    // órfão segurando a porta 9999 — o gateway sobrevive à simulação e
    // passa a atender contra o banco simulado. No Windows, `taskkill /T`
    // mata a árvore inteira.
    if (gateway.pid !== undefined) {
      spawnSync('taskkill', ['/PID', String(gateway.pid), '/T', '/F'], {
        stdio: 'ignore',
        shell: false,
      });
    }
    gateway.kill();
  }
}

const mode = process.argv[2] ?? 'database';

if (mode === 'e2e') {
  runE2eJob({ ...process.env, DATABASE_URL: urlFor(SIM_DB) }).catch((error: unknown) => {
    console.error('Erro:', error);
    process.exitCode = 1;
  });
} else {
  main().catch((error: unknown) => {
    console.error('Erro:', error);
    process.exitCode = 1;
  });
}
