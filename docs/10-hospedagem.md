# 10 — Hospedagem (Supabase + Vercel)

> Este documento é o caminho do ambiente local para um ambiente
> hospedado: o que criar, em que ordem, e onde cada passo costuma falhar.
>
> Complementa o [ADR-009](docs/07-decisoes-tomadas.md) e o
> [docs/08](08-ambiente-de-desenvolvimento.md).

---

## 0. O que muda entre os dois ambientes

| | Local | Hospedado |
|---|---|---|
| Banco | Postgres portátil em `:5433` | Supabase Postgres gerenciado |
| Auth | `scripts/dev-gateway.ts` (substituto) | GoTrue real |
| REST | o mesmo gateway | PostgREST real |
| Storage | não implementado | Storage real (buckets + policies) |
| `bootstrap.sql` | **sim** | **nunca** |
| `supabase/migrations/` | sim | sim — **as mesmas** |

As migrations são SQL puro e rodam igual nos dois lugares. Isso é
proposital: o que é verificado localmente é o que vai para produção.

---

## 1. Criar o projeto Supabase

Em [supabase.com](https://supabase.com) → **New project**.

- **Região**: a mais próxima dos usuários da agência (a latência é real).
- **Senha do banco**: o Supabase mostra **uma única vez**. É a senha do
  usuário `postgres` — ela vai no `DATABASE_URL`. Guarde-a no gerenciador
  de senhas da equipe, não no repositório.

Depois, em **Project Settings → API**:

| Valor | Onde encontrar | Vai para |
|---|---|---|
| Project URL | Project Settings → API | `NEXT_PUBLIC_SUPABASE_URL` |
| anon public key | Project Settings → API | `NEXT_PUBLIC_SUPABASE_ANON_KEY` |
| service_role key | Project Settings → API | `SUPABASE_SERVICE_ROLE_KEY` |

> A `service_role` **nunca** vai para o frontend nem para o GitHub. No
> Vercel ela é variável de ambiente do servidor; no código, só
> `src/lib/supabase/admin.ts` a lê — e o módulo é `server-only`.

---

## 1.5 O caminho em um comando

Depois de criar o projeto no Supabase, **tudo o que vem a seguir cabe em
um comando**:

```powershell
npm run hosted:setup -- --email "voce@empresa.com" --name "Seu Nome" --role owner
```

Ele coleta as credenciais (a `service_role` e a string de conexão são
digitadas **sem eco no terminal** — nada vai para o histórico do shell),
valida-as, e então:

1. aplica as migrations;
2. roda o seed de referência;
3. confere a paridade de permissões e a cobertura de RLS;
4. provisiona o primeiro usuário;
5. imprime as quatro variáveis de ambiente para colar na Vercel.

As credenciais ficam em `.local/hosted.env` (ignorado pelo Git), para
que o comando possa ser repetido sem redigitá-las.

A validação é o ponto importante: ela recusa, com mensagem explícita, a
URL do gateway local, a porta 5433 (banco de desenvolvimento) e a 6543
(pooler em modo transação) — os três erros que custariam mais caro se
passassem.

As seções 2 a 4 abaixo descrevem cada passo separadamente, para
quando for preciso fazer um passo só.

---

## 2. Aplicar as migrations no banco hospedado

**Atenção: não rode `supabase/local/bootstrap.sql` no Supabase hospedado.**
Esse arquivo recria `auth.users`, `auth.uid()` e as tabelas de
`storage.*` para simular o ambiente local. No Supabase eles já existem,
gerenciados pela plataforma — rodar o bootstrap sobrescreveria funções
gerenciadas.

Rode apenas as migrations:

```powershell
$env:DATABASE_URL = "postgresql://postgres.SEU_REF:SENHA@aws-0-REGIAO.pooler.supabase.com:5432/postgres"
npm run db:migrate
npm run db:seed
```

**Use o pooler em modo sessão (porta 5432), nunca o modo transação (6543).**
O modo transação troca a conexão a cada transação e perde estado de
sessão — `SET LOCAL ROLE`, `set_config` e o estado das migrations
dependem disso. E use o pooler (e não `db.SEU_REF.supabase.co`): a
conexão direta do Supabase é IPv6 e falha em boa parte das redes
corporativas.

O seed materializa **dados de referência** — catálogo de permissões,
concessões de papel, organização e etapas de workflow. Sem ele, ninguém
tem permissão nenhuma, porque `role_permissions` fica vazio.

### Conferir

```powershell
npm run check:permissions   # catálogo TypeScript ↔ banco hospedado
npm run check:rls           # toda tabela do schema public com RLS completo
```

Se os dois passarem, o schema hospedado é equivalente ao local — a RLS
que vale no desenvolvimento é a de produção.

---

## 3. Configurar a autenticação no Supabase

Em **Authentication → URL Configuration**:

| Campo | Valor |
|---|---|
| Site URL | `https://SEU-APP.vercel.app` |
| Redirect URLs | `https://SEU-APP.vercel.app/auth/callback` |
| | `http://localhost:3000/auth/callback` |

O **Redirect URLs** é o que faz o link mágico funcionar: o Supabase
recusa qualquer redirecionamento que não esteja na lista. Sem ele, o
usuário cai em "link inválido" — que é exatamente o sintoma de um
callback configurado errado.

O SMTP embutido do Supabase tem limite severo (poucos e-mails por hora).
Serve para o primeiro acesso. Para operação real, configure um provedor
próprio (Resend, por exemplo) em **Authentication → Providers → Email**.

---

## 4. Provisionar o primeiro usuário

O script local (`npm run dev:user`) escreve direto em `auth.users` — no
ambiente local o espelho do Auth é uma tabela comum. Em produção,
`auth.users` é gerenciado pelo GoTrue: quem cria conta é a Admin API.

```powershell
$env:NEXT_PUBLIC_SUPABASE_URL = "https://SEU_REF.supabase.co"
$env:SUPABASE_SERVICE_ROLE_KEY = "sua service_role"
$env:DATABASE_URL = "postgresql://postgres.SEU_REF:SENHA@aws-0-REGIAO.pooler.supabase.com:5432/postgres"

npm run user:provision -- --email "voce@empresa.com" --name "Seu Nome" --role owner
```

O script:

1. cria o usuário na autenticação pela Admin API (com e-mail confirmado);
2. escreve o perfil em `public.app_users` e o vínculo em `public.memberships`;
3. registra a operação em `public.audit_log`.

A senha é gerada aleatoriamente e gravada em
`.local/provisioned-credentials.txt` (ignorado pelo Git). **Ela nunca
passa por argumento de linha de comando** — ali ficaria visível na
lista de processos da máquina.

O primeiro usuário deve ser `owner`: é quem pode conceder a permissão
financeira (D-P4). O `admin` é operacional e não tem acesso financeiro
pelo papel.

---

## 5. Configurar a Vercel

No projeto da Vercel → **Settings → Environment Variables**:

| Variável | Escopo | Observação |
|---|---|---|
| `NEXT_PUBLIC_SUPABASE_URL` | Production + Preview | |
| `NEXT_PUBLIC_SUPABASE_ANON_KEY` | Production + Preview | |
| `NEXT_PUBLIC_APP_URL` | Production + Preview | A URL pública do app |
| `SUPABASE_SERVICE_ROLE_KEY` | Production | Só servidor |

> **A versão do Node na Vercel não é opcional.** O `package.json` declara
> `engines.node >= 22.4.0` e o `.nvmrc` fixa `22`; a Vercel lê os dois. Em
> Node 20, a construção de qualquer cliente Supabase lança *"Node.js
> detected but native WebSocket not found"* e o app inteiro quebra — foi o
> defeito que a CI revelou. Se a Vercel mostrar Node 20 em Runtime
> Settings, corrija antes de publicar. Detalhes em
> [docs/08](08-ambiente-de-desenvolvimento.md).

> **As variáveis `NEXT_PUBLIC_*` são embutidas no bundle no momento do
> build.** Depois de mudá-las, não basta reiniciar: é preciso
> **reimplantar** (Deployments → redeploy). Um restart não as troca.

### Primeiro acesso à conta do GitHub

Se o repositório foi importado e a Vercel mostra "Sem implantação em
produção", o problema costuma ser o **GitHub App sem acesso ao
repositório**: em Settings → Git, reconecte e autorize o acesso a
`limafats18-creator/nexelcrm` especificamente. Autorizar apenas a
conta não basta.

Se o projeto exigir *status checks* obrigatórios, uma CI reprovada
bloqueia a implantação — e é o caso até a CI ficar verde.

### "Erro de aplicação: ocorreu uma exceção no servidor"

Essa é a tela genérica da Vercel para um 500 em runtime. Ela não diz a
causa — o *Digest* que aparece embaixo só localiza a entrada
correspondente nos registros do servidor.

A causa mais provável, e a mais comum em um projeto novo, é
**variável de ambiente ausente**. O app cria um cliente Supabase em
toda requisição; se `NEXT_PUBLIC_SUPABASE_URL` ou
`NEXT_PUBLIC_SUPABASE_ANON_KEY` não estiverem configuradas, a criação
do cliente lança e a requisição morre com 500. O `/login` pode abrir
normalmente (é prerenderizado e não fala com o Supabase), o que faz o
problema parecer intermitente — mas é a mesma falta de configuração.

**O build agora falha antes de compilar** quando falta uma dessas
variáveis (`npm run build` executa `scripts/check-env.ts --build`
primeiro). Uma implantação que passou pelo build tem as variáveis
embutidas — então, se o 500 aparece mesmo assim, a causa é outra: veja
os registros do servidor pelo *Digest* da tela.

Para o diagnóstico completo de um 500 em produção, o app também tem um
limite de erro próprio (`src/app/error.tsx`), que mostra a mensagem e o
*código de registro do servidor* em vez da tela genérica. Vale
conferir se ele aparece no seu domínio: se aparecer a página
"Application error" da Vercel em vez da do NEXEL, o `error.tsx` não
foi incluído no bundle — o que costuma significar uma implantação
antiga.

---

## 6. Verificar

```powershell
npm run dev:check -- --email "voce@empresa.com"
```

Esse script confere papel, permissões efetivas e se o login funciona —
mas ele fala com o **gateway local**. Contra o ambiente hospedado, a
verificação é pela tela: abra a URL da Vercel, entre com a senha
provisionada e confirme que o painel abre com as permissões esperadas.

Para conferir o schema hospedado de forma automatizada, use os dois
comandos da seção 2 com o `DATABASE_URL` apontando para o projeto.

---

## 7. Onde este caminho costuma travar

| Sintoma | Causa | Correção |
|---|---|---|
| "link inválido" ao entrar pelo magic link | `Redirect URLs` sem a URL do callback | Authentication → URL Configuration |
| Página 500 em produção | `NEXT_PUBLIC_*` ausentes ou não re-implantes | Adicione as variáveis e **reimplante** |
| "Erro de aplicação" com *Digest* | `NEXT_PUBLIC_*` ausentes — ou falha real no servidor | Compare o *Digest* com os registros do servidor; a seção 5 explica o caminho |
| Migration falha com "cannot SET ROLE" | pooler em modo transação (6543) | Use a porta 5432 (modo sessão) |
| Migration falha com "role already exists" | `bootstrap.sql` rodou no hospedado | Recrie o projeto; o bootstrap é local-only |
| Ninguém tem permissão | seed não rodou | `npm run db:seed` |
| `pg_trgm` não encontrado | extensão fora do schema `extensions` | `ALTER EXTENSION pg_trgm SET SCHEMA extensions;` |
| Vercel nunca implantou | GitHub App sem acesso ao repositório | Settings → Git → reconectar |

---

## 8. O que ainda não existe no ambiente hospedado

Registrado para que ninguém descubra tarde:

- **Storage**: as policies de `storage.objects` da migration 08 são
  criadas; o upload em si depende do Storage do Supabase (o local não
  implementa a API). As policies do próprio Supabase coexistem com as
  nossas — em Postgres, policies permissivas se somam por OR. Vale
  revisar o resultado no console do Storage.
- **Onboarding pela interface**: o `npm run user:provision` cobre o
  primeiro acesso; a D-P2 prevê token individual por e-mail, que ainda
  não tem tela.
- **E-mail transacional**: o Resend está previsto no `.env.example`, mas
  nenhum código o consome ainda.
- **IA**: `ANTHROPIC_API_KEY` está previsto; nenhum endpoint existe.
