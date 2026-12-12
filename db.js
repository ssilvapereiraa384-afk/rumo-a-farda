'use strict';
/**
 * Rumo à Farda — banco de dados.
 *
 * Dois backends, mesma interface (tudo async):
 *  - Postgres (produção, Neon — grátis e persistente): quando a variável
 *    DATABASE_URL está definida. É o que roda no Render: os dados sobrevivem
 *    a redeploys e reinícios. Exige SSL (Neon).
 *  - SQLite local (desenvolvimento): quando DATABASE_URL não está definida.
 *    Arquivo ./rumo-a-farda.db — some a cada redeploy no Render, por isso
 *    NÃO é usado em produção.
 *
 * Tabelas:
 *  - users: contas (email + senha com hash, flag de admin, validade do acesso)
 *  - topics: os 51 tópicos do plano GMF, em ordem, por matéria
 *  - user_progress: próximo tópico a estudar, por usuário e por matéria
 *  - study_logs: um registro por usuário e por dia (questões feitas/acertos,
 *    caderno de erros)
 *
 * As consultas são escritas com placeholders $1, $2... (Postgres). O helper
 * converte para "?" quando o backend é SQLite.
 */
const fs = require('node:fs');
const path = require('node:path');

const USE_PG = !!process.env.DATABASE_URL;

let pool = null;
let sqliteDb = null;
if (USE_PG) {
  const { Pool } = require('pg');
  pool = new Pool({
    connectionString: process.env.DATABASE_URL,
    ssl: { rejectUnauthorized: false },
  });
} else {
  const { DatabaseSync } = require('node:sqlite');
  const DB_PATH = process.env.DB_PATH || path.join(__dirname, 'rumo-a-farda.db');
  sqliteDb = new DatabaseSync(DB_PATH);
}

// ---------------------------------------------------------------------------
// Plano de estudo GMF — matérias por dia e tópicos em ordem (51 no total)
// ---------------------------------------------------------------------------
const WEEK_PLAN = {
  1: ['Português', 'Atualidades'], // segunda
  2: ['Constitucional', 'Direitos Humanos'], // terça
  3: ['Raciocínio Lógico', 'Informática'], // quarta
  4: ['Administrativo', 'Conhecimentos sobre Fortaleza'], // quinta
  5: ['Penal', 'Processo Penal'], // sexta
  6: ['Legislação Específica'], // sábado (+ Revisão Geral)
  0: [], // domingo: descanso com a família
};

const TOPICS = {
  'Português': [
    'Interpretação de texto',
    'Ortografia',
    'Classes de palavras',
    'Verbos',
    'Concordância verbal e nominal',
    'Pontuação',
    'Crase',
  ],
  'Atualidades': [
    'Política e economia',
    'Segurança pública',
    'Meio ambiente',
    'Tecnologia',
    'Eventos do Brasil',
  ],
  'Constitucional': [
    'CF, art. 1º ao 5º',
    'Direitos fundamentais',
    'Direitos sociais',
    'Organização do Estado',
    'Segurança pública — art. 144 da CF',
  ],
  'Direitos Humanos': [
    'Declaração Universal dos Direitos Humanos',
    'CF, art. 5º — direitos fundamentais',
    'Direitos fundamentais na prática da Guarda',
    'Uso da força e abordagem',
  ],
  'Raciocínio Lógico': [
    'Proposições',
    'Conectivos lógicos',
    'Tabelas-verdade',
    'Sequências',
    'Problemas de lógica',
  ],
  'Informática': [
    'Hardware e software',
    'Windows e Linux',
    'Editor de texto',
    'Planilhas',
    'Internet',
  ],
  'Administrativo': [
    'Princípios da Administração Pública',
    'Poderes administrativos',
    'Atos administrativos',
    'Servidores públicos',
  ],
  'Penal': [
    'Crimes — conceito e classificação',
    'Dolo e culpa',
    'Tipos de crime',
  ],
  'Processo Penal': [
    'Processo Penal — inquérito e ação penal',
    'Prisão e flagrante',
    'Processo Penal — provas e procedimentos',
  ],
  'Legislação Específica': [
    'Lei 13.022/2014 — Estatuto das Guardas Municipais',
    'Lei 13.675/2018 — SUSP',
    'CTB — Código de Trânsito Brasileiro',
    'Lei de Drogas — Lei 11.343/2006',
    'Maria da Penha — Lei 11.340/2006',
    'ECA — Lei 8.069/1990',
  ],
  'Conhecimentos sobre Fortaleza': [
    'História de Fortaleza',
    'Geografia de Fortaleza',
    'Aspectos sociais de Fortaleza',
    'Legislação municipal de Fortaleza',
  ],
};

const WEEKLY_QUESTION_GOAL = 120;

// ---------------------------------------------------------------------------
// Links gratuitos por tópico — "Estudar aqui" (rótulo + URL).
// REGRA: só entram aqui URLs verificadas (página carrega e é sobre o tópico).
// Tópico sem link verificado fica sem entrada — a interface esconde o bloco.
// Preenchido com os links verificados em 2026-12-06.
// ---------------------------------------------------------------------------
const TOPIC_LINKS = {
  'Português': {
    'Interpretação de texto': [
      { label: 'Interpretação de texto — Toda Matéria', url: 'https://www.todamateria.com.br/exercicios-de-interpretacao-de-texto/' },
    ],
    'Ortografia': [
      { label: 'Ortografia — Toda Matéria', url: 'https://www.todamateria.com.br/ortografia/' },
    ],
    'Classes de palavras': [
      { label: 'Classes de palavras — Toda Matéria', url: 'https://www.todamateria.com.br/classes-de-palavras/' },
    ],
    'Verbos': [
      { label: 'Verbos — PrePara Enem', url: 'https://www.preparaenem.com/portugues/verbos-aspectos-estruturais.htm' },
    ],
    'Concordância verbal e nominal': [
      { label: 'Concordância verbal — Toda Matéria', url: 'https://www.todamateria.com.br/concordancia-verbal/' },
      { label: 'Concordância nominal — Toda Matéria', url: 'https://www.todamateria.com.br/concordancia-nominal/' },
    ],
    'Pontuação': [
      { label: 'Pontuação — Toda Matéria', url: 'https://www.todamateria.com.br/pontuacao/' },
    ],
    'Crase': [
      { label: 'Crase — Toda Matéria', url: 'https://www.todamateria.com.br/crase/' },
    ],
  },
  'Atualidades': {
    'Política e economia': [
      { label: 'Política — Toda Matéria', url: 'https://www.todamateria.com.br/politica/' },
      { label: 'Economia — Toda Matéria', url: 'https://www.todamateria.com.br/economia/' },
    ],
    'Segurança pública': [
      { label: 'Segurança pública — Wikipédia', url: 'https://pt.wikipedia.org/wiki/Seguran%C3%A7a_p%C3%BAblica' },
    ],
    'Meio ambiente': [
      { label: 'Meio ambiente — Toda Matéria', url: 'https://www.todamateria.com.br/meio-ambiente/' },
    ],
    'Tecnologia': [
      { label: 'Tecnologia — Wikipédia', url: 'https://pt.wikipedia.org/wiki/Tecnologia' },
    ],
    'Eventos do Brasil': [
      { label: 'Eventos do Brasil em 2026 — Wikipédia', url: 'https://pt.wikipedia.org/wiki/2026_no_Brasil' },
      { label: 'Datas comemorativas do Brasil — Toda Matéria', url: 'https://www.todamateria.com.br/datas-comemorativas/' },
    ],
  },
  'Raciocínio Lógico': {
    'Proposições': [
      { label: 'Lógica proposicional — Wikipédia', url: 'https://pt.wikipedia.org/wiki/L%C3%B3gica_proposicional' },
    ],
    'Conectivos lógicos': [
      { label: 'Conectivo lógico — Wikipédia', url: 'https://pt.wikipedia.org/wiki/Conectivo_l%C3%B3gico' },
    ],
    'Tabelas-verdade': [
      { label: 'Tabela-verdade — Wikipédia', url: 'https://pt.wikipedia.org/wiki/Tabela-verdade' },
    ],
    'Sequências': [
      { label: 'Sequência — Wikipédia', url: 'https://pt.wikipedia.org/wiki/Sequ%C3%AAncia' },
    ],
    'Problemas de lógica': [
      { label: 'Questões de raciocínio lógico — Gran Cursos', url: 'https://blog.grancursosonline.com.br/questoes-de-raciocinio-logico-para-concurso/' },
    ],
  },
  'Informática': {
    'Hardware e software': [
      { label: 'Hardware — Wikipédia', url: 'https://pt.wikipedia.org/wiki/Hardware' },
      { label: 'Software — Wikipédia', url: 'https://pt.wikipedia.org/wiki/Software' },
    ],
    'Windows e Linux': [
      { label: 'Microsoft Windows — Wikipédia', url: 'https://pt.wikipedia.org/wiki/Microsoft_Windows' },
      { label: 'Linux — Wikipédia', url: 'https://pt.wikipedia.org/wiki/Linux' },
    ],
    'Editor de texto': [
      { label: 'Microsoft Word — Wikipédia', url: 'https://pt.wikipedia.org/wiki/Microsoft_Word' },
    ],
    'Planilhas': [
      { label: 'Planilha eletrônica — Wikipédia', url: 'https://pt.wikipedia.org/wiki/Planilha_eletr%C3%B4nica' },
    ],
    'Internet': [
      { label: 'Internet — Wikipédia', url: 'https://pt.wikipedia.org/wiki/Internet' },
    ],
  },
  'Conhecimentos sobre Fortaleza': {
    'História de Fortaleza': [
      { label: 'História de Fortaleza — Wikipédia', url: 'https://pt.wikipedia.org/wiki/Hist%C3%B3ria_de_Fortaleza' },
    ],
    'Geografia de Fortaleza': [
      { label: 'Geografia de Fortaleza — Wikipédia', url: 'https://pt.wikipedia.org/wiki/Geografia_de_Fortaleza' },
    ],
    'Aspectos sociais de Fortaleza': [
      { label: 'Conheça Fortaleza — Prefeitura de Fortaleza', url: 'https://www.fortaleza.ce.gov.br/a-cidade' },
      { label: 'Fortaleza — Wikipédia', url: 'https://pt.wikipedia.org/wiki/Fortaleza' },
    ],
    'Legislação municipal de Fortaleza': [
      { label: 'Lei Orgânica do Município — Prefeitura de Fortaleza', url: 'https://legislacao.pgm.fortaleza.ce.gov.br/index.php/Lei_Org%C3%A2nica_do_Munic%C3%ADpio' },
    ],
  },
  'Constitucional': {
    'CF, art. 1º ao 5º': [
      { label: 'Constituição Federal — Planalto', url: 'https://www.planalto.gov.br/ccivil_03/constituicao/constituicao.htm' },
    ],
    'Direitos fundamentais': [
      { label: 'Teoria Geral dos Direitos Fundamentais — Jusbrasil', url: 'https://www.jusbrasil.com.br/artigos/teoria-geral-dos-direitos-fundamentais/917640946' },
      { label: 'Constituição Federal (art. 5º) — Planalto', url: 'https://www.planalto.gov.br/ccivil_03/constituicao/constituicao.htm' },
    ],
    'Direitos sociais': [
      { label: 'Artigo 6º da CF: os Direitos Sociais — Jusbrasil', url: 'https://www.jusbrasil.com.br/artigos/artigo-6-da-constituicao-federal-brasileira-os-direitos-sociais/3080310330' },
      { label: 'Constituição Federal (art. 6º) — Planalto', url: 'https://www.planalto.gov.br/ccivil_03/constituicao/constituicao.htm' },
    ],
    'Organização do Estado': [
      { label: 'Organização do Estado na CF — Estratégia Concursos', url: 'https://www.estrategiaconcursos.com.br/blog/organizacao-do-estado/amp/' },
      { label: 'Constituição Federal (arts. 18 a 43) — Planalto', url: 'https://www.planalto.gov.br/ccivil_03/constituicao/constituicao.htm' },
    ],
    'Segurança pública — art. 144 da CF': [
      { label: 'Segurança Pública — Art. 144 CF — Jusbrasil', url: 'https://www.jusbrasil.com.br/artigos/seguranca-publica-art-144-cf/1221138700' },
      { label: 'Constituição Federal (art. 144) — Planalto', url: 'https://www.planalto.gov.br/ccivil_03/constituicao/constituicao.htm' },
    ],
  },
  'Direitos Humanos': {
    'Declaração Universal dos Direitos Humanos': [
      { label: 'Direitos Humanos e a Declaração Universal — Toda Matéria', url: 'https://www.todamateria.com.br/direitos-humanos/' },
    ],
    'CF, art. 5º — direitos fundamentais': [
      { label: 'Constituição Federal (art. 5º) — Planalto', url: 'https://www.planalto.gov.br/ccivil_03/constituicao/constituicao.htm' },
    ],
    'Direitos fundamentais na prática da Guarda': [
      { label: 'Cartilha SENASP: atuação policial e direitos humanos — gov.br/MJ', url: 'https://www.gov.br/mj/pt-br/assuntos/noticias/cartilha-orienta-policias-na-abordagem-a-grupos-em-situacao-de-vulnerabilidade-1' },
    ],
    'Uso da força e abordagem': [
      { label: 'Portaria 4.226/2010 — Diretrizes sobre o Uso da Força — SENASP', url: 'https://ead.senasp.gov.br/modulos/educacional/material_apoio/portaria_n4226-31-12-2010.pdf' },
      { label: 'Procedimentos Gerais de Abordagem — Guarda Civil Metropolitana', url: 'https://www.coderp.sp.gov.br/portal/guarda-municipal/pop-abordagem' },
    ],
  },
  'Administrativo': {
    'Princípios da Administração Pública': [
      { label: 'Princípios da Administração Pública (LIMPE) — Insper', url: 'https://www.insper.edu.br/pt/conteudos/politicas-publicas/principios-da-administracao-publica' },
    ],
    'Poderes administrativos': [
      { label: 'Poderes Administrativos — Dicionário do Concurseiro', url: 'https://dicionariodoconcurseiro.com.br/resumo-direito-administrativo-poderes-administrativos-visao-geral-e-fundamentos/' },
    ],
    'Atos administrativos': [
      { label: 'Afinal, o que é o Ato Administrativo? — Jusbrasil', url: 'https://www.jusbrasil.com.br/artigos/afinal-o-que-e-o-ato-administrativo/1340553978' },
      { label: 'Lei 9.784/1999 — Processo Administrativo — Planalto', url: 'https://www.planalto.gov.br/ccivil_03/leis/l9784.htm' },
    ],
    'Servidores públicos': [
      { label: 'Lei 8.112/1990 — Regime dos Servidores Públicos — Planalto', url: 'https://www.planalto.gov.br/ccivil_03/leis/l8112cons.htm' },
      { label: 'Constituição Federal (arts. 37 a 41) — Planalto', url: 'https://www.planalto.gov.br/ccivil_03/constituicao/constituicao.htm' },
    ],
  },
  'Penal': {
    'Crimes — conceito e classificação': [
      { label: 'Teoria do crime para concurso — SOS Concursos', url: 'https://sosconcursos.com.br/blog/direito-penal/teoria-do-crime/' },
    ],
    'Dolo e culpa': [
      { label: 'Diferença entre Dolo e Culpa — Jusbrasil', url: 'https://www.jusbrasil.com.br/artigos/diferenca-entre-dolo-e-culpa-no-direito-penal/832670241' },
      { label: 'Teoria do crime: dolo e culpa — SOS Concursos', url: 'https://sosconcursos.com.br/blog/direito-penal/teoria-do-crime/' },
    ],
    'Tipos de crime': [
      { label: 'Classificação dos Crimes — Jusbrasil', url: 'https://www.jusbrasil.com.br/artigos/classificacao-dos-crimes/582645746' },
    ],
  },
  'Processo Penal': {
    'Processo Penal — inquérito e ação penal': [
      { label: 'Inquérito, ação penal, provas e procedimentos — Cursa', url: 'https://cursa.app/pt/pagina/processo-penal-para-analista-judiciario-inquerito-acao-penal-provas-e-procedimentos' },
      { label: 'Código de Processo Penal — Planalto', url: 'https://www.planalto.gov.br/ccivil_03/decreto-lei/del3689compilado.htm' },
    ],
    'Prisão e flagrante': [
      { label: 'Prisão Provisória: flagrante, preventiva e mais — Jusbrasil', url: 'https://www.jusbrasil.com.br/artigos/resumo-prisao-provisoria-flagrante-preventiva-domiciliar-temporaria-e-medidas-cautelares/692158145' },
    ],
    'Processo Penal — provas e procedimentos': [
      { label: 'Provas no processo penal — SOS Concursos', url: 'https://sosconcursos.com.br/blog/direito-processual-penal/provas-no-processo-penal/' },
      { label: 'Inquérito, ação penal, provas e procedimentos — Cursa', url: 'https://cursa.app/pt/pagina/processo-penal-para-analista-judiciario-inquerito-acao-penal-provas-e-procedimentos' },
    ],
  },
  'Legislação Específica': {
    'Lei 13.022/2014 — Estatuto das Guardas Municipais': [
      { label: 'Lei 13.022/2014 — Planalto', url: 'https://www.planalto.gov.br/ccivil_03/_ato2011-2014/2014/lei/l13022.htm' },
    ],
    'Lei 13.675/2018 — SUSP': [
      { label: 'Lei 13.675/2018 — Planalto', url: 'https://www.planalto.gov.br/ccivil_03/_ato2015-2018/2018/lei/l13675.htm' },
    ],
    'CTB — Código de Trânsito Brasileiro': [
      { label: 'Lei 9.503/1997 (CTB) — Planalto', url: 'https://www.planalto.gov.br/ccivil_03/leis/l9503compilado.htm' },
    ],
    'Lei de Drogas — Lei 11.343/2006': [
      { label: 'Lei 11.343/2006 — Planalto', url: 'https://www.planalto.gov.br/ccivil_03/_ato2004-2006/2006/lei/l11343.htm' },
    ],
    'Maria da Penha — Lei 11.340/2006': [
      { label: 'Lei 11.340/2006 — Planalto', url: 'https://www.planalto.gov.br/ccivil_03/_ato2004-2006/2006/lei/l11340.htm' },
    ],
    'ECA — Lei 8.069/1990': [
      { label: 'Lei 8.069/1990 (ECA) — Planalto', url: 'https://www.planalto.gov.br/ccivil_03/leis/l8069.htm' },
    ],
  },
};

// ---------------------------------------------------------------------------
// Helpers de consulta — mesma assinatura nos dois backends
// ---------------------------------------------------------------------------
function toSqlitePlaceholders(sql) {
  return sql.replace(/\$\d+/g, '?');
}

async function all(sql, params = [], client = null) {
  if (USE_PG) {
    const res = client ? await client.query(sql, params) : await pool.query(sql, params);
    return res.rows;
  }
  return sqliteDb.prepare(toSqlitePlaceholders(sql)).all(...params);
}

async function get(sql, params = [], client = null) {
  const rows = await all(sql, params, client);
  return rows[0];
}

async function run(sql, params = [], client = null) {
  if (USE_PG) {
    const res = client ? await client.query(sql, params) : await pool.query(sql, params);
    return { id: res.rows && res.rows[0] ? res.rows[0].id : undefined, changes: res.rowCount };
  }
  const info = sqliteDb.prepare(toSqlitePlaceholders(sql)).run(...params);
  return { id: info.lastInsertRowid, changes: info.changes };
}

async function exec(sql) {
  if (USE_PG) {
    await pool.query(sql);
    return;
  }
  sqliteDb.exec(sql);
}

// ---------------------------------------------------------------------------
// Schema
// ---------------------------------------------------------------------------
const SCHEMA_PG = `
  CREATE TABLE IF NOT EXISTS users (
    id SERIAL PRIMARY KEY,
    name TEXT NOT NULL,
    email TEXT NOT NULL UNIQUE,
    password_hash TEXT NOT NULL,
    is_admin INTEGER NOT NULL DEFAULT 0,
    access_expires_at TEXT NOT NULL,
    study_days TEXT,
    study_start_time TEXT,
    age INTEGER,
    interests TEXT,
    created_at TIMESTAMPTZ NOT NULL DEFAULT now()
  );
  CREATE TABLE IF NOT EXISTS topics (
    id SERIAL PRIMARY KEY,
    subject TEXT NOT NULL,
    title TEXT NOT NULL,
    order_index INTEGER NOT NULL,
    links TEXT NOT NULL DEFAULT '',
    UNIQUE(subject, order_index)
  );
  CREATE TABLE IF NOT EXISTS error_items (
    id SERIAL PRIMARY KEY,
    user_id INTEGER NOT NULL,
    log_date TEXT NOT NULL,
    note TEXT NOT NULL,
    resolved INTEGER NOT NULL DEFAULT 0,
    created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    UNIQUE(user_id, log_date, note)
  );
  CREATE TABLE IF NOT EXISTS flashcard_reviews (
    user_id INTEGER NOT NULL,
    card_id TEXT NOT NULL,
    streak INTEGER NOT NULL DEFAULT 0,
    wrongs INTEGER NOT NULL DEFAULT 0,
    next_review TEXT,
    learned INTEGER NOT NULL DEFAULT 0,
    updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    PRIMARY KEY (user_id, card_id)
  );
  CREATE TABLE IF NOT EXISTS user_progress (
    user_id INTEGER NOT NULL,
    subject TEXT NOT NULL,
    next_index INTEGER NOT NULL DEFAULT 0,
    PRIMARY KEY (user_id, subject)
  );
  CREATE TABLE IF NOT EXISTS study_logs (
    id SERIAL PRIMARY KEY,
    user_id INTEGER NOT NULL,
    date TEXT NOT NULL,
    topic TEXT NOT NULL DEFAULT '',
    questions_done INTEGER NOT NULL DEFAULT 0,
    questions_correct INTEGER NOT NULL DEFAULT 0,
    errors_note TEXT NOT NULL DEFAULT '',
    kind TEXT NOT NULL DEFAULT 'estudo',
    created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    UNIQUE(user_id, date)
  );
  CREATE TABLE IF NOT EXISTS questions (
    id TEXT PRIMARY KEY,
    subject TEXT NOT NULL,
    topic TEXT NOT NULL,
    type TEXT NOT NULL,
    statement TEXT NOT NULL,
    options TEXT NOT NULL,
    answer INTEGER NOT NULL,
    explanation TEXT NOT NULL DEFAULT '',
    source TEXT NOT NULL DEFAULT ''
  );
  CREATE TABLE IF NOT EXISTS question_answers (
    user_id INTEGER NOT NULL,
    question_id TEXT NOT NULL,
    correct INTEGER NOT NULL,
    attempts INTEGER NOT NULL DEFAULT 0,
    updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    PRIMARY KEY (user_id, question_id)
  );
  -- Histórico de tentativas (uma linha por resposta): alimenta o
  -- preenchimento automático do registro do dia. question_answers guarda
  -- só a última tentativa de cada questão, sem data por tentativa.
  CREATE TABLE IF NOT EXISTS question_attempt_events (
    id SERIAL PRIMARY KEY,
    user_id INTEGER NOT NULL,
    question_id TEXT NOT NULL,
    correct INTEGER NOT NULL,
    log_date TEXT NOT NULL,
    answered_at TIMESTAMPTZ NOT NULL DEFAULT now()
  );
  -- Questão do dia: uma resposta por aluno por dia (a alternativa
  -- escolhida fica guardada para mostrar o estado respondido ao reabrir).
  CREATE TABLE IF NOT EXISTS daily_question_answers (
    user_id INTEGER NOT NULL,
    log_date TEXT NOT NULL,
    question_id TEXT NOT NULL,
    chosen INTEGER NOT NULL,
    correct INTEGER NOT NULL,
    answered_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    PRIMARY KEY (user_id, log_date)
  );
  -- Configurações gerais da plataforma (chave/valor). Hoje guarda a data
  -- da prova da "Reta final" (exam_date, YYYY-MM-DD); sem linha = edital
  -- ainda não saiu e a reta final fica em modo de espera.
  CREATE TABLE IF NOT EXISTS settings (
    key TEXT PRIMARY KEY,
    value TEXT
  );
  -- Sessões de login (connect-pg-simple): a sessão fica no Postgres e
  -- sobrevive a reinícios e redeploys. Criada junto com o resto do schema.
  CREATE TABLE IF NOT EXISTS session (
    sid VARCHAR NOT NULL COLLATE "default",
    sess JSON NOT NULL,
    expire TIMESTAMP(6) NOT NULL,
    PRIMARY KEY (sid)
  );
  CREATE INDEX IF NOT EXISTS IDX_session_expire ON session (expire);
`;

const SCHEMA_SQLITE = `
  CREATE TABLE IF NOT EXISTS users (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    name TEXT NOT NULL,
    email TEXT NOT NULL UNIQUE,
    password_hash TEXT NOT NULL,
    is_admin INTEGER NOT NULL DEFAULT 0,
    access_expires_at TEXT NOT NULL,
    study_days TEXT,
    study_start_time TEXT,
    age INTEGER,
    interests TEXT,
    created_at TEXT NOT NULL DEFAULT (datetime('now'))
  );
  CREATE TABLE IF NOT EXISTS topics (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    subject TEXT NOT NULL,
    title TEXT NOT NULL,
    order_index INTEGER NOT NULL,
    links TEXT NOT NULL DEFAULT '',
    UNIQUE(subject, order_index)
  );
  CREATE TABLE IF NOT EXISTS error_items (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    user_id INTEGER NOT NULL,
    log_date TEXT NOT NULL,
    note TEXT NOT NULL,
    resolved INTEGER NOT NULL DEFAULT 0,
    created_at TEXT NOT NULL DEFAULT (datetime('now')),
    UNIQUE(user_id, log_date, note),
    FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
  );
  CREATE TABLE IF NOT EXISTS flashcard_reviews (
    user_id INTEGER NOT NULL,
    card_id TEXT NOT NULL,
    streak INTEGER NOT NULL DEFAULT 0,
    wrongs INTEGER NOT NULL DEFAULT 0,
    next_review TEXT,
    learned INTEGER NOT NULL DEFAULT 0,
    updated_at TEXT NOT NULL DEFAULT (datetime('now')),
    PRIMARY KEY (user_id, card_id),
    FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
  );
  CREATE TABLE IF NOT EXISTS user_progress (
    user_id INTEGER NOT NULL,
    subject TEXT NOT NULL,
    next_index INTEGER NOT NULL DEFAULT 0,
    PRIMARY KEY (user_id, subject),
    FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
  );
  CREATE TABLE IF NOT EXISTS study_logs (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    user_id INTEGER NOT NULL,
    date TEXT NOT NULL,
    topic TEXT NOT NULL DEFAULT '',
    questions_done INTEGER NOT NULL DEFAULT 0,
    questions_correct INTEGER NOT NULL DEFAULT 0,
    errors_note TEXT NOT NULL DEFAULT '',
    kind TEXT NOT NULL DEFAULT 'estudo',
    created_at TEXT NOT NULL DEFAULT (datetime('now')),
    updated_at TEXT NOT NULL DEFAULT (datetime('now')),
    UNIQUE(user_id, date),
    FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
  );
  CREATE TABLE IF NOT EXISTS questions (
    id TEXT PRIMARY KEY,
    subject TEXT NOT NULL,
    topic TEXT NOT NULL,
    type TEXT NOT NULL,
    statement TEXT NOT NULL,
    options TEXT NOT NULL,
    answer INTEGER NOT NULL,
    explanation TEXT NOT NULL DEFAULT '',
    source TEXT NOT NULL DEFAULT ''
  );
  CREATE TABLE IF NOT EXISTS question_answers (
    user_id INTEGER NOT NULL,
    question_id TEXT NOT NULL,
    correct INTEGER NOT NULL,
    attempts INTEGER NOT NULL DEFAULT 0,
    updated_at TEXT NOT NULL DEFAULT (datetime('now')),
    PRIMARY KEY (user_id, question_id),
    FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
  );
  -- Histórico de tentativas (uma linha por resposta): alimenta o
  -- preenchimento automático do registro do dia. question_answers guarda
  -- só a última tentativa de cada questão, sem data por tentativa.
  CREATE TABLE IF NOT EXISTS question_attempt_events (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    user_id INTEGER NOT NULL,
    question_id TEXT NOT NULL,
    correct INTEGER NOT NULL,
    log_date TEXT NOT NULL,
    answered_at TEXT NOT NULL DEFAULT (datetime('now')),
    FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
  );
  -- Questão do dia: uma resposta por aluno por dia (a alternativa
  -- escolhida fica guardada para mostrar o estado respondido ao reabrir).
  CREATE TABLE IF NOT EXISTS daily_question_answers (
    user_id INTEGER NOT NULL,
    log_date TEXT NOT NULL,
    question_id TEXT NOT NULL,
    chosen INTEGER NOT NULL,
    correct INTEGER NOT NULL,
    answered_at TEXT NOT NULL DEFAULT (datetime('now')),
    PRIMARY KEY (user_id, log_date),
    FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
  );
  -- Configurações gerais da plataforma (chave/valor). Hoje guarda a data
  -- da prova da "Reta final" (exam_date, YYYY-MM-DD); sem linha = edital
  -- ainda não saiu e a reta final fica em modo de espera.
  CREATE TABLE IF NOT EXISTS settings (
    key TEXT PRIMARY KEY,
    value TEXT
  );
`;

// ---------------------------------------------------------------------------
// Sincronização dos 51 tópicos com a tabela (idempotente, roda a cada boot)
// ---------------------------------------------------------------------------
// Garante que o banco tenha exatamente os tópicos de TOPICS, na ordem certa,
// mesmo que o banco já exista de uma versão anterior com menos tópicos.
// Não apaga progresso: só insere os tópicos que faltam, corrige a ordem e
// remove os que saíram do roteiro. Os índices são deslocados temporariamente
// para não violar a unicidade de (subject, order_index) durante a sincronização.
async function syncTopics() {
  const expected = [];
  for (const [subject, titles] of Object.entries(TOPICS)) {
    titles.forEach((title, i) => expected.push({ subject, title, order: i }));
  }
  const expectedKeys = new Set(expected.map((t) => `${t.subject}|||${t.title}`));

  const runCore = async (q) => {
    const existing = await q.all('SELECT id, subject, title FROM topics');
    for (const row of existing) {
      if (!expectedKeys.has(`${row.subject}|||${row.title}`)) {
        await q.run('DELETE FROM topics WHERE id = $1', [row.id]);
      }
    }
    // Desloca os índices para liberar os slots 0..n de cada matéria.
    await q.run('UPDATE topics SET order_index = order_index + 10000');
    // Insere os que faltam e acerta a ordem e os links de todos.
    for (const t of expected) {
      const linksJson = JSON.stringify((TOPIC_LINKS[t.subject] && TOPIC_LINKS[t.subject][t.title]) || []);
      const row = await q.get('SELECT id FROM topics WHERE subject = $1 AND title = $2', [t.subject, t.title]);
      if (!row) {
        await q.run('INSERT INTO topics (subject, title, order_index, links) VALUES ($1, $2, $3, $4)', [t.subject, t.title, t.order, linksJson]);
      } else {
        await q.run('UPDATE topics SET order_index = $1, links = $2 WHERE id = $3', [t.order, linksJson, row.id]);
      }
    }
  };

  if (USE_PG) {
    const client = await pool.connect();
    try {
      await client.query('BEGIN');
      await runCore({
        all: (sql, params) => all(sql, params, client),
        get: (sql, params) => get(sql, params, client),
        run: (sql, params) => run(sql, params, client),
      });
      await client.query('COMMIT');
    } catch (err) {
      await client.query('ROLLBACK');
      throw err;
    } finally {
      client.release();
    }
  } else {
    sqliteDb.exec('BEGIN');
    try {
      await runCore({ all, get, run });
      sqliteDb.exec('COMMIT');
    } catch (err) {
      sqliteDb.exec('ROLLBACK');
      throw err;
    }
  }
}

// ---------------------------------------------------------------------------
// Sincronização do banco de questões com data/questions.json (idempotente)
// ---------------------------------------------------------------------------
// Igual ao syncTopics: insere as questões que faltam e atualiza as que
// mudaram (comparadas por id). Não apaga questões — o histórico de respostas
// (question_answers) de cada aluno é preservado. Se o arquivo estiver
// ausente ou inválido, só avisa no log e o servidor sobe sem questões;
// o conteúdo é validado à parte por scripts/validate-questions.mjs.
function loadQuestionsFile() {
  const filePath = path.join(__dirname, 'data', 'questions.json');
  try {
    const parsed = JSON.parse(fs.readFileSync(filePath, 'utf8'));
    if (!Array.isArray(parsed)) {
      console.warn('[AVISO] data/questions.json não é um array — nenhuma questão sincronizada.');
      return [];
    }
    return parsed;
  } catch (err) {
    console.warn(`[AVISO] Não consegui ler data/questions.json (${err.code || err.message}) — nenhuma questão sincronizada.`);
    return [];
  }
}

async function syncQuestions() {
  const questions = loadQuestionsFile();

  const runCore = async (q) => {
    const existing = await q.all('SELECT * FROM questions');
    const byId = new Map(existing.map((row) => [row.id, row]));
    let inserted = 0;
    let updated = 0;
    const missing = [];
    for (const item of questions) {
      if (!item || typeof item.id !== 'string' || !item.id) continue;
      const optionsJson = JSON.stringify(Array.isArray(item.options) ? item.options : []);
      const row = byId.get(item.id);
      if (!row) {
        missing.push([item, optionsJson]);
      } else if (
        row.subject !== item.subject || row.topic !== item.topic || row.type !== item.type ||
        row.statement !== item.statement || row.options !== optionsJson ||
        row.answer !== item.answer || row.explanation !== (item.explanation || '') ||
        row.source !== (item.source || '')
      ) {
        await q.run(
          'UPDATE questions SET subject = $1, topic = $2, type = $3, statement = $4, options = $5, answer = $6, explanation = $7, source = $8 WHERE id = $9',
          [item.subject || '', item.topic || '', item.type || '', item.statement || '', optionsJson, item.answer || 0, item.explanation || '', item.source || '', item.id]
        );
        updated++;
      }
    }
    // Inserção em lote (100 por vez): 1.502 INSERTs um a um travavam o boot
    // no primeiro deploy (cada um é uma viagem de ida e volta ao banco).
    for (let i = 0; i < missing.length; i += 100) {
      const chunk = missing.slice(i, i + 100);
      const placeholders = chunk.map((_, j) => {
        const b = j * 9;
        return `($${b + 1}, $${b + 2}, $${b + 3}, $${b + 4}, $${b + 5}, $${b + 6}, $${b + 7}, $${b + 8}, $${b + 9})`;
      }).join(', ');
      const params = chunk.flatMap(([item, optionsJson]) => [
        item.id, item.subject || '', item.topic || '', item.type || '', item.statement || '',
        optionsJson, item.answer || 0, item.explanation || '', item.source || '',
      ]);
      await q.run(
        `INSERT INTO questions (id, subject, topic, type, statement, options, answer, explanation, source) VALUES ${placeholders}`,
        params
      );
      inserted += chunk.length;
    }
    if (inserted > 0 || updated > 0) {
      console.log(`[questões] sincronizadas: ${inserted} novas, ${updated} atualizadas (${questions.length} no arquivo).`);
    }
  };

  if (USE_PG) {
    const client = await pool.connect();
    try {
      await client.query('BEGIN');
      await runCore({
        all: (sql, params) => all(sql, params, client),
        get: (sql, params) => get(sql, params, client),
        run: (sql, params) => run(sql, params, client),
      });
      await client.query('COMMIT');
    } catch (err) {
      await client.query('ROLLBACK');
      throw err;
    } finally {
      client.release();
    }
  } else {
    sqliteDb.exec('BEGIN');
    try {
      await runCore({ all, get, run });
      sqliteDb.exec('COMMIT');
    } catch (err) {
      sqliteDb.exec('ROLLBACK');
      throw err;
    }
  }
}

async function init() {
  await exec(USE_PG ? SCHEMA_PG : SCHEMA_SQLITE);
  // Migração leve: bancos criados antes da coluna `links` (ex.: o Neon em
  // produção) ganham a coluna sem apagar nada.
  if (USE_PG) {
    await pool.query(`ALTER TABLE topics ADD COLUMN IF NOT EXISTS links TEXT NOT NULL DEFAULT ''`);
  } else {
    const cols = sqliteDb.prepare('PRAGMA table_info(topics)').all();
    if (!cols.some((c) => c.name === 'links')) {
      sqliteDb.exec(`ALTER TABLE topics ADD COLUMN links TEXT NOT NULL DEFAULT ''`);
    }
  }
  // Migração leve: bancos criados antes da coluna `kind` (simulado de sábado)
  // ganham a coluna sem apagar nada.
  if (USE_PG) {
    await pool.query(`ALTER TABLE study_logs ADD COLUMN IF NOT EXISTS kind TEXT NOT NULL DEFAULT 'estudo'`);
  } else {
    const logCols = sqliteDb.prepare('PRAGMA table_info(study_logs)').all();
    if (!logCols.some((c) => c.name === 'kind')) {
      sqliteDb.exec(`ALTER TABLE study_logs ADD COLUMN kind TEXT NOT NULL DEFAULT 'estudo'`);
    }
  }
  // Migração leve: bancos criados antes da rotina ("Minha rotina") ganham
  // as colunas novas em users, sem apagar nada. As colunas nascem NULL:
  // NULL = rotina nunca salva (o app usa os padrões seg–sáb, 21h30).
  const ROUTINE_COLUMNS = [
    { name: 'study_days', type: 'TEXT' },
    { name: 'study_start_time', type: 'TEXT' },
    { name: 'age', type: 'INTEGER' },
    { name: 'interests', type: 'TEXT' },
  ];
  if (USE_PG) {
    for (const col of ROUTINE_COLUMNS) {
      await pool.query(`ALTER TABLE users ADD COLUMN IF NOT EXISTS ${col.name} ${col.type}`);
    }
  } else {
    const userCols = sqliteDb.prepare('PRAGMA table_info(users)').all();
    for (const col of ROUTINE_COLUMNS) {
      if (!userCols.some((c) => c.name === col.name)) {
        sqliteDb.exec(`ALTER TABLE users ADD COLUMN ${col.name} ${col.type}`);
      }
    }
  }
  await syncTopics();
  await syncQuestions();
}

// Pronto quando o schema existe e os 51 tópicos estão sincronizados.
// O servidor só começa a ouvir depois disso (server.js aguarda `ready`).
const ready = init();

// ---------------------------------------------------------------------------
// "Minha rotina" — rotina de estudo de cada aluno (dias, horário, idade,
// matérias de interesse). As colunas nascem NULL no banco: NULL em
// study_days = rotina nunca salva. parseRoutine devolve os padrões nesses
// casos (seg–sáb, 21h30) e hasRoutine = false.
// ---------------------------------------------------------------------------
const DEFAULT_STUDY_DAYS = [1, 2, 3, 4, 5, 6];
const DEFAULT_STUDY_START_TIME = '21:30';

function parseJsonArray(value, fallback) {
  if (value == null) return fallback;
  if (Array.isArray(value)) return value;
  try {
    const parsed = JSON.parse(value);
    return Array.isArray(parsed) ? parsed : fallback;
  } catch (e) {
    return fallback;
  }
}

function parseRoutine(row) {
  const r = row || {};
  const hasRoutine = r.study_days != null;
  const studyDays = hasRoutine
    ? parseJsonArray(r.study_days, DEFAULT_STUDY_DAYS).filter((d) => Number.isInteger(d) && d >= 0 && d <= 6)
    : DEFAULT_STUDY_DAYS;
  return {
    studyDays: studyDays.length > 0 ? studyDays : DEFAULT_STUDY_DAYS,
    studyStartTime: typeof r.study_start_time === 'string' && /^([01]\d|2[0-3]):[0-5]\d$/.test(r.study_start_time)
      ? r.study_start_time
      : DEFAULT_STUDY_START_TIME,
    age: r.age == null ? null : Number(r.age),
    interests: parseJsonArray(r.interests, []).filter((s) => typeof s === 'string'),
    hasRoutine,
  };
}

async function topicsFor(subject) {
  const rows = await all('SELECT title FROM topics WHERE subject = $1 ORDER BY order_index ASC', [subject]);
  return rows.map((r) => r.title);
}

// Links gratuitos de estudo de um tópico (vindos do banco, via syncTopics).
async function topicLinksFor(subject, title) {
  const row = await get('SELECT links FROM topics WHERE subject = $1 AND title = $2', [subject, title]);
  if (!row || !row.links) return [];
  try {
    const arr = JSON.parse(row.links);
    return Array.isArray(arr) ? arr : [];
  } catch (e) {
    return [];
  }
}

async function nextTopicFor(userId, subject) {
  const titles = await topicsFor(subject);
  if (titles.length === 0) return null;
  const row = await get('SELECT next_index FROM user_progress WHERE user_id = $1 AND subject = $2', [userId, subject]);
  const idx = row ? row.next_index % titles.length : 0;
  return { title: titles[idx], index: idx, total: titles.length };
}

async function advanceTopic(userId, subject) {
  const titles = await topicsFor(subject);
  if (titles.length === 0) return null;
  const row = await get('SELECT next_index FROM user_progress WHERE user_id = $1 AND subject = $2', [userId, subject]);
  const current = row ? row.next_index : 0;
  const next = (current + 1) % titles.length;
  await run(
    `INSERT INTO user_progress (user_id, subject, next_index)
     VALUES ($1, $2, $3)
     ON CONFLICT(user_id, subject) DO UPDATE SET next_index = EXCLUDED.next_index`,
    [userId, subject, next]
  );
  return {
    studied: titles[current % titles.length],
    next: titles[next],
    nextIndex: next,
    total: titles.length,
    cycled: next === 0,
  };
}

module.exports = {
  db: { all, get, run, exec },
  TOPICS,
  TOPIC_LINKS,
  WEEK_PLAN,
  WEEKLY_QUESTION_GOAL,
  parseRoutine,
  DEFAULT_STUDY_DAYS,
  DEFAULT_STUDY_START_TIME,
  topicsFor,
  topicLinksFor,
  nextTopicFor,
  advanceTopic,
  syncQuestions,
  ready,
  USE_PG,
  pgPool: pool,
};
