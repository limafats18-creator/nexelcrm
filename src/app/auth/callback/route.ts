import { NextResponse, type NextRequest } from 'next/server';
import { createServerClient, type CookieOptions } from '@supabase/ssr';
import { createClient } from '@supabase/supabase-js';
import { resolveSessionUser } from '@/lib/auth/session';
import { homeRouteFor } from '@/lib/navigation';
import type { Database } from '@/lib/supabase/database.types';
import { SESSION_COOKIE_OPTIONS } from '@/lib/supabase/cookie-options';

/**
 * Callback de autenticação (magic link / OAuth).
 *
 * Troca o `code` por uma sessão e grava o cookie httpOnly. O destino final
 * é decidido pelo PAPEL lido no banco — nunca por um parâmetro da URL,
 * que o usuário poderia forjar.
 *
 * Dois detalhes deste fluxo merecem registro, porque ambos quebraram:
 *
 * 1. O cookie precisa ser gravado na **RESPOSTA**. Em um Route Handler,
 *    `request.cookies.set()` altera o pedido — mas não emite `Set-Cookie`,
 *    e o navegador nunca receberia a sessão.
 *
 * 2. O perfil é resolvido com o **token recém-emitido**, não com o cookie:
 *    no instante do callback, o cookie ainda não existe para o navegador.
 *    Ler o papel pelo cookie daria "sem sessão" para toda conta válida.
 */
export async function GET(request: NextRequest): Promise<NextResponse> {
  const { searchParams, origin } = new URL(request.url);
  const code = searchParams.get('code');
  const next = searchParams.get('next');

  if (!code) {
    return NextResponse.redirect(new URL('/login?erro=link-invalido', origin));
  }

  const supabaseUrl = process.env.NEXT_PUBLIC_SUPABASE_URL;
  const supabaseAnonKey = process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY;

  if (!supabaseUrl || !supabaseAnonKey) {
    return NextResponse.redirect(new URL('/login?erro=servico-indisponivel', origin));
  }

  const cookiesToSet: { name: string; value: string; options: CookieOptions }[] = [];

  const supabase = createServerClient<Database>(supabaseUrl, supabaseAnonKey, {
    cookieOptions: SESSION_COOKIE_OPTIONS,
    cookies: {
      getAll() {
        return request.cookies.getAll();
      },
      setAll(list) {
        for (const { name, value, options } of list) {
          // Também no pedido: a leitura de sessão da própria requisição
          // precisa enxergar a sessão que acabou de nascer.
          request.cookies.set(name, value);
          cookiesToSet.push({ name, value, options });
        }
      },
    },
  });

  const { data, error } = await supabase.auth.exchangeCodeForSession(code);
  if (error || !data.user || !data.session) {
    return NextResponse.redirect(new URL('/login?erro=link-invalido', origin));
  }

  // Cliente com o access token recém-emitido. A RLS vale para ele como
  // para qualquer sessão: `app_users_select` permite ler o próprio perfil.
  const authed = createClient<Database>(supabaseUrl, supabaseAnonKey, {
    global: { headers: { Authorization: `Bearer ${data.session.access_token}` } },
    auth: { persistSession: false, autoRefreshToken: false },
  });

  const user = await resolveSessionUser(authed, data.user.id, data.user.email ?? '');
  if (!user) {
    // Token válido, mas sem perfil provisionado em `app_users`.
    return NextResponse.redirect(new URL('/login?erro=conta-nao-habilitada', origin));
  }

  const target = next && next.startsWith('/') ? next : homeRouteFor(user.role);
  const response = NextResponse.redirect(new URL(target, origin));

  // O cookie vai na resposta — é isto que autentica o navegador.
  for (const { name, value, options } of cookiesToSet) {
    response.cookies.set({ name, value, ...options });
  }

  return response;
}
