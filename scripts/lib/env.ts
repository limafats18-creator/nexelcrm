/**
 * Carregamento de variáveis de ambiente para os scripts (Node).
 *
 * Lê `.env.local` (padrão do Next.js) e `.env` como fallback.
 *
 * Precedência, do mais forte para o mais fraco:
 *   1. `process.env` — o ambiente real do processo;
 *   2. `.env.local`;
 *   3. `.env`.
 *
 * O ambiente real vence os arquivos, como no Next.js: uma variável já
 * exportada no shell não é sobrescrita por um arquivo. Isso não é
 * detalhe — é o que permite ao CI (que configura o Postgres por variável
 * de ambiente, sem `.env.local` no repositório) apontar para o banco
 * certo. Sem essa precedência, os scripts cairiam no default local e
 * tentariam conectar na porta errada.
 *
 * NUNCA imprime valores de segredo — apenas a presença (boolean).
 */

import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';

function parseEnvFile(filePath: string): Record<string, string> {
  if (!existsSync(filePath)) return {};
  const content = readFileSync(filePath, 'utf8');
  const out: Record<string, string> = {};

  for (const rawLine of content.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (line === '' || line.startsWith('#')) continue;

    const eq = line.indexOf('=');
    if (eq === -1) continue;

    const key = line.slice(0, eq).trim();
    let value = line.slice(eq + 1).trim();

    // Remove aspas envolventes, se houver.
    if (
      (value.startsWith('"') && value.endsWith('"')) ||
      (value.startsWith("'") && value.endsWith("'"))
    ) {
      value = value.slice(1, -1);
    }

    out[key] = value;
  }
  return out;
}

/** Variáveis do ambiente real — sem as `undefined` que o Node pode expor. */
function processEnv(): Record<string, string> {
  const out: Record<string, string> = {};
  for (const [key, value] of Object.entries(process.env)) {
    if (typeof value === 'string') out[key] = value;
  }
  return out;
}

/**
 * Mescla as fontes de configuração.
 *
 * Exposta e pura de propósito: é o ponto onde a precedência mora, e
 * precedência é o tipo de coisa que volta a quebrar em silêncio quando
 * alguém reorganiza o código. O teste trava a ordem.
 */
export function mergeEnv(
  fromDefault: Record<string, string>,
  fromLocal: Record<string, string>,
  realEnv: Record<string, string>,
): Record<string, string> {
  return { ...fromDefault, ...fromLocal, ...realEnv };
}

export type Env = Record<string, string> & { DATABASE_URL: string };

let cached: Env | null = null;

export function loadEnv(): Env {
  if (cached) return cached;

  const cwd = process.cwd();
  const fromLocal = parseEnvFile(path.join(cwd, '.env.local'));
  const fromDefault = parseEnvFile(path.join(cwd, '.env'));

  const merged: Record<string, string> = mergeEnv(fromDefault, fromLocal, processEnv());

  // Defaults do stack local portátil (docs/08-ambiente-de-desenvolvimento.md).
  const pgPort = merged.LOCAL_PG_PORT ?? '5433';
  const pgUser = merged.LOCAL_PG_USER ?? 'postgres';
  const pgPassword = merged.LOCAL_PG_PASSWORD ?? 'nexel_local_dev';
  const pgDb = merged.LOCAL_PG_DB ?? 'nexel';

  merged.DATABASE_URL ??=
    `postgresql://${pgUser}:${pgPassword}@127.0.0.1:${pgPort}/${pgDb}`;

  cached = merged as Env;
  return cached;
}

/** Verifica se uma variável existe, sem revelar o valor. */
export function hasEnv(key: string): boolean {
  const value = loadEnv()[key];
  return typeof value === 'string' && value.trim() !== '';
}
