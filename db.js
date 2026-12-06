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
    created_at TIMESTAMPTZ NOT NULL DEFAULT now()
  );
  CREATE TABLE IF NOT EXISTS topics (
    id SERIAL PRIMARY KEY,
    subject TEXT NOT NULL,
    title TEXT NOT NULL,
    order_index INTEGER NOT NULL,
    UNIQUE(subject, order_index)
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
    created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    UNIQUE(user_id, date)
  );
`;

const SCHEMA_SQLITE = `
  CREATE TABLE IF NOT EXISTS users (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    name TEXT NOT NULL,
    email TEXT NOT NULL UNIQUE,
    password_hash TEXT NOT NULL,
    is_admin INTEGER NOT NULL DEFAULT 0,
    access_expires_at TEXT NOT NULL,
    created_at TEXT NOT NULL DEFAULT (datetime('now'))
  );
  CREATE TABLE IF NOT EXISTS topics (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    subject TEXT NOT NULL,
    title TEXT NOT NULL,
    order_index INTEGER NOT NULL,
    UNIQUE(subject, order_index)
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
    created_at TEXT NOT NULL DEFAULT (datetime('now')),
    updated_at TEXT NOT NULL DEFAULT (datetime('now')),
    UNIQUE(user_id, date),
    FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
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
    // Insere os que faltam e acerta a ordem de todos.
    for (const t of expected) {
      const row = await q.get('SELECT id FROM topics WHERE subject = $1 AND title = $2', [t.subject, t.title]);
      if (!row) {
        await q.run('INSERT INTO topics (subject, title, order_index) VALUES ($1, $2, $3)', [t.subject, t.title, t.order]);
      } else {
        await q.run('UPDATE topics SET order_index = $1 WHERE id = $2', [t.order, row.id]);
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

async function init() {
  await exec(USE_PG ? SCHEMA_PG : SCHEMA_SQLITE);
  await syncTopics();
}

// Pronto quando o schema existe e os 51 tópicos estão sincronizados.
// O servidor só começa a ouvir depois disso (server.js aguarda `ready`).
const ready = init();

async function topicsFor(subject) {
  const rows = await all('SELECT title FROM topics WHERE subject = $1 ORDER BY order_index ASC', [subject]);
  return rows.map((r) => r.title);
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
  WEEK_PLAN,
  WEEKLY_QUESTION_GOAL,
  topicsFor,
  nextTopicFor,
  advanceTopic,
  ready,
  USE_PG,
};
