# Rumo à Farda

![Guarda Municipal de Fortaleza ao lado da viatura — Rumo à Farda](public/images/guarda-patrulha.jpg)

Plataforma de acompanhamento de estudos para o concurso da **Guarda Municipal de Fortaleza (GMF)**.

- **Acesso:** R$ 49,90 por 1 ano, por aluno, com login (email + senha).
- **Conteúdo:** plano GMF de segunda a sábado, 21h30–23h30 (domingo é descanso), com 51 tópicos organizados por matéria, direcionamento do dia, registro diário de questões, caderno de erros e meta semanal de 120 questões.
- **Admin:** o primeiro usuário cadastrado é o administrador (dono) e vê a lista de usuários e a validade do acesso de cada um em `/admin`. Também é possível definir o admin por email com a variável `ADMIN_EMAIL`.

## Stack

Node.js 22+ + Express + Postgres (Neon, plano grátis) em produção + `bcryptjs` (hash de senha) + `express-session` (sessão por cookie httpOnly). Sem `DATABASE_URL`, usa SQLite local (módulo nativo `node:sqlite`) — só para desenvolvimento.

## Banco de dados — Postgres (Neon), não apaga mais

**Produção usa Postgres (Neon, plano grátis), não SQLite.** O SQLite local
sumia a cada redeploy no Render (disco efêmero do plano grátis) e apagava as
contas — foi o que aconteceu em 06/12/2026. Com o Postgres, as contas, o
progresso e os registros sobrevivem a qualquer atualização.

- Crie um projeto grátis no [Neon](https://neon.tech) (login com GitHub) e
  copie a **connection string** (`postgres://...?sslmode=require`).
- No Render, no serviço `rumo-a-farda`, em **Environment**, adicione a
  variável `DATABASE_URL` com essa connection string. O deploy seguinte já
  usa o Postgres (o servidor cria as tabelas e sincroniza os 51 tópicos
  sozinho no boot).
- Sem `DATABASE_URL`, o servidor usa SQLite local (`./rumo-a-farda.db`) —
  só para desenvolvimento. Nunca use SQLite em produção.

## Rodar localmente

```bash
cd rumo-a-farda
npm install
npm start
# abra http://localhost:3000
```

1. Abra a página inicial e clique em **Criar minha conta**.
2. **O primeiro cadastro vira o administrador** — o dono deve ser o primeiro a criar conta (ou defina `ADMIN_EMAIL` com o email dele antes de subir o servidor).
3. Faça login e use a tabela em `/app`. O acesso vale 1 ano a partir da criação da conta.

Variáveis de ambiente úteis:

| Variável | Padrão | Descrição |
| --- | --- | --- |
| `PORT` | `3000` | Porta do servidor |
| `SESSION_SECRET` | segredo de dev | Segredo da sessão — **defina um valor forte em produção** |
| `ADMIN_EMAIL` | — | Email que nasce como admin |
| `DATABASE_URL` | — | URL do Postgres (Neon) — sem ela, usa SQLite local |
| `DB_PATH` | `./rumo-a-farda.db` | Caminho do arquivo SQLite (só sem `DATABASE_URL`) |

## Estrutura

```
rumo-a-farda/
├── server.js          # Express: auth, API do rastreador, admin, placeholder Pix
├── db.js              # SQLite: schema + seed dos 51 tópicos do plano GMF
├── public/
│   ├── index.html     # Landing page (preço R$ 49,90 / 1 ano)
│   ├── auth.html      # Login e cadastro
│   ├── app.html       # Tabela de acompanhamento (por usuário)
│   ├── app.js         # Lógica da tabela
│   ├── admin.html     # Lista de usuários (só admin)
│   └── styles.css
├── package.json
└── rumo-a-farda.db    # criado automaticamente na primeira execução
```

## Pagamento via Pix (manual — ativo)

A página pública **`/pay`** mostra a chave Pix do dono (aleatória), o QR Code
(`public/images/pix-qrcode.png`) e o código copia e cola (BR Code, R$ 49,90,
destinatário com o primeiro nome do dono, Fortaleza). O aluno paga no app do banco, envia o
comprovante com o email da conta e o admin libera 1 ano de acesso no botão
**"Liberar 1 ano"** da página `/admin` (`POST /api/admin/users/:id/grant`).

- Contas novas nascem com o acesso **expirado** — só entram após pagar ou
  após o admin liberar. O primeiro cadastro (admin/dono) nasce com 10 anos.
- Para trocar a chave Pix, gere um novo QR Code e um novo código copia e
  cola com o script `node /tmp/pix-tools/gen-pix.mjs` (edite `PIX_KEY` nele)
  e atualize a chave e o código em `public/pay.html`.

## Pagamento automático (a fazer — Mercado Pago)

A rota `POST /api/pay/pix` hoje apenas aponta para `/pay`. Para automatizar:

1. Criar uma conta no **Mercado Pago** e gerar um access token.
2. Guardar o token em variável de ambiente (`MERCADO_PAGO_ACCESS_TOKEN`) — **nunca** colocar chaves no código.
3. Criar o pagamento Pix de R$ 49,90 e, na confirmação (webhook), estender `access_expires_at` do usuário em 1 ano.

## Colocar no ar (deploy)

### Opção rápida — Render (recomendado para a v1)

1. Suba este diretório para um repositório Git (GitHub).
2. No [Render](https://render.com), crie um **Web Service** a partir do repositório:
   - **Build Command:** `npm install`
   - **Start Command:** `npm start`
   - **Environment:** `Node`
3. Em **Environment Variables**, defina:
   - `SESSION_SECRET` — uma string longa e aleatória
   - `ADMIN_EMAIL` — o email do dono
4. **Atenção ao banco:** o SQLite é um arquivo local. No plano gratuito do Render o disco é efêmero — a cada deploy/reinício os dados somem. Para produção, use um **Persistent Disk** (plano pago) ou migre o banco para Postgres (o código de acesso precisaria ser adaptado).

### Alternativa — Railway

Mesmo fluxo: novo projeto a partir do repositório, `npm install` / `npm start`, variáveis de ambiente acima e volume persistente para o arquivo `rumo-a-farda.db`.

## Segurança (v1)

- Senhas com hash bcrypt (nunca em texto claro).
- Sessão por cookie `httpOnly` + `sameSite=lax`.
- Rotas da API exigem login; o rastreador exige acesso dentro da validade de 1 ano; `/api/admin/users` exige `is_admin`.
- Antes de colocar em produção: definir `SESSION_SECRET`, servir por HTTPS e trocar o `MemoryStore` do `express-session` por um store persistente (ex.: `connect-sqlite3`) para não perder sessões a cada reinício.

## Missão de hoje (v2 — 2026-12-06)

Ao abrir o app, um único cartão "Missão de hoje" mostra o que fazer, quando e
por onde começar, nesta ordem:

1. **Tópico de hoje + links "Estudar aqui"** — cada um dos 51 tópicos tem 1–2
   links gratuitos verificados (Planalto, Toda Matéria, Wikipédia, Prefeitura
   de Fortaleza etc.). Os links ficam em `TOPIC_LINKS` (`db.js`) e o
   `syncTopics()` grava/atualiza a coluna `links` da tabela `topics` a cada
   boot. Tópico sem link verificado fica sem link (a interface esconde o
   bloco) — nunca inventar URLs.
2. **Etapas da noite com cronômetro** — Teoria 40 min, Questões 40 min,
   Correção 30 min. Contagem regressiva com iniciar/pausar, estado por data no
   `localStorage` (o refresh não perde) e, ao terminar, a etapa é marcada no
   checklist. Botão "Começar" na missão inicia o cronômetro da teoria.
3. **Sequência + calendário** — badge "X dias seguidos" (segunda a sábado com
   registro; domingo nunca quebra) e calendário do mês com ponto nos dias com
   registro. Tudo no cliente, a partir de `GET /api/history`.
4. **Revisão de erros no sábado** — cada linha do caderno de erros vira um
   item na tabela `error_items` (sem duplicar). `GET /api/errors`,
   `POST /api/errors/:id/resolve` ("Acertei na revisão") e
   `/reopen` ("Ainda erro"), só o dono do item pode alterar. No sábado, a
   revisão aparece em primeiro na missão.
