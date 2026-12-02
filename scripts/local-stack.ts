/**
 * Stack local portátil — Postgres do ambiente de desenvolvimento.
 *
 * O ambiente não usa Docker (não há Docker nem WSL na máquina). O banco é
 * um PostgreSQL portátil, instalado fora do repositório em
 * `%LOCALAPPDATA%\nexel\tools\pg`, com o cluster em `.local/pgdata`
 * (ignorado pelo Git).
 *
 * Este script sobe, derruba e consulta o estado do banco.
 *
 *   npm run local:up
 *   npm run local:down
 *   npm run local:status
 *
 * A porta vem de `LOCAL_PG_PORT` (padrão 5433) — e é passada na linha de
 * comando do `pg_ctl`, não no `postgresql.conf`. O motivo: o mesmo
 * `postgresql.conf` é reaproveitado por qualquer instalação do Postgres
 * da máquina, e fixar a porta no arquivo deixaria o cluster local
 * disputa-la com o Postgres do sistema, se houver.
 */

import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, unlinkSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { loadEnv } from './lib/env';

const PG_BIN = path.join(
  process.env.LOCALAPPDATA ?? path.join(process.env.HOME ?? '', 'AppData', 'Local'),
  'nexel',
  'tools',
  'pg',
  'pgsql',
  'bin',
);

const PG_CTL = path.join(PG_BIN, 'pg_ctl.exe');
const INITDB = path.join(PG_BIN, 'initdb.exe');
const PSQL = path.join(PG_BIN, 'psql.exe');

type Command = 'up' | 'down' | 'status';

function tool(name: string): string {
  const p = path.join(PG_BIN, name);
  if (!existsSync(p)) {
    throw new Error(
      `Postgres portátil não encontrado em ${p}.\n` +
        'Rode scripts\\setup-tools.ps1 para instalar as ferramentas.',
    );
  }
  return p;
}

/**
 * Executa um binário e devolve o código de saída, sem lançar.
 *
 * `stdio` importa: o `postgres` em segundo plano herda os handles do
 * processo que o iniciou. Se eles forem herdados deste script, quem
 * espera pelo fim do comando (um pipeline do PowerShell, um `&&`) fica
 * esperando o postgres morrer — e o comando parece travado, embora o
 * banco já esteja no ar. Por isso o `start` usa `ignore`: o log do
 * servidor vai para `.local/postgres.log`.
 */
function run(bin: string, args: string[], stdio: 'inherit' | 'ignore' = 'inherit'): number {
  const result = spawnSync(bin, args, { stdio, shell: false });
  return result.status ?? 1;
}

function isRunning(dataDir: string): boolean {
  const result = spawnSync(PG_CTL, ['-D', dataDir, 'status'], {
    stdio: 'pipe',
    shell: false,
    encoding: 'utf8',
  });
  return result.status === 0;
}

function port(): string {
  return loadEnv().LOCAL_PG_PORT ?? '5433';
}

/** Espera o banco aceitar conexões — sem isso, o primeiro comando falha. */
function waitForReady(dataDir: string, attempts = 30): boolean {
  for (let i = 0; i < attempts; i += 1) {
    const result = spawnSync(PSQL, ['-p', port(), '-U', 'postgres', '-d', 'postgres', '-c', 'SELECT 1'], {
      stdio: 'pipe',
      shell: false,
      encoding: 'utf8',
    });
    if (result.status === 0) return true;
    sleep(1000);
  }
  return false;
}

/** Espera síncrona de `ms` milissegundos. */
function sleep(ms: number): void {
  Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
}

function up(): void {
  const env = loadEnv();
  const dataDir = path.join(process.cwd(), '.local', 'pgdata');

  if (isRunning(dataDir)) {
    console.log(`✓ Postgres já está no ar (porta ${port()}).`);
    return;
  }

  if (!existsSync(path.join(dataDir, 'PG_VERSION'))) {
    console.log('→ Inicializando o cluster local (primeira vez)...');
    mkdirSync(path.dirname(dataDir), { recursive: true });

    // O `initdb` aceita a senha por arquivo, nunca por argumento: um
    // argumento ficaria visível na lista de processos da máquina.
    const pwFile = path.join(process.cwd(), '.local', 'pgpw.tmp');
    writeFileSync(pwFile, env.LOCAL_PG_PASSWORD ?? 'nexel_local_dev', { mode: 0o600 });

    const code = run(INITDB, [
      '-D', dataDir,
      '-U', env.LOCAL_PG_USER ?? 'postgres',
      '--pwfile', pwFile,
      '--auth-local', 'trust',
      '--auth-host', 'scram-sha-256',
      '-E', 'UTF8',
    ]);

    // A senha já não é necessária.
    try {
      unlinkSync(pwFile);
    } catch {
      // Sem importance: o arquivo é zerado na próxima inicialização.
    }

    if (code !== 0) {
      console.error('✗ Falha ao inicializar o cluster.');
      process.exitCode = 1;
      return;
    }
  }

  console.log(`→ Subindo o Postgres na porta ${port()}...`);
  const code = run(
    PG_CTL,
    [
      '-D', dataDir,
      '-l', path.join(process.cwd(), '.local', 'postgres.log'),
      '-o', `-p ${port()}`,
      '-w',
      'start',
    ],
    'ignore',
  );

  if (code !== 0) {
    console.error('✗ Falha ao subir o Postgres. Veja .local/postgres.log');
    process.exitCode = 1;
    return;
  }

  console.log(waitForReady(dataDir) ? '✓ Postgres pronto.' : '⚠ O banco subiu, mas ainda não responde.');
}

function down(): void {
  const dataDir = path.join(process.cwd(), '.local', 'pgdata');

  if (!existsSync(path.join(dataDir, 'PG_VERSION'))) {
    console.log('Não há cluster local para derrubar.');
    return;
  }
  if (!isRunning(dataDir)) {
    console.log('O Postgres já está parado.');
    return;
  }

  console.log('→ Parando o Postgres...');
  const code = run(PG_CTL, ['-D', dataDir, '-m', 'fast', '-w', 'stop']);
  if (code !== 0) {
    console.error('✗ Falha ao parar o Postgres.');
    process.exitCode = 1;
    return;
  }
  console.log('✓ Postgres parado.');
}

function status(): void {
  const dataDir = path.join(process.cwd(), '.local', 'pgdata');
  const running = existsSync(path.join(dataDir, 'PG_VERSION')) && isRunning(dataDir);

  console.log(`Cluster: ${dataDir}`);
  console.log(`Estado:  ${running ? 'no ar' : 'parado'}`);
  console.log(`Porta:   ${port()}`);
  console.log(`Senha:   ${loadEnv().LOCAL_PG_PASSWORD ? 'definida em LOCAL_PG_PASSWORD' : 'padrão'}`);
}

const command = (process.argv[2] ?? 'status') as Command;

switch (command) {
  case 'up':
    up();
    break;
  case 'down':
    down();
    break;
  case 'status':
    status();
    break;
  default:
    console.error(`Comando desconhecido: ${command}. Use up, down ou status.`);
    process.exitCode = 1;
}
