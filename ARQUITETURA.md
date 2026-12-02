# NEXEL — Sistema Operacional da Agência

**Documento de Arquitetura — v1.1**
Status: **arquitetura aprovada; Fase 0 concluída.**

---

## 1. Como ler este documento

| Documento | Conteúdo |
|---|---|
| `ARQUITETURA.md` (este) | Índice, resumo executivo, decisões estruturais |
| [docs/01-arquitetura-e-navegacao.md](docs/01-arquitetura-e-navegacao.md) | Stack justificada, arquitetura de código, estrutura de navegação, os 19 módulos |
| [docs/02-permissoes.md](docs/02-permissoes.md) | Mapa de permissões por papel × módulo, catálogo de permissões, escopo do Editor, regras RLS |
| [docs/03-modelo-de-dados.md](docs/03-modelo-de-dados.md) | Modelo relacional completo (~55 tabelas), ER diagramas, cardinalidades, índices, views |
| [docs/04-fluxos.md](docs/04-fluxos.md) | Fluxo de funcionamento módulo a módulo, de ponta a ponta |
| [docs/05-seguranca-e-arquivos.md](docs/05-seguranca-e-arquivos.md) | Autenticação, autorização, segurança, estrutura de armazenamento de arquivos |
| [docs/06-testes-plano-e-riscos.md](docs/06-testes-plano-e-riscos.md) | Estratégia de testes, plano por fases, riscos, conflitos entre módulos, suposições, decisões pendentes |
| [docs/07-decisoes-tomadas.md](docs/07-decisoes-tomadas.md) | ADRs — decisões de arquitetura e as cinco decisões de negócio aprovadas |
| [docs/08-ambiente-de-desenvolvimento.md](docs/08-ambiente-de-desenvolvimento.md) | Ambiente local sem Docker: stack portátil, gateway de desenvolvimento, limitações |
| [docs/09-fase-0.md](docs/09-fase-0.md) | Fechamento da Fase 0: o que foi entregue, verificado e o que ficou para as próximas fases |
| [docs/10-hospedagem.md](docs/10-hospedagem.md) | Caminho para o ambiente hospedado: Supabase, migrations, Auth, variáveis na Vercel |

---

## 2. Resumo executivo

A Nexel é uma agência de conteúdo com **dois públicos radicalmente diferentes** accessing o mesmo dado:

- **Time interno** (sócios, administradores técnicos, editores) — precisa de densidade informacional alta: pipeline comercial, múltiplos clientes em paralelo, deadlines, custo, margem.
- **Cliente** — precisa de uma experiência mínima, sem atrito, que só enxergue o próprio espaço: solicitações, arquivos, entregas liberadas.

A consequência arquitetural central é: **uma única aplicação, dois shells de navegação, um único banco, com isolamento por `client_id` garantido no PostgreSQL (RLS)** — não na interface.

### 2.1 Decisões estruturais

| # | Decisão | Escolha | Motivo |
|---|---|---|---|
| D1 | Isolamento de dados | Single-tenant (uma agência) com **escopo por cliente** via `client_id` | O requisito "Cliente vê só o próprio espaço" é uma exigência de *integridade de dados*, não de UI. RLS resolve isso no banco. Multi-tenant real (várias agências) adicionaria uma dimensão de segurança sem caso de uso. |
| D2 | Fonte da verdade da autorização | **RLS do Postgres** como primária; DAL server-side como segunda camada; UI apenas cosmeticamente | "Não basta esconder na interface" — exigido pelo briefing. defense-in-depth em 3 camadas. |
| D3 | Escopo do Editor | Por **atribuição** (demandas atribuídas + projetos onde é membro), não por módulo inteiro | O briefing diz "acesso apenas às demandas atribuídas". Isso é um filtro de linha, não de tabela. |
| D4 | Kanban e Demandas | **Uma entidade, duas projeções** | Kanban = visão por stage da tabela `demands`. Tabela Kanban separada criaria estado duplicado e bugs de sincronização. |
| D5 | Workflow | **Estágios configuráveis por organização** (seed dos 7 do briefing, editáveis) | "Etapas personalizáveis" pedido explicitamente. |
| D6 | Contrato → Onboarding → Operação | Contrato assinado dispara template de onboarding; resposta bloqueia início de produção | Encadeamento explícito pedido no briefing; gatilho por workflow, não por data fixa. |
| D7 | Arquivos | Supabase Storage com **buckets por domínio + RLS em `storage.objects`**, chave de path inclui `client_id` | Permitir policy por prefixo de path sem JOIN. |
| D8 | Financeiro | Regime **híbrido** no MVP | Decisão D-P1: fee fixo mensal do escopo do contrato + cobranças por entrega e serviço excedente **previamente aprovado** (ADR-002). Contratos de projeto avulso também suportados. |
| D9 | IA | **Servidor apenas** (Route Handler + Anthropic API), sem chave no cliente, com RAG sobre o schema | Dados de clientes não podem ir para o browser. Modelo `claude-opus-5-5` no `.env.example`. |
| D10 | Frontend único | Next.js App Router com Server Components + Server Actions | Portal do cliente (público, mobile) e dashboard interno (público, denso) na mesma base de código, com code-splitting por rota. |

### 2.2 O que **não** será construído (para controle de escopo)

Definidos aqui para evitar que cresçam durante a execução. Qualquer um pode ser reavaliado sob pedido.

- **Payroll / folha** — a Nexel é uma agência de conteúdo; custos de equipe entram como despesa ou via `time_entries` para apuração de margem.
- **Estoque / CRM de produtos** — não se aplica a agência de conteúdo.
- **Marketplace / portal público de captação** — a captação é humana (CRM).
- **Multi-agência (multi-tenant SaaS)** — ver D1.
- **E-mail marketing / disparo em massa** — o assistente de IA e as notificações são internas e por evento.
- **Integração nativa com plataformas de publicação** (Meta/TikTok API) — FASE PENDENTE; MVP registra métricas manualmente ou por import.

---

## 3. Requisitos não-funcionais adotados

| Atributo | Meta | Como é garantido |
|---|---|---|
| Isolamento entre clientes | Zero vazamento | RLS + testes automatizados de isolamento (ver [06](docs/06-testes-plano-e-riscos.md)) |
| Tempo de resposta (p95) | < 400 ms em listas, < 1 s em dashboard | Paginação por cursor, índices compostos, agregações em views materializadas |
| Mobile | Portal do cliente operável a partir de 360 px | Design mobile-first no shell do portal; shell interno exige ≥ 1024 px com fallback de tabela→cards |
| Auditoria | Toda escrita sensível registrada | `audit_log` com diff before/after,append-only |
| LGPD | Mínimo necessário, rastreabilidade | Tabelas sensíveis marcadas; retenção configurável; export/delete por cliente |
| Backup | RPO ≤ 24 h, RTO ≤ 4 h | PITR do Supabase + export semanal verificado |
| Uptime | 99,5 % (SLA Vercel Hobby/Pro) | Monitoramento + alertas |

---

## 4. Estado atual do repositório

**Fase 0 concluída.** A foundation está implementada e verificada — ver
[docs/09-fase-0.md](docs/09-fase-0.md) para o inventário completo.

| Verificação | Estado |
|---|---|
| `npm run typecheck` | ✓ sem erros |
| `npm run build` | ✓ 12 rotas |
| `npm test` | ✓ 30/30 (19 de RLS + 11 de integração) |
| `npm run check:permissions` | ✓ paridade TS ↔ banco |
| `npm run check:rls` | ✓ toda tabela do schema `public` com RLS completo |

Ferramentas na máquina: Node 20+ e Git **portáteis** (em
`C:\Users\limaf\AppData\Local\nexel\tools`), Postgres 17 portátil. **Sem
Docker** — o ambiente local usa o gateway de desenvolvimento descrito em
[docs/08](docs/08-ambiente-de-desenvolvimento.md), que reproduz o
comportamento de RLS do PostgREST.

**Pendências para as próximas fases** (exigem ação do usuário):
1. Projeto Supabase de desenvolvimento e de produção — credenciais em `.env.local`;
2. Conta Vercel para o deploy;
3. Repositório GitHub privado `Nexel/nexel-app`;
4. Definição de SMTP para o envio de magic link e notificações.

---

## 5. Próximo passo

**Fase 1 — módulos de operação** sobre a fundação existente: demandas
(CRUD, transição de etapa, comentários, anexos), Kanban e calendário,
clientes e contatos, arquivos, contratos e onboarding por token.

A ordem em cada módulo é invariável: *tabela justificada → policy RLS →
catálogo de permissão → guard → interface → teste de isolamento*. É essa
ordem que garante que nenhuma funcionalidade exista sem o respectivo
controle de acesso já em place.
