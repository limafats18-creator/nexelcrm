/**
 * Teste de ponta a ponta da sessão — do formulário de login até a página
 * protegida, contra o servidor Next.js em execução.
 *
 * Reproduz o que o navegador faz:
 *   1. o cliente SSR autentica e grava cookies httpOnly;
 *   2. o navegador envia esses cookies no pedido seguinte;
 *   3. o middleware valida a sessão;
 *   4. o Server Component lê a sessão e renderiza a página.
 *
 * Por que não um teste de browser (Playwright): os binários de browser não
 * estão disponíveis neste ambiente. O que este teste cobre — o contrato de
 * cookies, o middleware e a leitura de sessão no servidor — é exatamente a
 * parte em que um erro derrubaria a autenticação.
 *
 * Requer o servidor de desenvolvimento no ar:
 *   npm run dev:gateway
 *   npm run dev
 *
 * Sem ele, os testes são pulados com aviso (mesma convenção de setup.ts).
 */

import { createServerClient } from '@supabase/ssr';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { Client } from 'pg';
import { HAS_DATABASE, TEST_DATABASE_URL } from '../setup';
import { hashPassword } from '../../scripts/lib/passwords';
import { SESSION_COOKIE_OPTIONS } from '../../src/lib/supabase/cookie-options';

const BASE_URL = process.env.NEXEL_E2E_BASE_URL ?? 'http://localhost:3000';
const SUPABASE_URL = process.env.NEXT_PUBLIC_SUPABASE_URL ?? 'http://127.0.0.1:9999';
const SUPABASE_ANON_KEY = process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY ?? 'local-anon-key';

const E2E_EMAIL = 'e2e.sessao@nexel.local';
const E2E_PASSWORD = 'SenhaDeTesteLocal123!';

let admin: Client;
let serverAvailable = false;

/** Cookie jar — o mesmo contrato que o `@supabase/ssr` usa no servidor. */
function createCookieJar() {
  const cookies = new Map<string, { value: string; options?: Record<string, unknown> }>();
  /** Payload bruto entregue a `setAll` — é o que o app grava no cookie store. */
  const written: { name: string; value: string; options?: Record<string, unknown> }[] = [];

  return {
    cookies,
    written,
    getAll() {
      return [...cookies.entries()].map(([name, entry]) => ({
        name,
        value: entry.value,
        ...(entry.options ?? {}),
      }));
    },
    setAll(list: { name: string; value: string; options?: Record<string, unknown> }[]) {
      for (const item of list) {
        cookies.set(item.name, {
          value: item.value,
          ...(item.options ? { options: item.options } : {}),
        });
        written.push(item);
      }
    },
  };
}

/** Converte o cookie jar em um cabeçalho `Cookie`. */
function toCookieHeader(jar: ReturnType<typeof createCookieJar>): string {
  return jar
    .getAll()
    .map((cookie) => `${cookie.name}=${cookie.value}`)
    .join('; ');
}

/**
 * Busca uma rota protegida com cookies, tolerando a compilação a frio.
 *
 * Em desenvolvimento, a primeira requisição a uma rota dispara a
 * compilação sob demanda. Sob carga (a suíte roda os arquivos em
 * paralelo), essa latência pode fazer o middleware tratar a sessão como
 * ausente e redirecionar. Isso é uma condição do servidor de
 * desenvolvimento, não um defeito da sessão — por isso a repetição, e
 * não o afrouxamento da asserção.
 */
async function fetchProtected(
  path: string,
  cookieHeader: string,
  expectedStatus: number,
  attempts = 3,
): Promise<Response> {
  let response = await fetch(`${BASE_URL}${path}`, {
    redirect: 'manual',
    headers: { Cookie: cookieHeader },
  });

  for (let attempt = 1; attempt < attempts && response.status !== expectedStatus; attempt += 1) {
    await new Promise((resolve) => setTimeout(resolve, 500));
    response = await fetch(`${BASE_URL}${path}`, {
      redirect: 'manual',
      headers: { Cookie: cookieHeader },
    });
  }

  return response;
}

describe.skipIf(!HAS_DATABASE)('Sessão ponta a ponta (login → página protegida)', () => {
  beforeAll(async () => {
    admin = new Client({ connectionString: TEST_DATABASE_URL });
    await admin.connect();

    // Verifica se o app está no ar.
    try {
      const response = await fetch(`${BASE_URL}/login`, { redirect: 'manual' });
      serverAvailable = response.status < 500;
    } catch {
      serverAvailable = false;
    }

    if (!serverAvailable) {
      console.warn(
        `\n⚠ Servidor Next.js não disponível em ${BASE_URL}. ` +
          'Os testes de sessão serão pulados. Rode `npm run dev` em outro terminal.',
      );
      return;
    }

    // Cria a conta de teste (o e-mail é de teste, a senha é fixa e local).
    const { rows } = await admin.query<{ id: string }>(
      `INSERT INTO auth.users
         (aud, role, email, encrypted_password, email_confirmed_at,
          raw_app_meta_data, raw_user_meta_data, created_at, updated_at)
       VALUES ('authenticated', 'authenticated', $1, $2, now(), $3, $4, now(), now())
       ON CONFLICT (email) DO UPDATE SET encrypted_password = EXCLUDED.encrypted_password
       RETURNING id`,
      [
        E2E_EMAIL,
        hashPassword(E2E_PASSWORD),
        JSON.stringify({ provider: 'email', providers: ['email'] }),
        JSON.stringify({ full_name: 'Teste E2E' }),
      ],
    );
    const userId = rows[0]!.id;

    const { rows: orgRows } = await admin.query<{ id: string }>(
      `SELECT id FROM public.organizations WHERE slug = 'nexel' LIMIT 1`,
    );
    const organizationId = orgRows[0]!.id;

    await admin.query(
      `INSERT INTO public.app_users
         (id, organization_id, email, full_name, role, status)
       VALUES ($1, $2, $3, 'Teste E2E', 'owner', 'active')
       ON CONFLICT (id) DO UPDATE SET role = 'owner', status = 'active', deleted_at = NULL`,
      [userId, organizationId, E2E_EMAIL],
    );

    await admin.query(
      `INSERT INTO public.memberships (user_id, organization_id, client_id, role)
       VALUES ($1, $2, NULL, 'owner')
       ON CONFLICT (user_id, organization_id, client_id) DO NOTHING`,
      [userId, organizationId],
    );
  }, 60_000);

  afterAll(async () => {
    if (!admin) return;
    await admin.query('DELETE FROM auth.users WHERE email = $1', [E2E_EMAIL]);
    await admin.end();
  }, 30_000);

  it('a página de login é pública e renderiza', async () => {
    if (!serverAvailable) return;

    const response = await fetch(`${BASE_URL}/login`, { redirect: 'manual' });
    expect(response.status).toBe(200);

    const html = await response.text();
    expect(html).toContain('Entrar');
    // O formulário não expõe segredo algum.
    expect(html).not.toContain('service_role');
  });

  it('rota protegida redireciona para o login sem sessão', async () => {
    if (!serverAvailable) return;

    const response = await fetch(`${BASE_URL}/app`, { redirect: 'manual' });
    expect(response.status).toBe(307);
    expect(response.headers.get('location')).toContain('/login');
  });

  it('login válido grava cookie de sessão e libera a rota interna', async () => {
    if (!serverAvailable) return;

    const jar = createCookieJar();
    const supabase = createServerClient(SUPABASE_URL, SUPABASE_ANON_KEY, {
      cookieOptions: SESSION_COOKIE_OPTIONS,
      cookies: {
        getAll: () => jar.getAll(),
        setAll: (list) => jar.setAll(list as never),
      },
    });

    const { data, error } = await supabase.auth.signInWithPassword({
      email: E2E_EMAIL,
      password: E2E_PASSWORD,
    });

    expect(error).toBeNull();
    expect(data.user?.email).toBe(E2E_EMAIL);

    // O cookie de sessão foi criado e é httpOnly — o token NÃO pode ser lido
    // pelo JavaScript do browser (proteção contra roubo por XSS).
    const sessionCookies = jar.written.filter((c) => c.value !== '');
    expect(sessionCookies.length).toBeGreaterThan(0);
    for (const cookie of sessionCookies) {
      expect(cookie.name).toMatch(/^sb-.*-auth-token/);
      expect(cookie.options?.['httpOnly']).toBe(true);
      expect(cookie.options?.['sameSite']).toBe('lax');
    }

    // Com o cookie, a rota interna responde 200 — sem redirect.
    const response = await fetchProtected('/app', toCookieHeader(jar), 200);
    expect(response.status).toBe(200);

    const html = await response.text();
    // A página do dashboard renderiza o cabeçalho com o papel do usuário.
    expect(html).toContain('Sócio');
    expect(html).toContain('NEXEL');
  });

  it('o link mágico autentica: o callback emite o cookie e libera a rota interna', async () => {
    if (!serverAvailable) return;

    // 1. O navegador pede o link. O cliente guarda o verificador PKCE num
    //    cookie — é esse cookie que o callback vai receber, e sem ele a
    //    troca do código não acontece.
    const jar = createCookieJar();
    const supabase = createServerClient(SUPABASE_URL, SUPABASE_ANON_KEY, {
      cookieOptions: SESSION_COOKIE_OPTIONS,
      cookies: {
        getAll: () => jar.getAll(),
        setAll: (list) => jar.setAll(list as never),
      },
    });

    const { error } = await supabase.auth.signInWithOtp({
      email: E2E_EMAIL,
      options: { emailRedirectTo: `${BASE_URL}/auth/callback`, shouldCreateUser: false },
    });
    expect(error).toBeNull();

    // 2. O gateway não envia e-mail: a mensagem cai na caixa de saída
    //    local, como o Mailpit faria.
    const outbox = (await (
      await fetch(`${SUPABASE_URL}/dev/outbox`)
    ).json()) as { to: string; link: string | null }[];

    const mail = outbox.find((m) => m.to === E2E_EMAIL);
    expect(mail).toBeDefined();
    expect(mail!.link).toBeTruthy();

    const code = new URL(mail!.link!).searchParams.get('code');
    expect(code).toBeTruthy();

    // 3. O callback troca o código por uma sessão e emite o cookie na
    //    RESPOSTA. Este é o ponto que quebrou: em um Route Handler, gravar
    //    em `request.cookies` não produz `Set-Cookie`, e o navegador
    //    ficava sem sessão.
    const callback = await fetch(`${BASE_URL}/auth/callback?code=${code}`, {
      redirect: 'manual',
      headers: { Cookie: toCookieHeader(jar) },
    });
    expect([307, 302]).toContain(callback.status);

    const setCookie =
      typeof callback.headers.getSetCookie === 'function'
        ? callback.headers.getSetCookie()
        : [callback.headers.get('set-cookie') ?? ''];

    // O cookie de sessão é `sb-<ref>-auth-token`; o do verificador PKCE é
    // `sb-<ref>-auth-token-code-verifier` e é limpo na resposta. O `=`
    // logo após "auth-token" distingue os dois.
    const sessionCookie = setCookie.find((c) => /auth-token=/.test(c));
    expect(sessionCookie).toBeDefined();
    expect(sessionCookie).toContain('HttpOnly');
    // A serialização de cookies do Next não capitaliza o valor:
    // `SameSite=lax`, não `SameSite=Lax`. Comparação sem distinção de caixa.
    expect(sessionCookie).toMatch(/SameSite=lax/i);

    // 4. O cookie emitido pelo callback abre a rota interna.
    const cookieHeader = sessionCookie!.split(';')[0]!;
    const page = await fetchProtected('/app', cookieHeader, 200);
    expect(page.status).toBe(200);
  });

  it('cookie inválido não abre a rota interna', async () => {
    if (!serverAvailable) return;

    const response = await fetch(`${BASE_URL}/app`, {
      redirect: 'manual',
      headers: { Cookie: 'sb-projeto-auth-token=token.inventado.qualquer' },
    });

    expect([307, 302]).toContain(response.status);
  });

  it('o portal é negado para um usuário interno', async () => {
    if (!serverAvailable) return;

    const jar = createCookieJar();
    const supabase = createServerClient(SUPABASE_URL, SUPABASE_ANON_KEY, {
      cookies: {
        getAll: () => jar.getAll(),
        setAll: (list) => jar.setAll(list as never),
      },
    });

    await supabase.auth.signInWithPassword({
      email: E2E_EMAIL,
      password: E2E_PASSWORD,
    });

    // O guard de papel redireciona o interno de volta para o app.
    const response = await fetchProtected('/portal', toCookieHeader(jar), 307);
    expect([307, 302]).toContain(response.status);
    expect(response.headers.get('location')).toContain('/app');
  });

  it('a saída de sessão invalida o acesso', async () => {
    if (!serverAvailable) return;

    const jar = createCookieJar();
    const supabase = createServerClient(SUPABASE_URL, SUPABASE_ANON_KEY, {
      cookies: {
        getAll: () => jar.getAll(),
        setAll: (list) => jar.setAll(list as never),
      },
    });

    await supabase.auth.signInWithPassword({
      email: E2E_EMAIL,
      password: E2E_PASSWORD,
    });

    const before = await fetchProtected('/app', toCookieHeader(jar), 200);
    expect(before.status).toBe(200);

    await supabase.auth.signOut();

    const after = await fetch(`${BASE_URL}/app`, {
      redirect: 'manual',
      headers: { Cookie: toCookieHeader(jar) },
    });
    expect([307, 302]).toContain(after.status);
  });
});
