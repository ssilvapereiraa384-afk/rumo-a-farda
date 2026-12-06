'use strict';
/**
 * Rumo à Farda — banco de dados (SQLite, módulo nativo node:sqlite).
 *
 * Tabelas:
 *  - users: contas (email + senha com hash, flag de admin, validade do acesso)
 *  - topics: os 51 tópicos do plano GMF, em ordem, por matéria
 *  - user_progress: próximo tópico a estudar, por usuário e por matéria
 *  - study_logs: um registro por usuário e por dia (questões feitas/acertos,
 *    caderno de erros)
 */
const path = require('node:path');
const fs = require('node:fs');
const { DatabaseSync } = require('node:sqlite');

const DB_PATH = process.env.DB_PATH || path.join(__dirname, 'rumo-a-farda.db');
const db = new DatabaseSync(DB_PATH);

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
// Schema
// ---------------------------------------------------------------------------
db.exec(`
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
`);

// ---------------------------------------------------------------------------
// Sincronização dos 51 tópicos com a tabela (idempotente, roda a cada boot)
// ---------------------------------------------------------------------------
// Garante que o banco tenha exatamente os tópicos de TOPICS, na ordem certa,
// mesmo que o arquivo do banco já exista de uma versão anterior com menos
// tópicos (o seed antigo só rodava quando a tabela estava vazia, então bancos
// criados antes não recebiam os tópicos novos). Não apaga progresso: só
// insere os tópicos que faltam, corrige a ordem e remove os que saíram do
// roteiro. Os índices são deslocados temporariamente para não violar a
// unicidade de (subject, order_index) durante a sincronização.
function syncTopics() {
  const expected = [];
  for (const [subject, titles] of Object.entries(TOPICS)) {
    titles.forEach((title, i) => expected.push({ subject, title, order: i }));
  }
  const expectedKeys = new Set(expected.map((t) => `${t.subject}|||${t.title}`));
  const findByKey = db.prepare('SELECT id FROM topics WHERE subject = ? AND title = ?');
  const insertTopic = db.prepare('INSERT INTO topics (subject, title, order_index) VALUES (?, ?, ?)');
  const deleteTopic = db.prepare('DELETE FROM topics WHERE id = ?');
  const shiftOrders = db.prepare('UPDATE topics SET order_index = order_index + 10000');
  const setOrder = db.prepare('UPDATE topics SET order_index = ? WHERE id = ?');
  // node:sqlite não tem db.transaction() — transação manual via BEGIN/COMMIT.
  db.exec('BEGIN');
  try {
    // 1. Remove tópicos que não existem mais no roteiro.
    const existing = db.prepare('SELECT id, subject, title FROM topics').all();
    for (const row of existing) {
      if (!expectedKeys.has(`${row.subject}|||${row.title}`)) deleteTopic.run(row.id);
    }
    // 2. Desloca os índices para liberar os slots 0..n de cada matéria.
    shiftOrders.run();
    // 3. Insere os que faltam e acerta a ordem de todos.
    for (const t of expected) {
      const row = findByKey.get(t.subject, t.title);
      if (!row) insertTopic.run(t.subject, t.title, t.order);
      else setOrder.run(t.order, row.id);
    }
    db.exec('COMMIT');
  } catch (err) {
    db.exec('ROLLBACK');
    throw err;
  }
}
syncTopics();

function topicsFor(subject) {
  return db
    .prepare('SELECT title FROM topics WHERE subject = ? ORDER BY order_index ASC')
    .all(subject)
    .map((r) => r.title);
}

function nextTopicFor(userId, subject) {
  const titles = topicsFor(subject);
  if (titles.length === 0) return null;
  const row = db
    .prepare('SELECT next_index FROM user_progress WHERE user_id = ? AND subject = ?')
    .get(userId, subject);
  const idx = row ? row.next_index % titles.length : 0;
  return { title: titles[idx], index: idx, total: titles.length };
}

function advanceTopic(userId, subject) {
  const titles = topicsFor(subject);
  if (titles.length === 0) return null;
  const row = db
    .prepare('SELECT next_index FROM user_progress WHERE user_id = ? AND subject = ?')
    .get(userId, subject);
  const current = row ? row.next_index : 0;
  const next = (current + 1) % titles.length;
  db.prepare(
    `INSERT INTO user_progress (user_id, subject, next_index)
     VALUES (?, ?, ?)
     ON CONFLICT(user_id, subject) DO UPDATE SET next_index = excluded.next_index`
  ).run(userId, subject, next);
  return {
    studied: titles[current % titles.length],
    next: titles[next],
    nextIndex: next,
    total: titles.length,
    cycled: next === 0,
  };
}

module.exports = {
  db,
  TOPICS,
  WEEK_PLAN,
  WEEKLY_QUESTION_GOAL,
  topicsFor,
  nextTopicFor,
  advanceTopic,
};
