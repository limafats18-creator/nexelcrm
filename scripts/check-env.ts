/**
 * Verificação do ambiente antes de rodar o sistema.
 *
 * Existe para pegar cedo o que costuma ser descoberto tarde — em geral na
 * CI, que roda em Node diferente do da máquina de desenvolvimento.
 *
 * A verificação que mais importa é a do Node. O `@supabase/realtime-js`
 * (dependência do `supabase-js`) exige um `WebSocket` global, que só
 * existe a partir do Node 22.4. Sem ele, a construção de QUALQUER
 * cliente Supabase lança:
 *
 *   Error: Node.js detected but native WebSocket not found.
 *
 * Isso não é só o login: o cliente do servidor é criado em toda
 * requisição. Em Node 20 o aplicativo inteiro quebra — e a CI, que roda
 * Node 20, era o único lugar onde isso aparecia.
 *
 * Uso:
 *   npm run env:check            # verificação completa
 *   npm run env:check -- --build # só o que o build e o runtime precisam
 *
 * NUNCA imprime valores de segredo — apenas a presença.
 */

import { loadEnv } from './lib/env';

/** Node mínimo. O `WebSocket` global ficou disponível por padrão no 22.4. */
const MIN_NODE_MAJOR = 22;
const MIN_NODE_MINOR = 4;

/**
 * Variáveis que o APLICATIVO precisa em tempo de execução.
 *
 * O app fala com o Supabase por HTTP (REST + Auth), não por conexão
 * direta ao Postgres — por isso `DATABASE_URL` não entra aqui: ela é
 * usada pelos scripts (migrações, seed, verificações).
 *
 * São três, e todas `NEXT_PUBLIC_*`: o Next.js as embute no bundle no
 * momento do build. Uma delas faltando não dá erro de build — dá um 500
 * em produção, sem explicação. Por isso o build as exige antes de
 * compilar.
 */
const BUILD_VARS = [
  'NEXT_PUBLIC_SUPABASE_URL',
  'NEXT_PUBLIC_SUPABASE_ANON_KEY',
  'NEXT_PUBLIC_APP_URL',
] as const;

/** Variáveis que os scripts de desenvolvimento também precisam. */
const DEV_VARS = [...BUILD_VARS, 'DATABASE_URL'] as const;

type Problem = { what: string; detail: string };

function checkNodeVersion(): Problem | null {
  const parts = process.versions.node.split('.').map((n) => Number.parseInt(n, 10));
  const major = parts[0] ?? 0;
  const minor = parts[1] ?? 0;

  const tooOld = major < MIN_NODE_MAJOR || (major === MIN_NODE_MAJOR && minor < MIN_NODE_MINOR);

  if (!tooOld) return null;

  return {
    what: 'Node',
    detail:
      `Node ${process.versions.node} e antigo demais. ` +
      `O projeto exige Node ${MIN_NODE_MAJOR}.${MIN_NODE_MINOR} ou superior: ` +
      'o @supabase/realtime-js precisa do WebSocket global, que so existe ' +
      'a partir dessa versao. Sem ele, criar um cliente Supabase lanca ' +
      '"Node.js detected but native WebSocket not found." e o app inteiro quebra.',
  };
}

function checkRequiredVars(env: Record<string, string>, keys: readonly string[]): Problem[] {
  const problems: Problem[] = [];

  for (const key of keys) {
    const value = env[key];
    if (typeof value !== 'string' || value.trim() === '') {
      problems.push({
        what: key,
        detail: 'ausente no ambiente (.env.local, .env ou variavel de ambiente)',
      });
    }
  }

  return problems;
}

/** O gateway local responde? Só faz sentido conferir se é ele o alvo. */
async function checkGateway(url: string): Promise<Problem | null> {
  const isLocal = url.includes('127.0.0.1') || url.includes('localhost');
  if (!isLocal) return null;

  try {
    const response = await fetch(`${url}/health`, { signal: AbortSignal.timeout(3000) });
    if (response.ok) return null;
    return {
      what: 'gateway local',
      detail: `respondeu ${response.status} em ${url}/health — o app vai falhar ao falar com ele`,
    };
  } catch {
    return {
      what: 'gateway local',
      detail: `nao responde em ${url}/health — rode "npm run dev:gateway" em outro terminal`,
    };
  }
}

async function main(): Promise<void> {
  const env = loadEnv();
  const buildMode = process.argv.includes('--build');
  const problems: Problem[] = [];
  const warnings: Problem[] = [];

  const node = checkNodeVersion();
  if (node) problems.push(node);

  problems.push(...checkRequiredVars(env, buildMode ? BUILD_VARS : DEV_VARS));

  // O gateway é um aviso, não um erro: pode ser que o alvo seja o Supabase
  // hospedado, ou que o gateway ainda não tenha subido. Os dois casos
  // falham de um jeito mais claro do que este script.
  if (!buildMode) {
    const gateway = await checkGateway(env.NEXT_PUBLIC_SUPABASE_URL ?? '');
    if (gateway) warnings.push(gateway);
  }

  console.log(`Node ${process.versions.node}`);

  if (warnings.length > 0) {
    console.warn('\nAvisos:\n');
    for (const warning of warnings) {
      console.warn(`  ${warning.what}: ${warning.detail}`);
    }
    console.warn('');
  }

  if (problems.length === 0) {
    console.log(buildMode ? 'Configuracao do build ok.' : 'Ambiente pronto.');
    return;
  }

  console.error('\nProblemas encontrados:\n');
  for (const problem of problems) {
    console.error(`  ${problem.what}: ${problem.detail}`);
  }
  console.error('');

  if (buildMode) {
    console.error(
      'O build nao pode continuar sem essas variaveis: elas sao embutidas no ' +
        'bundle, e um bundle sem elas sobe um aplicativo que devolve 500 em ' +
        'toda requisicao — sem dizer o que falta.',
    );
    console.error('');
  }

  process.exitCode = 1;
}

main().catch((error: unknown) => {
  console.error('Erro:', error);
  process.exitCode = 1;
});
