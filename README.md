# NEXEL — Sistema Operacional da Agência

Aplicação web para uma agência de conteúdo, com **dois públicos** sobre o
**mesmo banco**: o time interno (sócios, administradores técnicos,
editores) e o cliente (que enxerga apenas o próprio espaço).

A separação entre os dois não é de interface — é de **integridade de
dados**, garantida no PostgreSQL por Row Level Security.

**Status:** arquitetura aprovada e **Fase 0 concluída** (fundação técnica,
segurança, autenticação, permissões, banco e estrutura visual).
Funcionalidade de negócio entra nas fases seguintes.

---

## Stack

| Camada | Escolha | Por quê |
|---|---|---|
| Framework | Next.js 15 (App Router) + React 19 | Server Components e Server Actions no mesmo app para portal do cliente e dashboard interno |
| Linguagem | TypeScript (`strict`, `noUncheckedIndexedAccess`, `exactOptionalPropertyTypes`) | O domínio é-heavy em regra de permissão; o compilador é a primeira barreira |
| Estilo | Tailwind CSS 4 | Tokens de design em `@theme`; identidade preto/branco/lima |
| Banco | PostgreSQL 17 (Supabase) | RLS é a fonte da verdade da autorização |
| Autenticação | Supabase Auth via `@supabase/ssr` | Sessão em cookie `httpOnly`, PKCE no callback |
| Arquivos | Supabase Storage | Buckets por domínio, RLS em `storage.objects` |
| Testes | Vitest | Mesmo runner em unidade, RLS, integração HTTP e E2E |

---

## Rodando localmente

O ambiente **não usa Docker** (não há Docker nem WSL nesta máquina). O
Postgres é portátil e o gateway de desenvolvimento é parte do próprio
projeto — ele reproduz a semântica de execução do PostgREST
(`SET LOCAL ROLE authenticated` + claims do JWT), de modo que **a RLS que
vale em produção vale no desenvolvimento**.

```powershell
# 1. Banco (uma vez)
npm run db:reset

# 2. Gateway de desenvolvimento (deixa rodando)
npm run dev:gateway

# 3. Aplicação (outro terminal)
npm run dev
```

App em `http://localhost:3000` · gateway em `http://127.0.0.1:9999`.

`.env.local` aponta para o gateway:

```env
NEXT_PUBLIC_SUPABASE_URL=http://127.0.0.1:9999
NEXT_PUBLIC_SUPABASE_ANON_KEY=local-anon-key
NEXT_PUBLIC_APP_URL=http://localhost:3000
```

O `.env.local` nunca é versionado. Para o ambiente hospedado, copie
`.env.example` e preencha com as credenciais do projeto Supabase.

### Criando uma conta local

```powershell
npm run dev:user -- --email voce@nexel.local --name "Seu Nome" --role owner
```

A senha é gerada aleatoriamente e gravada em `.local/dev-credentials.txt`
(ignorado pelo Git) — ela não aparece em código, em comando, em log nem
no histórico do shell. O gateway local não envia e-mail: o *magic link*
cai numa caixa de saída em `http://127.0.0.1:9999/dev/outbox`.

Para conferir o acesso efetivo de uma conta:

```powershell
npm run dev:check -- --email voce@nexel.local
```

### Hospedagem

O ambiente de desenvolvimento é **local e portátil**. Para publicar, o
caminho é um projeto Supabase hospedado + Vercel — as mesmas migrations
rodam nos dois, sem adaptação.

Depois de criar o projeto no [supabase.com](https://supabase.com), tudo
cabe em um comando:

```powershell
npm run hosted:setup -- --email voce@empresa.com --name "Seu Nome" --role owner
```

Ele aplica as migrations, roda o seed de referência, confere permissões
e RLS, provisiona o primeiro usuário e imprime as variáveis de ambiente
para colar na Vercel.

O passo a passo — criação do projeto, Redirect URLs do Auth, variáveis
de ambiente na Vercel e onde cada um costuma travar — está em
[docs/10-hospedagem.md](docs/10-hospedagem.md).

---

## Comandos

| Comando | O que faz |
|---|---|
| `npm run dev` | Aplicação em desenvolvimento |
| `npm run dev:gateway` | Gateway local (Auth + REST) |
| `npm test` | Suíte completa (47 testes) |
| `npm run test:rls` | Isolamento por `client_id` e por papel |
| `npm run check:permissions` | Paridade entre o catálogo TypeScript e o banco |
| `npm run check:rls` | Garante que toda tabela do schema público tem RLS completo |
| `npm run db:migrate` | Migrações versionadas |
| `npm run db:reset` | Recria o banco do zero |
| `npm run db:types` | Regenera `src/lib/supabase/database.types.ts` a partir do Postgres real |
| `npm run typecheck` / `npm run lint` | Tipos e lint |
| `npm run build` | Build de produção |

O CI (`.github/workflows/ci.yml`) roda typecheck, lint, paridade de
permissões, cobertura de RLS, a suíte contra Postgres real e o build —
com um container de Postgres nos serviços.

---

## Segurança

A autorização é defendida em **três camadas**, e a primeira é a que vale:

1. **RLS do PostgreSQL** — a fonte da verdade. Um cliente não lê dado de
   outro cliente porque a policy nega, não porque o botão sumiu.
2. **DAL server-side** — `assertCan` antes de cada escrita; toda query
   passa pela camada de acesso a dados.
3. **Interface** — convenience apenas. Esconder um item não é proteção.

Regras que valem em todo o código:

- O papel do usuário é lido do **banco**, nunca do JWT.
- O administrador técnico **não** tem acesso financeiro pelo papel. Esse
  acesso existe apenas como concessão individual de um sócio
  (`user_permission_overrides`, com justificativa e rastro em `audit_log`).
- `service_role` é exclusiva do servidor (`src/lib/supabase/admin.ts` é
  `server-only`); nada de chave administrativa no frontend.
- Sessão em cookie `httpOnly` + `SameSite=Lax`.
- Login por link mágico não enumera contas: a resposta é idêntica exista ou
  não o e-mail.

---

## Documentação

| Documento | Conteúdo |
|---|---|
| [ARQUITETURA.md](ARQUITETURA.md) | Índice, resumo executivo, decisões estruturais |
| [docs/01-arquitetura-e-navegacao.md](docs/01-arquitetura-e-navegacao.md) | Stack justificada, arquitetura de código, navegação, os 19 módulos |
| [docs/02-permissoes.md](docs/02-permissoes.md) | Mapa de permissões por papel × módulo, catálogo, escopo do Editor, regras RLS |
| [docs/03-modelo-de-dados.md](docs/03-modelo-de-dados.md) | Modelo relacional, cardinalidades, índices, views |
| [docs/04-fluxos.md](docs/04-fluxos.md) | Fluxo de funcionamento módulo a módulo |
| [docs/05-seguranca-e-arquivos.md](docs/05-seguranca-e-arquivos.md) | Autenticação, autorização, segurança, estrutura de arquivos |
| [docs/06-testes-plano-e-riscos.md](docs/06-testes-plano-e-riscos.md) | Estratégia de testes, plano por fases, riscos, suposições |
| [docs/07-decisoes-tomadas.md](docs/07-decisoes-tomadas.md) | ADRs e as cinco decisões de negócio aprovadas |
| [docs/08-ambiente-de-desenvolvimento.md](docs/08-ambiente-de-desenvolvimento.md) | Ambiente local sem Docker: stack portátil, gateway, limitações |
| [docs/09-fase-0.md](docs/09-fase-0.md) | Fechamento da Fase 0: entregue, verificado, pendente |
| [docs/10-hospedagem.md](docs/10-hospedagem.md) | Caminho para o ambiente hospedado: Supabase, migrations, Auth, variáveis na Vercel |

---

## Estado do código

O repositório guarda o código e a documentação do **sistema em
construção** — não dados de clientes nem dados fictícios. A base está
funcional de ponta a ponta (login, sessão, isolamento entre clientes,
concessão de permissão, permissões efetivas), com a **Fase 0 fechada e
verificada por testes**. As próximas fases implementam os módulos de
negócio — comercial, demandas, projetos, contratos, financeiro e portal
do cliente — a partir da arquitetura já aprovada.
