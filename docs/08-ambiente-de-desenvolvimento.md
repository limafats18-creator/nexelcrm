# 08 — Ambiente de desenvolvimento

> Este documento descreve o ambiente local do NEXEL **sem Docker**, que é a
> realidade desta máquina. Ele complementa o ADR-009 e é a referência
> operacional para subir o stack.

---

## 1. Por que não `supabase start`

O `supabase start` sobe a stack completa (Postgres, GoTrue, PostgREST,
Storage, Kong, Mailpit) via Docker. Nesta máquina **não há Docker nem
WSL**, e o comando falha.

A alternativa seria compilar GoTrue (Go) e PostgREST (Haskell) do
código-fonte. Dois problemas:

- GoTrue não tem release oficial para Windows — exigiria toolchain Go e
  patches para o build;
- PostgREST tem release para Windows, mas o binário depende de DLLs do
  runtime MSVC que não estão instaladas.

**Decisão:** o ambiente local usa um **gateway de desenvolvimento escrito
em TypeScript, dentro do próprio projeto** (`scripts/dev-gateway.ts`). Ele
implementa o subconjunto da API que o `@supabase/ssr` usa, sobre o mesmo
Postgres, e — o ponto essencial — **executa as queries exatamente como o
PostgREST faz**: `SET LOCAL ROLE authenticated` + claims do JWT em
`request.jwt.claims`. Portanto a RLS que valem para produção valem para o
desenvolvimento.

Em produção o alvo é o Supabase hospedado. O gateway local não é deployado
e se recusa a rodar com `NODE_ENV=production`.

---

## 2. Componentes

| Componente | Papel | Porta | Onde |
|---|---|---|---|
| Postgres (EDB portátil) | Banco, RLS, functions | 5433 | `C:\Users\limaf\AppData\Local\nexel\tools\pg` |
| Gateway de desenvolvimento | Auth + REST | 9999 | `scripts/dev-gateway.ts` |
| Next.js | Aplicação | 3000 | `src/` |

Ferramentas portáteis ficam em `C:\Users\limaf\AppData\Local\nexel\tools`
(instaladas por `scripts/setup-tools.ps1`), fora do repositório — para que
o Git versione apenas o código.

### Node 22.4 ou superior — não é preferência

O `@supabase/realtime-js` (dependência do `supabase-js`) exige um
`WebSocket` global. Ele só existe por padrão a partir do **Node 22.4**.

Em Node 20, a construção de **qualquer** cliente Supabase lança:

```
Error: Node.js detected but native WebSocket not found.
```

O cliente do servidor é criado em toda requisição — em Node 20 o
aplicativo inteiro quebra, não apenas o login. E como o `package.json`
declarava `>=20.11.0`, a própria instalação permitia a versão quebrada.

Por isso:

- `package.json` exige `node >= 22.4.0`;
- `.nvmrc` fixa `22`;
- a CI roda `node-version: 22` nos quatro jobs;
- `npm run env:check` falha com a explicação se o Node for antigo.

A biblioteca em si avisa: *"Ensure you are running Node.js 22+ or provide
a WebSocket implementation via the transport option"*. A primeira opção
é a adotada — a segunda exigiria uma dependência e configuração em cada
cliente, para um problema que a versão do Node já resolve.

---

## 3. Subindo o stack

Antes de tudo, em **cada terminal novo**, registre as ferramentas
portáteis — elas ficam em `%LOCALAPPDATA%\nexel\tools`, fora do
repositório, e por isso não entram sozinhas no PATH do Windows:

```powershell
. .\scripts\env.ps1
```

Isso habilita `node`, `npm`, `git` e `psql` **naquele terminal**, sem
alterar a configuração permanente da máquina. O `scripts/env.ps1` também
confirma no final quais comandos ficaram disponíveis.

Depois disso:

```powershell
# 1. Banco
npm run local:up        # sobe o Postgres na porta 5433
npm run local:status    # confere o estado
npm run local:down      # derruba

# 2. Gateway de desenvolvimento (deixa rodando)
npm run dev:gateway

# 3. Aplicação (outro terminal)
npm run dev
```

Para recomeçar do zero (apaga o banco e reaplica as migrações):

```powershell
npm run db:reset
```

O `.env.local` precisa apontar para o gateway:

```env
NEXT_PUBLIC_SUPABASE_URL=http://127.0.0.1:9999
NEXT_PUBLIC_SUPABASE_ANON_KEY=local-anon-key
NEXT_PUBLIC_APP_URL=http://localhost:3000
```

---

## 4. Criando contas de desenvolvimento

```powershell
npm run dev:user -- --email voce@nexel.local --name "Seu Nome" --role owner
```

Papéis: `owner`, `admin`, `editor`, `client`.

A senha é **gerada aleatoriamente** e gravada em
`.local/dev-credentials.txt` (ignorado pelo Git). Ela não aparece em
código, em comando, no histórico do shell nem em log.

Para um usuário de portal é necessário `--client <uuid-do-cliente>`. Este
script **não cria clientes** — clientes são dados de negócio e vêm da
operação real.

### Magic link

O gateway não envia e-mail. O link cai numa caixa de saída local:

```
http://127.0.0.1:9999/dev/outbox
```

Mesma ideia do Mailpit do `supabase start`: você pede o link, abre a
caixa, clica.

### Conferindo o acesso de uma conta

```powershell
npm run dev:check -- --email voce@exemplo.com
```

Relata papel, status, número de permissões efetivas, acesso financeiro e
se o login funciona. **Não imprime senha nem segredo algum** — a senha é
lida do arquivo local apenas para conferir contra o gateway.

### Concedendo acesso financeiro (ADR-005)

O papel `admin` é operacional: ele não carrega a ação `financial`. Essa
permissão existe apenas como concessão individual de um sócio
(D-P4), registrada em `user_permission_overrides` com justificativa e
rastro em `audit_log`.

```powershell
npm run dev:grant -- --email alvo@exemplo.com --by socio@exemplo.com \
  --all-financial --reason "Acesso financeiro para operação própria"
```

O concedente precisa ter o papel `owner`. Para chaves específicas, use
`--permissions chave1,chave2`; para expiração, `--expires 2026-12-31`.
A concessão é idempotente — repetir não duplica a linha.

O catálogo canônico das chaves está em
`src/lib/permissions/catalog.ts`.

---

## 5. Verificação

```powershell
npm run typecheck          # tipos
npm run lint               # lint
npm run check:permissions  # catálogo TS ↔ banco
npm run check:rls          # toda tabela tem RLS completo
npm test                   # 53 testes (isolamento, gateway, concessão, sessão)
npm run db:types           # regenera os tipos do banco
```

### O CI passa aqui?

```powershell
npm run ci:sim             # job de banco: banco zerado → migrações → guardas → testes
npm run ci:sim -- e2e      # job de sessão: gateway contra o banco zerado (pare o gateway antes)
```

O CI sobe um Postgres **limpo** e **sem `.env.local`** — o arquivo é
ignorado pelo Git. Nenhum teste normal reproduz essa condição, e foi
justamente por isso que defeitos de configuração passaram despercebidos.
Esta simulação é a resposta: ela monta o banco do zero e roda a mesma
sequência do workflow.

`npm run db:types` gera `src/lib/supabase/database.types.ts` a partir do
Postgres em execução. O CI verifica que o arquivo versionado está em dia
com as migrações — se alguém alterar o schema sem regenerar, o build
quebra.

---

## 6. Limitações conhecidas do ambiente local

| Limitação | Impacto | Contorno |
|---|---|---|
| Sem Storage API | Upload de arquivo não funciona localmente | Fase em que os arquivos forem implementados; produção usa o Storage hospedado |
| Sem envio de e-mail | Magic link vai para `/dev/outbox` | Produção usa SMTP do Supabase |
| Sem `pgTAP` | `supabase test db` indisponível | Testes em Vitest contra o Postgres real (mesma semântica de RLS) |
| Sem PostgREST | Filtros avançados (`or`, `not`, embedding) não implementados | O DAL usa apenas o subconjunto suportado; filtros desconhecidos são **rejeitados**, nunca ignorados |

A última linha é uma decisão de segurança, não uma limitação técnica: um
filtro não reconhecido que fosse ignorado devolveria **mais** dados do que
o chamador pediu.

---

## 7. Ambientes

| Ambiente | Supabase | Auth | Storage | E-mail |
|---|---|---|---|---|
| Local | Gateway em `scripts/dev-gateway.ts` | scrypt (local) | Não implementado | `/dev/outbox` |
| Homologação | Projeto Supabase de homologação | GoTrue | Storage | SMTP de teste |
| Produção | Projeto Supabase de produção | GoTrue | Storage | SMTP real |

---

## 8. PATH permanente

`scripts/env.ps1` resolve o caso comum (registrar as ferramentas no
terminal atual). Para não precisar dele em todo terminal, registre as
pastas de forma permanente:

**Windows:** Settings → "Editar as variáveis de ambiente do sistema" →
variáveis de usuário → `Path` → Editar → acrescente:

```
%LOCALAPPDATA%\nexel\tools\node\node-v26.14.0-win-x64
%LOCALAPPDATA%\nexel\tools\git\cmd
%LOCALAPPDATA%\nexel\tools\git\mingw64\bin
%LOCALAPPDATA%\nexel\tools\pg\pgsql\bin
```

O `mingw64\bin` não é opcional: é onde fica o **Git Credential
Manager**, sem o qual `git push` não consegue autenticar no GitHub.

**Shell do Git Bash / WSL:** equivale a `export PATH="$PATH:..."` no
`~/.bashrc` ou `~/.profile`.

A alteração é reversível e não afeta o repositório — o Git versiona
apenas o código, nunca as ferramentas.

Variáveis de ambiente por ambiente: `.env.local` (local, ignorado),
variáveis do ambiente de CI, e as do projeto Vercel (produção).

**A `service_role` e o `SUPABASE_JWT_SECRET` nunca são expostos ao
frontend.** `src/lib/supabase/admin.ts` usa `server-only` — importar esse
módulo num Client Component é erro de build, não uma recomendação.
