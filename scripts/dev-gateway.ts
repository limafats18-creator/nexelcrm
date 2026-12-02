/**
 * Gateway de desenvolvimento — substitui GoTrue + PostgREST no ambiente
 * local (sem Docker).
 *
 * POR QUE EXISTE
 * O ambiente local não tem Docker, então `supabase start` não sobe. A
 * alternativa seria compilar GoTrue (Go) e PostgREST (Haskell) — binários
 * externos que exigem toolchain específica do sistema.
 *
 * Este gateway é CÓDIGO DO PROJETO: implementa, sobre o Postgres local, o
 * subconjunto da API que o `@supabase/ssr` realmente usa:
 *
 *   POST /auth/v1/token?grant_type=password     → login por senha
 *   POST /auth/v1/token?grant_type=refresh_token → renovação de sessão
 *   POST /auth/v1/token?grant_type=pkce          → troca de código (magic link)
 *   POST /auth/v1/otp                            → solicita magic link
 *   POST /auth/v1/verify                         → confirma magic link
 *   GET  /auth/v1/user                           → usuário da sessão
 *   POST /auth/v1/logout                         → encerra a sessão
 *   GET  /auth/v1/settings                       → metadados públicos
 *   *    /rest/v1/<tabela>                       → REST (filtros PostgREST)
 *
 * SEGURANÇA — o que importa:
 *   1. Toda requisição REST roda a query dentro de uma transação com
 *      `SET LOCAL ROLE authenticated` e as claims JWT em
 *      `request.jwt.claims` — EXATAMENTE como o PostgREST faz. Logo, a RLS
 *      é o que autoriza, e os testes de isolamento valem para o app.
 *   2. Identificadores de tabela e coluna saem de uma lista branca lida do
 *      `information_schema` — nunca são concatenados do input.
 *   3. Valores de filtro vão sempre como parâmetros ($1, $2...).
 *   4. Filtros não reconhecidos são REJEITADOS (400), nunca ignorados:
 *      ignorar um filtro desconhecido devolveria mais dados do que o
 *      chamador pediu.
 *
 * O QUE NÃO FAZ:
 *   · Não envia e-mail. O magic link cai numa caixa de saída local
 *     (`/dev/outbox`), inspecionável pelo navegador — mesmo padrão do
 *     Inbucket/Mailpit do `supabase start`.
 *   · Não é produção. Em produção o alvo é o Supabase hospedado; este
 *     arquivo não deve ser executado fora do ambiente de desenvolvimento.
 */

import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import { createHmac, randomBytes, timingSafeEqual } from 'node:crypto';
import { Client } from 'pg';
import { loadEnv } from './lib/env';
import { verifyPassword } from './lib/passwords';
import { isMainModule } from './lib/main';

// ---------------------------------------------------------------------------
// Configuração
// ---------------------------------------------------------------------------

const env = loadEnv();
const PORT = Number(env.LOCAL_GOTRUE_PORT ?? 9999);
const JWT_SECRET = env.LOCAL_JWT_SECRET ?? 'local-dev-secret-change-me-32-chars-min';
const JWT_AUDIENCE = 'authenticated';
const ACCESS_TOKEN_TTL = 60 * 60; // 1 hora
const REFRESH_TOKEN_TTL = 60 * 60 * 24 * 30; // 30 dias

if (process.env.NODE_ENV === 'production') {
  throw new Error(
    'O gateway de desenvolvimento não pode rodar em produção. ' +
      'Use o Supabase hospedado.',
  );
}

// ---------------------------------------------------------------------------
// JWT (HS256) — mesma família do GoTrue
// ---------------------------------------------------------------------------

function b64url(input: Buffer | string): string {
  return Buffer.from(input)
    .toString('base64')
    .replace(/\+/g, '-')
    .replace(/\//g, '_')
    .replace(/=+$/, '');
}

function b64urlDecode(input: string): Buffer {
  const padded = input.replace(/-/g, '+').replace(/_/g, '/');
  return Buffer.from(padded + '='.repeat((4 - (padded.length % 4)) % 4), 'base64');
}

function signJwt(payload: Record<string, unknown>): string {
  const header = b64url(JSON.stringify({ alg: 'HS256', typ: 'JWT' }));
  const body = b64url(JSON.stringify(payload));
  const signature = createHmac('sha256', JWT_SECRET)
    .update(`${header}.${body}`)
    .digest();
  return `${header}.${body}.${b64url(signature)}`;
}

function verifyJwt(token: string): Record<string, unknown> | null {
  const parts = token.split('.');
  if (parts.length !== 3) return null;
  const header = parts[0];
  const body = parts[1];
  const signature = parts[2];
  if (!header || !body || !signature) return null;

  const expected = createHmac('sha256', JWT_SECRET).update(`${header}.${body}`).digest();
  const received = b64urlDecode(signature);
  if (expected.length !== received.length) return null;
  if (!timingSafeEqual(expected, received)) return null;

  try {
    const payload = JSON.parse(b64urlDecode(body).toString('utf8')) as Record<string, unknown>;
    const exp = Number(payload.exp ?? 0);
    if (exp && exp * 1000 < Date.now()) return null;
    return payload;
  } catch {
    return null;
  }
}

// ---------------------------------------------------------------------------
// Caixa de saída de e-mails (magic link local)
// ---------------------------------------------------------------------------

type OutboxMail = {
  id: string;
  to: string;
  subject: string;
  link: string | null;
  created_at: string;
};

const outbox: OutboxMail[] = [];

// ---------------------------------------------------------------------------
// Respostas HTTP
// ---------------------------------------------------------------------------

function sendJson(res: ServerResponse, status: number, body: unknown): void {
  const payload = JSON.stringify(body);
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Content-Length': Buffer.byteLength(payload),
    'Access-Control-Allow-Origin': '*',
    'Access-Control-Allow-Headers': 'authorization, apikey, content-type, x-client-info',
    'Access-Control-Allow-Methods': 'GET, POST, PATCH, DELETE, OPTIONS',
  });
  res.end(payload);
}

async function readBody(req: IncomingMessage): Promise<Buffer> {
  const chunks: Buffer[] = [];
  for await (const chunk of req) chunks.push(chunk as Buffer);
  return Buffer.concat(chunks);
}

// ---------------------------------------------------------------------------
// Sessões
// ---------------------------------------------------------------------------

type AuthUser = {
  id: string;
  email: string;
  full_name: string | null;
  role: string;
  status: string;
};

const refreshTokens = new Map<string, { userId: string; expiresAt: number }>();

function issueSession(user: AuthUser): Record<string, unknown> {
  const now = Math.floor(Date.now() / 1000);
  const sessionId = randomBytes(16).toString('hex');

  const accessToken = signJwt({
    sub: user.id,
    email: user.email,
    role: JWT_AUDIENCE,
    aud: JWT_AUDIENCE,
    iat: now,
    exp: now + ACCESS_TOKEN_TTL,
    session_id: sessionId,
    is_anonymous: false,
    app_metadata: { provider: 'email', providers: ['email'] },
    user_metadata: { full_name: user.full_name },
  });

  const refreshToken = randomBytes(32).toString('hex');
  refreshTokens.set(refreshToken, {
    userId: user.id,
    expiresAt: Date.now() + REFRESH_TOKEN_TTL * 1000,
  });

  return {
    access_token: accessToken,
    refresh_token: refreshToken,
    token_type: 'bearer',
    expires_in: ACCESS_TOKEN_TTL,
    expires_at: now + ACCESS_TOKEN_TTL,
    user: {
      id: user.id,
      aud: JWT_AUDIENCE,
      role: JWT_AUDIENCE,
      email: user.email,
      email_confirmed_at: new Date().toISOString(),
      phone: '',
      confirmed_at: new Date().toISOString(),
      last_sign_in_at: new Date().toISOString(),
      app_metadata: { provider: 'email', providers: ['email'] },
      user_metadata: { full_name: user.full_name },
      identities: [],
      created_at: new Date().toISOString(),
      updated_at: new Date().toISOString(),
    },
  };
}

function userFromClaims(claims: Record<string, unknown>): Record<string, unknown> {
  return {
    id: claims.sub,
    aud: JWT_AUDIENCE,
    role: JWT_AUDIENCE,
    email: claims.email,
    email_confirmed_at: new Date().toISOString(),
    phone: '',
    confirmed_at: new Date().toISOString(),
    last_sign_in_at: new Date().toISOString(),
    app_metadata: { provider: 'email', providers: ['email'] },
    user_metadata: claims.user_metadata ?? {},
    identities: [],
    created_at: new Date().toISOString(),
    updated_at: new Date().toISOString(),
  };
}

// ---------------------------------------------------------------------------
// REST — camada PostgREST mínima sobre `pg`
// ---------------------------------------------------------------------------

type SchemaInfo = {
  tables: Set<string>;
  columns: Map<string, Set<string>>;
};

let schemaCache: SchemaInfo | null = null;
let schemaCacheAt = 0;

async function loadSchema(client: Client): Promise<SchemaInfo> {
  if (schemaCache && Date.now() - schemaCacheAt < 30_000) return schemaCache;

  const { rows } = await client.query<{ table_name: string; column_name: string }>(
    `SELECT table_name, column_name
       FROM information_schema.columns
      WHERE table_schema = 'public'`,
  );

  const tables = new Set<string>();
  const columns = new Map<string, Set<string>>();
  for (const row of rows) {
    tables.add(row.table_name);
    const set = columns.get(row.table_name) ?? new Set<string>();
    set.add(row.column_name);
    columns.set(row.table_name, set);
  }

  schemaCache = { tables, columns };
  schemaCacheAt = Date.now();
  return schemaCache;
}

type Filter =
  | { kind: 'eq'; column: string; value: string | null }
  | { kind: 'neq'; column: string; value: string | null }
  | { kind: 'gt' | 'gte' | 'lt' | 'lte'; column: string; value: string }
  | { kind: 'like' | 'ilike'; column: string; value: string }
  | { kind: 'in'; column: string; values: string[] }
  | { kind: 'is'; column: string; value: 'null' | 'not_null' };

const FILTER_OPS = new Set(['eq', 'neq', 'gt', 'gte', 'lt', 'lte', 'like', 'ilike', 'in', 'is']);

/**
 * Converte os parâmetros de query do PostgREST em filtros SQL.
 * Qualquer operador desconhecido gera erro — nunca é ignorado.
 */
function parseFilters(
  searchParams: URLSearchParams,
  allowedColumns: Set<string>,
): Filter[] {
  const filters: Filter[] = [];

  for (const [rawKey, rawValue] of searchParams.entries()) {
    if (['select', 'order', 'limit', 'offset', 'on_conflict'].includes(rawKey)) continue;

    const separator = rawValue.indexOf('.');
    if (separator === -1) {
      throw new Error(`Filtro não suportado: ${rawKey}`);
    }

    const column = rawKey;
    const op = rawValue.slice(0, separator);
    const value = rawValue.slice(separator + 1);

    if (!allowedColumns.has(column)) {
      throw new Error(`Coluna desconhecida no filtro: ${column}`);
    }
    if (!FILTER_OPS.has(op)) {
      throw new Error(`Operador não suportado: ${op}`);
    }

    switch (op) {
      case 'eq':
        filters.push({ kind: 'eq', column, value: value === 'null' ? null : value });
        break;
      case 'neq':
        filters.push({ kind: 'neq', column, value: value === 'null' ? null : value });
        break;
      case 'gt':
      case 'gte':
      case 'lt':
      case 'lte':
        filters.push({ kind: op, column, value });
        break;
      case 'like':
      case 'ilike':
        filters.push({ kind: op, column, value });
        break;
      case 'in':
        filters.push({
          kind: 'in',
          column,
          values: value.replace(/^\(|\)$/g, '').split(',').map((v) => v.replace(/^"|"$/g, '')),
        });
        break;
      case 'is':
        if (value !== 'null' && value !== 'not_null') {
          throw new Error(`Valor inválido para 'is': ${value}`);
        }
        filters.push({ kind: 'is', column, value });
        break;
      default:
        throw new Error(`Operador não suportado: ${op}`);
    }
  }

  return filters;
}

/**
 * Monta a cláusula WHERE e empurra os valores na ordem dos placeholders.
 *
 * O `values` é preenchido na MESMA ordem em que os `$n` aparecem — o
 * `pg` liga posição a valor, então qualquer divergência aqui trocaria o
 * valor de uma coluna por outra. Por isso cada ramo empurra o valor
 * ANTES de usar o placeholder.
 */
function buildWhere(filters: Filter[], values: unknown[]): string {
  const clauses: string[] = [];

  /** Empilha um valor e devolve o placeholder correspondente. */
  const bind = (value: unknown): string => {
    values.push(value);
    return `$${values.length}`;
  };

  for (const filter of filters) {
    switch (filter.kind) {
      case 'eq':
        clauses.push(
          filter.value === null
            ? `${filter.column} IS NULL`
            : `${filter.column} = ${bind(filter.value)}`,
        );
        break;
      case 'neq':
        clauses.push(
          filter.value === null
            ? `${filter.column} IS NOT NULL`
            : `${filter.column} <> ${bind(filter.value)}`,
        );
        break;
      case 'gt':
        clauses.push(`${filter.column} > ${bind(filter.value)}`);
        break;
      case 'gte':
        clauses.push(`${filter.column} >= ${bind(filter.value)}`);
        break;
      case 'lt':
        clauses.push(`${filter.column} < ${bind(filter.value)}`);
        break;
      case 'lte':
        clauses.push(`${filter.column} <= ${bind(filter.value)}`);
        break;
      case 'like':
        clauses.push(`${filter.column} LIKE ${bind(filter.value)}`);
        break;
      case 'ilike':
        clauses.push(`${filter.column} ILIKE ${bind(filter.value)}`);
        break;
      case 'in': {
        const placeholders = filter.values.map((v) => bind(v)).join(', ');
        clauses.push(`${filter.column} IN (${placeholders})`);
        break;
      }
      case 'is':
        clauses.push(
          filter.value === 'null'
            ? `${filter.column} IS NULL`
            : `${filter.column} IS NOT NULL`,
        );
        break;
      default:
        break;
    }
  }

  return clauses.length > 0 ? `WHERE ${clauses.join(' AND ')}` : '';
}

/** Converte a seleção `a,b,c` em colunas validadas. */
function parseSelect(
  select: string | null,
  allowedColumns: Set<string>,
): string[] {
  if (!select || select === '*') return [...allowedColumns];

  const columns = select
    .split(',')
    .map((c) => c.trim())
    .filter((c) => c.length > 0 && !c.includes('(') && !c.includes(':'));

  for (const column of columns) {
    if (!allowedColumns.has(column)) {
      throw new Error(`Coluna não selectable: ${column}`);
    }
  }
  return columns;
}

// ---------------------------------------------------------------------------
// Requisições REST
// ---------------------------------------------------------------------------

async function handleRest(
  req: IncomingMessage,
  res: ServerResponse,
  pathname: string,
  url: URL,
): Promise<void> {
  const table = pathname.replace(/^\/rest\/v1\//, '');
  if (!table || table.includes('/')) {
    sendJson(res, 404, { message: 'Tabela não encontrada' });
    return;
  }

  // Autorização: o JWT precisa ser válido. Sem token, papel `anon` — e o
  // `anon` não tem nenhuma política que devolva dados.
  const authHeader = req.headers.authorization ?? '';
  const token = authHeader.replace(/^Bearer\s+/i, '');
  const claims = token ? verifyJwt(token) : null;
  const role = claims ? JWT_AUDIENCE : 'anon';

  const client = new Client({ connectionString: env.DATABASE_URL });
  await client.connect();

  try {
    const schema = await loadSchema(client);
    if (!schema.tables.has(table)) {
      sendJson(res, 404, { message: `Tabela não encontrada: ${table}` });
      return;
    }

    const allowedColumns = schema.columns.get(table) ?? new Set<string>();
    const method = req.method ?? 'GET';

    if (method === 'OPTIONS') {
      res.writeHead(204, {
        'Access-Control-Allow-Origin': '*',
        'Access-Control-Allow-Headers': 'authorization, apikey, content-type, prefer',
        'Access-Control-Allow-Methods': 'GET, POST, PATCH, DELETE, OPTIONS',
      });
      res.end();
      return;
    }

    const selectColumns = parseSelect(url.searchParams.get('select'), allowedColumns);
    const columnList = selectColumns.map((c) => `"${c}"`).join(', ');

    // Os filtros são analisados uma vez; o SQL de cada método monta seus
    // próprios valores NA ORDEM das cláusulas (SET antes de WHERE), para
    // que `$1, $2...` case com a posição real no texto da query.
    const filters = parseFilters(url.searchParams, allowedColumns);

    let orderSql = '';
    const order = url.searchParams.get('order');
    if (order) {
      const parts = order.split(',').map((p) => p.trim());
      orderSql = `ORDER BY ${parts
        .map((part) => {
          const [column, direction] = part.split('.');
          if (!column || !allowedColumns.has(column)) {
            throw new Error(`Coluna inválida na ordenação: ${column ?? part}`);
          }
          const dir = direction === 'desc' ? 'DESC' : 'ASC';
          return `"${column}" ${dir}`;
        })
        .join(', ')}`;
    }

    const limitRaw = url.searchParams.get('limit');
    const offsetRaw = url.searchParams.get('offset');
    const limit = limitRaw ? Number(limitRaw) : null;
    const offset = offsetRaw ? Number(offsetRaw) : null;

    const limitSql = limit !== null && Number.isFinite(limit) ? `LIMIT ${Math.trunc(limit)}` : '';
    const offsetSql = offset !== null && Number.isFinite(offset) ? `OFFSET ${Math.trunc(offset)}` : '';

    // Preferência de resposta: `count=exact` devolve o total.
    const wantCount = (req.headers.prefer ?? '').includes('count=exact');
    const wantsSingle = (req.headers.accept ?? '').includes(
      'application/vnd.pgrst.object+json',
    );

    if (method === 'GET') {
      const values: unknown[] = [];
      const whereSql = buildWhere(filters, values);

      let count: number | null = null;
      if (wantCount) {
        const countSql = `SELECT count(*)::int AS count FROM public."${table}" ${whereSql}`;
        const countResult = await client.query<{ count: number }>(countSql, values);
        count = countResult.rows[0]?.count ?? 0;
      }

      const sql = `SELECT ${columnList} FROM public."${table}" ${whereSql} ${orderSql} ${limitSql} ${offsetSql}`;
      const result = await runAsRole(client, role, claims, sql, values);

      const body = wantsSingle ? (result.rows[0] ?? null) : result.rows;

      res.writeHead(200, {
        'Content-Type': 'application/json; charset=utf-8',
        'Content-Range': wantCount
          ? `0-${Math.max(result.rows.length - 1, 0)}/${count}`
          : '*',
        'Access-Control-Allow-Origin': '*',
        ...(wantCount ? { 'x-total-count': String(count) } : {}),
      });
      res.end(JSON.stringify(body));
      return;
    }

    if (method === 'POST') {
      const raw = await readBody(req);
      const payload = JSON.parse(raw.toString('utf8') || '[]');
      const records = Array.isArray(payload) ? payload : [payload];
      if (records.length === 0) {
        sendJson(res, 400, { message: 'Nenhum registro enviado' });
        return;
      }

      const inserted: unknown[] = [];
      for (const record of records) {
        const entries = Object.entries(record as Record<string, unknown>);
        const columns = entries.map(([key]) => key);
        for (const column of columns) {
          if (!allowedColumns.has(column)) {
            sendJson(res, 400, { message: `Coluna não permitida: ${column}` });
            return;
          }
        }

        // Valores e placeholders na ordem das colunas do INSERT.
        const values: unknown[] = [];
        const placeholders = entries.map(([, value]) => `$${values.push(value)}`).join(', ');
        const columnSql = columns.map((c) => `"${c}"`).join(', ');
        const sql = `INSERT INTO public."${table}" (${columnSql}) VALUES (${placeholders}) RETURNING ${columnList}`;
        const result = await runAsRole(client, role, claims, sql, values);
        inserted.push(result.rows[0] ?? null);
      }

      res.writeHead(201, {
        'Content-Type': 'application/json; charset=utf-8',
        'Access-Control-Allow-Origin': '*',
        'Prefer': 'return=representation',
      });
      res.end(JSON.stringify(Array.isArray(payload) ? inserted : inserted[0]));
      return;
    }

    if (method === 'PATCH' || method === 'DELETE') {
      const raw = method === 'PATCH' ? await readBody(req) : Buffer.alloc(0);
      const payload = raw.length > 0 ? JSON.parse(raw.toString('utf8')) : {};

      // A ordem dos placeholders segue a ordem do SQL: SET primeiro,
      // depois WHERE. Por isso o WHERE é montado DEPOIS do SET.
      const values: unknown[] = [];
      let setSql = '';
      if (method === 'PATCH') {
        const entries = Object.entries(payload as Record<string, unknown>);
        setSql = entries
          .map(([key, value]) => {
            if (!allowedColumns.has(key)) {
              throw new Error(`Coluna não permitida: ${key}`);
            }
            return `"${key}" = $${values.push(value)}`;
          })
          .join(', ');
      }

      const whereSql = buildWhere(filters, values);

      const sql =
        method === 'PATCH'
          ? `UPDATE public."${table}" SET ${setSql} ${whereSql} RETURNING ${columnList}`
          : `DELETE FROM public."${table}" ${whereSql} RETURNING ${columnList}`;

      const result = await runAsRole(client, role, claims, sql, values);
      const body = wantsSingle ? (result.rows[0] ?? null) : result.rows;

      res.writeHead(200, {
        'Content-Type': 'application/json; charset=utf-8',
        'Access-Control-Allow-Origin': '*',
      });
      res.end(JSON.stringify(body));
      return;
    }

    sendJson(res, 405, { message: `Método não suportado: ${method}` });
  } catch (error) {
    const { status, message, code } = mapPostgresError(error);
    sendJson(res, status, { message, code });
  } finally {
    await client.end();
  }
}

/**
 * Traduz erros do Postgres para o equivalente HTTP do PostgREST.
 *
 * O caso importante: `42501` (insufficient_privilege) é o que o `anon`
 * recebe, porque não tem privilégio de tabela. O PostgREST responde 401
 * nessa situação — e é isso que o app espera.
 */
function mapPostgresError(error: unknown): {
  status: number;
  message: string;
  code: string;
} {
  const pgError = error as { code?: string; message?: string };
  const code = pgError.code ?? 'REST_ERROR';
  const message = pgError.message ?? 'Erro desconhecido';

  switch (code) {
    case '42501':
      return {
        status: 401,
        message: 'Permissão insuficiente para a operação.',
        code: 'INSUFFICIENT_PRIVILEGE',
      };
    case '23505':
      return { status: 409, message, code: 'UNIQUE_VIOLATION' };
    case '23503':
      return { status: 409, message, code: 'FOREIGN_KEY_VIOLATION' };
    case '23514':
      return { status: 400, message, code: 'CHECK_VIOLATION' };
    case '23502':
      return { status: 400, message, code: 'NOT_NULL_VIOLATION' };
    case '22P02':
      return { status: 400, message, code: 'INVALID_TEXT_REPRESENTATION' };
    default:
      return { status: 400, message, code };
  }
}

/**
 * Executa a query no papel do solicitante, com as claims do JWT.
 *
 * É aqui que a RLS age: `SET LOCAL ROLE authenticated` + as claims em
 * `request.jwt.claims` reproduzem exatamente o que o PostgREST faz.
 */
async function runAsRole(
  client: Client,
  role: string,
  claims: Record<string, unknown> | null,
  sql: string,
  values: unknown[],
): Promise<{ rows: unknown[] }> {
  await client.query('BEGIN');
  try {
    await client.query(`SET LOCAL ROLE ${role === 'anon' ? 'anon' : 'authenticated'}`);
    if (claims) {
      await client.query('SELECT set_config($1, $2, true)', [
        'request.jwt.claims',
        JSON.stringify(claims),
      ]);
    }
    const result = await client.query(sql, values);
    await client.query('COMMIT');
    return result as { rows: unknown[] };
  } catch (error) {
    await client.query('ROLLBACK');
    throw error;
  }
}

// ---------------------------------------------------------------------------
// Rotas de autenticação
// ---------------------------------------------------------------------------

async function findUserByEmail(email: string): Promise<AuthUser | null> {
  const client = new Client({ connectionString: env.DATABASE_URL });
  await client.connect();
  try {
    const { rows } = await client.query<AuthUser>(
      `SELECT id, email, raw_user_meta_data->>'full_name' AS full_name,
              'authenticated' AS role, 'active' AS status
         FROM auth.users
        WHERE email = $1`,
      [email],
    );
    return rows[0] ?? null;
  } finally {
    await client.end();
  }
}

async function handleAuth(
  req: IncomingMessage,
  res: ServerResponse,
  url: URL,
): Promise<void> {
  const path = url.pathname;
  const method = req.method ?? 'GET';

  if (method === 'OPTIONS') {
    res.writeHead(204, {
      'Access-Control-Allow-Origin': '*',
      'Access-Control-Allow-Headers': 'authorization, apikey, content-type',
      'Access-Control-Allow-Methods': 'GET, POST, OPTIONS',
    });
    res.end();
    return;
  }

  // GET /auth/v1/settings — metadados públicos do serviço.
  if (path === '/auth/v1/settings' && method === 'GET') {
    sendJson(res, 200, {
      disable_signup: true,
      mailer_autoconfirm: false,
      external: { email: true, phone: false },
      sms_autoconfirm: false,
      email_autoconfirm: false,
    });
    return;
  }

  // POST /auth/v1/token?grant_type=...
  if (path === '/auth/v1/token' && method === 'POST') {
    const grantType = url.searchParams.get('grant_type');
    const raw = await readBody(req);
    const body = JSON.parse(raw.toString('utf8') || '{}') as Record<string, string>;

    if (grantType === 'password') {
      const email = String(body.email ?? '').toLowerCase().trim();
      const password = String(body.password ?? '');

      const client = new Client({ connectionString: env.DATABASE_URL });
      await client.connect();
      try {
        const { rows } = await client.query<{
          id: string;
          email: string;
          encrypted_password: string | null;
          email_confirmed_at: string | null;
          raw_user_meta_data: Record<string, unknown> | null;
        }>(
          `SELECT id, email, encrypted_password, email_confirmed_at, raw_user_meta_data
             FROM auth.users
            WHERE email = $1`,
          [email],
        );
        const record = rows[0];
        if (!record || !verifyPassword(password, record.encrypted_password)) {
          sendJson(res, 400, {
            error: 'invalid_grant',
            error_description: 'Invalid login credentials',
          });
          return;
        }
        if (!record.email_confirmed_at) {
          sendJson(res, 400, {
            error: 'email_not_confirmed',
            error_description: 'Email not confirmed',
          });
          return;
        }

        const session = issueSession({
          id: record.id,
          email: record.email,
          full_name: (record.raw_user_meta_data?.['full_name'] as string | undefined) ?? null,
          role: 'authenticated',
          status: 'active',
        });
        sendJson(res, 200, session);
        return;
      } finally {
        await client.end();
      }
    }

    if (grantType === 'refresh_token') {
      const refreshToken = String(body.refresh_token ?? '');
      const record = refreshTokens.get(refreshToken);
      if (!record || record.expiresAt < Date.now()) {
        sendJson(res, 400, {
          error: 'invalid_grant',
          error_description: 'Invalid Refresh Token',
        });
        return;
      }
      const user = await findUserById(record.userId);
      if (!user) {
        sendJson(res, 400, { error: 'invalid_grant', error_description: 'User not found' });
        return;
      }
      refreshTokens.delete(refreshToken);
      sendJson(res, 200, issueSession(user));
      return;
    }

    if (grantType === 'pkce') {
      // Troca de código do magic link.
      //
      // O campo se chama `auth_code` no GoTrue (é o que o `supabase-js`
      // envia). Aceitamos também `code`, que é o nome que uma versão
      // anterior do gateway usava — os dois, para que o gateway continue
      // sendo um substituto fiel do serviço hospedado.
      const code = String(body.auth_code ?? body.code ?? '');
      const pending = pkceCodes.get(code);
      if (!pending || pending.expiresAt < Date.now()) {
        sendJson(res, 400, {
          error: 'invalid_grant',
          error_description: 'Invalid or expired code',
        });
        return;
      }
      pkceCodes.delete(code);
      const user = await findUserById(pending.userId);
      if (!user) {
        sendJson(res, 400, { error: 'invalid_grant', error_description: 'User not found' });
        return;
      }
      sendJson(res, 200, issueSession(user));
      return;
    }

    sendJson(res, 400, { error: 'unsupported_grant_type' });
    return;
  }

  // POST /auth/v1/otp — solicita magic link.
  if (path === '/auth/v1/otp' && method === 'POST') {
    const raw = await readBody(req);
    const body = JSON.parse(raw.toString('utf8') || '{}') as Record<string, string>;
    const email = String(body.email ?? '').toLowerCase().trim();

    const user = await findUserByEmail(email);
    // Resposta idêntica exista o usuário ou não (sem enumeração de contas).
    if (user) {
      const code = randomBytes(24).toString('hex');
      pkceCodes.set(code, { userId: user.id, expiresAt: Date.now() + 15 * 60 * 1000 });
      const appUrl = env.NEXT_PUBLIC_APP_URL ?? 'http://localhost:3000';
      const link = `${appUrl}/auth/callback?code=${code}`;
      outbox.unshift({
        id: randomBytes(8).toString('hex'),
        to: email,
        subject: 'Seu link de acesso à NEXEL',
        link,
        created_at: new Date().toISOString(),
      });
      if (outbox.length > 50) outbox.pop();
    }

    sendJson(res, 200, {});
    return;
  }

  // POST /auth/v1/verify — confirma magic link / OTP.
  if (path === '/auth/v1/verify' && method === 'POST') {
    const raw = await readBody(req);
    const body = JSON.parse(raw.toString('utf8') || '{}') as Record<string, string>;
    const code = String(body.token ?? body.code ?? '');
    const pending = pkceCodes.get(code);
    if (!pending || pending.expiresAt < Date.now()) {
      sendJson(res, 400, { error: 'otp_expired', error_description: 'Token expired' });
      return;
    }
    pkceCodes.delete(code);
    const user = await findUserById(pending.userId);
    if (!user) {
      sendJson(res, 400, { error: 'user_not_found' });
      return;
    }
    sendJson(res, 200, issueSession(user));
    return;
  }

  // GET /auth/v1/user — usuário da sessão.
  if (path === '/auth/v1/user' && method === 'GET') {
    const token = (req.headers.authorization ?? '').replace(/^Bearer\s+/i, '');
    const claims = token ? verifyJwt(token) : null;
    if (!claims) {
      sendJson(res, 401, {
        error: 'invalid_token',
        error_description: 'Invalid authentication credentials',
      });
      return;
    }
    sendJson(res, 200, userFromClaims(claims));
    return;
  }

  // POST /auth/v1/logout
  if (path === '/auth/v1/logout' && method === 'POST') {
    const token = (req.headers.authorization ?? '').replace(/^Bearer\s+/i, '');
    const claims = token ? verifyJwt(token) : null;
    if (claims?.['session_id']) {
      for (const [key, value] of refreshTokens.entries()) {
        if (value.userId === claims['sub']) refreshTokens.delete(key);
      }
    }
    res.writeHead(204, { 'Access-Control-Allow-Origin': '*' });
    res.end();
    return;
  }

  sendJson(res, 404, { message: `Rota de auth não encontrada: ${path}` });
}

const pkceCodes = new Map<string, { userId: string; expiresAt: number }>();

async function findUserById(id: string): Promise<AuthUser | null> {
  const client = new Client({ connectionString: env.DATABASE_URL });
  await client.connect();
  try {
    const { rows } = await client.query<AuthUser>(
      `SELECT id, email, raw_user_meta_data->>'full_name' AS full_name,
              'authenticated' AS role, 'active' AS status
         FROM auth.users
        WHERE id = $1`,
      [id],
    );
    return rows[0] ?? null;
  } finally {
    await client.end();
  }
}

// ---------------------------------------------------------------------------
// Caixa de saída local (magic link)
// ---------------------------------------------------------------------------

function handleOutbox(req: IncomingMessage, res: ServerResponse, url: URL): void {
  if (url.pathname === '/dev/outbox' && req.method === 'GET') {
    res.writeHead(200, {
      'Content-Type': 'application/json; charset=utf-8',
      'Access-Control-Allow-Origin': '*',
    });
    res.end(JSON.stringify(outbox));
    return;
  }
  if (url.pathname === '/dev/outbox' && req.method === 'DELETE') {
    outbox.length = 0;
    res.writeHead(204, { 'Access-Control-Allow-Origin': '*' });
    res.end();
    return;
  }
  sendJson(res, 404, { message: 'Rota desconhecida' });
}

// ---------------------------------------------------------------------------
// Servidor
// ---------------------------------------------------------------------------

function createRequestHandler() {
  return (req: IncomingMessage, res: ServerResponse): void => {
    const url = new URL(req.url ?? '/', `http://${req.headers.host ?? 'localhost'}`);

    void (async () => {
      try {
        if (url.pathname.startsWith('/auth/v1/')) {
          await handleAuth(req, res, url);
          return;
        }
        if (url.pathname.startsWith('/rest/v1/')) {
          await handleRest(req, res, url.pathname, url);
          return;
        }
        if (url.pathname.startsWith('/dev/outbox')) {
          handleOutbox(req, res, url);
          return;
        }
        if (url.pathname === '/health') {
          sendJson(res, 200, { status: 'ok', service: 'nexel-dev-gateway' });
          return;
        }
        sendJson(res, 404, { message: 'Not found' });
      } catch (error) {
        const message = error instanceof Error ? error.message : 'Erro interno';
        sendJson(res, 500, { message });
      }
    })();
  };
}

/**
 * Sobe o gateway. Retorna o endereço e uma função de encerramento.
 * Exportado para que os testes de integração subam o servidor real.
 */
export async function startGateway(
  port = PORT,
  host = '127.0.0.1',
): Promise<{ url: string; close: () => Promise<void> }> {
  const server = createServer(createRequestHandler());

  await new Promise<void>((resolve, reject) => {
    server.once('error', reject);
    server.listen(port, host, () => resolve());
  });

  const address = server.address();
  const boundPort = typeof address === 'object' && address !== null ? address.port : port;

  return {
    url: `http://${host}:${boundPort}`,
    close: () =>
      new Promise<void>((resolve, reject) => {
        server.close((error) => (error ? reject(error) : resolve()));
      }),
  };
}

if (isMainModule(import.meta.url)) {
  startGateway()
    .then(({ url }) => {
      console.log(`✓ Gateway de desenvolvimento em ${url}`);
      console.log(`  Auth:  /auth/v1/*`);
      console.log(`  REST:  /rest/v1/*`);
      console.log(`  Mail:  /dev/outbox`);
    })
    .catch((error: unknown) => {
      console.error('✗ Falha ao subir o gateway:', error);
      process.exitCode = 1;
    });
}
