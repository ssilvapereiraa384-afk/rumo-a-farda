'use strict';
/**
 * Rumo à Farda — plataforma de acompanhamento de estudos GMF Fortaleza.
 * Acesso de 1 ano por R$ 99,90. Login por email + senha, dados por usuário.
 *
 * Para rodar:  npm install && npm start   (http://localhost:3000)
 * Variáveis de ambiente:
 *   PORT            porta do servidor (padrão 3000)
 *   SESSION_SECRET  segredo da sessão (obrigatório em produção)
 *   ADMIN_EMAIL     email que nasce como admin (o primeiro cadastro também vira admin)
 *   DATABASE_URL    URL do Postgres (Neon) — quando definida, o banco é o
 *                   Postgres e os dados sobrevivem a redeploys. Sem ela, usa
 *                   SQLite local (só para desenvolvimento).
 *   DB_PATH         caminho do arquivo SQLite (padrão ./rumo-a-farda.db)
 */
const express = require('express');
const session = require('express-session');
const bcrypt = require('bcryptjs');
const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const { db, TOPICS, WEEK_PLAN, nextTopicFor, topicLinksFor, advanceTopic, ready, parseRoutine, USE_PG, pgPool } = require('./db');

const app = express();
const PORT = process.env.PORT || 3000;

const SESSION_SECRET = process.env.SESSION_SECRET || 'dev-secret-trocar-em-producao';
if (!process.env.SESSION_SECRET) {
  console.warn('[AVISO] SESSION_SECRET não definido — usando segredo de desenvolvimento. Defina um segredo forte em produção.');
}

app.use(express.json());
app.use(express.urlencoded({ extended: false }));
// Sessões: em produção (DATABASE_URL) ficam no Postgres (connect-pg-simple)
// e sobrevivem a reinícios e redeploys. Em dev local (SQLite) continua o
// MemoryStore padrão. A tabela "session" é criada pelo schema em db.js.
const pgSessionStore = USE_PG
  ? new (require('connect-pg-simple')(session))({
      pool: pgPool,
      tableName: 'session',
      createTableIfMissing: true,
    })
  : null;
app.use(
  session({
    store: pgSessionStore || undefined,
    secret: SESSION_SECRET,
    resave: false,
    saveUninitialized: false,
    cookie: { httpOnly: true, sameSite: 'lax', maxAge: 30 * 24 * 60 * 60 * 1000 }, // 30 dias: abre a tabela sem pedir senha de novo
  })
);
app.use(express.static(path.join(__dirname, 'public')));

// ---------------------------------------------------------------------------
// Datas — tudo no horário de Fortaleza (America/Sao_Paulo = UTC-3, sem DST)
// ---------------------------------------------------------------------------
function spParts(date = new Date()) {
  const sp = new Date(date.getTime() - 3 * 60 * 60 * 1000);
  return {
    date: sp.toISOString().slice(0, 10), // YYYY-MM-DD
    weekday: sp.getUTCDay(), // 0 = domingo ... 6 = sábado
  };
}

function mondayOfWeek(dateStr) {
  const d = new Date(`${dateStr}T12:00:00Z`);
  const dow = d.getUTCDay(); // 0 dom ... 6 sáb
  const diff = dow === 0 ? -6 : 1 - dow; // volta até a segunda
  d.setUTCDate(d.getUTCDate() + diff);
  return d.toISOString().slice(0, 10);
}

function addDays(dateStr, n) {
  const d = new Date(`${dateStr}T12:00:00Z`);
  d.setUTCDate(d.getUTCDate() + n);
  return d.toISOString().slice(0, 10);
}

// Data de visualização (?date=YYYY-MM-DD na navegação HOJE): tem que ser uma
// data real e estar até 60 dias de hoje. Devolve null quando inválida.
function parseViewDate(q, todayStr) {
  if (typeof q !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(q)) return null;
  const d = new Date(`${q}T12:00:00Z`);
  if (Number.isNaN(d.getTime()) || d.toISOString().slice(0, 10) !== q) return null;
  const diff = Math.round((d - new Date(`${todayStr}T12:00:00Z`)) / 86400000);
  if (Math.abs(diff) > 60) return null;
  return { date: q, weekday: d.getUTCDay() };
}

// Sequência atual de dias de estudo — mesma regra do app do aluno
// (public/app.js computeStreak): conta para trás a partir de hoje;
// domingo nunca quebra a sequência; um dia de segunda a sábado sem
// registro zera. Se hoje é dia de estudo e ainda não tem registro, a
// sequência conta até ontem.
function computeStreak(logDates, todayStr) {
  const set = new Set(logDates);
  const cursor = new Date(`${todayStr}T12:00:00Z`);
  if (cursor.getUTCDay() !== 0 && !set.has(todayStr)) cursor.setUTCDate(cursor.getUTCDate() - 1);
  let streak = 0;
  for (let i = 0; i < 400; i++) {
    if (cursor.getUTCDay() === 0) { cursor.setUTCDate(cursor.getUTCDate() - 1); continue; } // domingo não quebra
    if (set.has(cursor.toISOString().slice(0, 10))) { streak++; cursor.setUTCDate(cursor.getUTCDate() - 1); }
    else break;
  }
  return streak;
}

const TOTAL_TOPICS = Object.values(TOPICS).reduce((n, titles) => n + titles.length, 0);

// ---------------------------------------------------------------------------
// Helpers de autenticação
// ---------------------------------------------------------------------------
function publicUser(row) {
  return {
    id: row.id,
    name: row.name,
    email: row.email,
    isAdmin: row.is_admin === 1,
    accessExpiresAt: row.access_expires_at,
    accessActive: new Date(row.access_expires_at).getTime() > Date.now(),
    createdAt: row.created_at,
    routine: parseRoutine(row),
  };
}

async function requireAuth(req, res, next) {
  if (!req.session.userId) return res.status(401).json({ error: 'Faça login para continuar.' });
  const row = await db.get('SELECT * FROM users WHERE id = $1', [req.session.userId]);
  if (!row) {
    req.session.destroy(() => {});
    return res.status(401).json({ error: 'Sessão inválida. Faça login novamente.' });
  }
  req.user = row;
  next();
}

function requireActiveAccess(req, res, next) {
  if (new Date(req.user.access_expires_at).getTime() <= Date.now()) {
    return res.status(403).json({
      error: 'Seu acesso de 1 ano expirou. Renove para continuar estudando.',
      expired: true,
    });
  }
  next();
}

function requireAdmin(req, res, next) {
  if (req.user.is_admin !== 1) {
    return res.status(403).json({ error: 'Acesso restrito ao administrador.' });
  }
  next();
}

// ---------------------------------------------------------------------------
// Auth: cadastro e login
// ---------------------------------------------------------------------------
app.post('/api/auth/signup', async (req, res) => {
  const name = String(req.body.name || '').trim();
  const email = String(req.body.email || '').trim().toLowerCase();
  const password = String(req.body.password || '');

  if (name.length < 2) return res.status(400).json({ error: 'Informe seu nome.' });
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
    return res.status(400).json({ error: 'Informe um email válido.' });
  }
  if (password.length < 6) {
    return res.status(400).json({ error: 'A senha precisa ter pelo menos 6 caracteres.' });
  }
  if (await db.get('SELECT id FROM users WHERE email = $1', [email])) {
    return res.status(400).json({ error: 'Já existe uma conta com esse email. Faça login.' });
  }

  const countRow = await db.get('SELECT COUNT(*) AS n FROM users');
  const userCount = Number(countRow.n);
  const isAdmin = userCount === 0 || (process.env.ADMIN_EMAIL && process.env.ADMIN_EMAIL.toLowerCase() === email) ? 1 : 0;
  // Dono (admin): acesso vitalício na prática (10 anos). Demais contas nascem
  // com o acesso expirado e só entram após pagar (Pix em /pay) ou após o
  // admin liberar 1 ano em /admin.
  const accessExpiresAt = isAdmin
    ? new Date(Date.now() + 10 * 365 * 24 * 60 * 60 * 1000).toISOString()
    : new Date().toISOString();
  const hash = bcrypt.hashSync(password, 10);

  const info = await db.run(
    'INSERT INTO users (name, email, password_hash, is_admin, access_expires_at) VALUES ($1, $2, $3, $4, $5) RETURNING id',
    [name, email, hash, isAdmin, accessExpiresAt]
  );
  req.session.userId = info.id;
  res.status(201).json({ user: publicUser({ id: info.id, name, email, is_admin: isAdmin, access_expires_at: accessExpiresAt, created_at: new Date().toISOString() }) });
});

app.post('/api/auth/login', async (req, res) => {
  const email = String(req.body.email || '').trim().toLowerCase();
  const password = String(req.body.password || '');
  const row = await db.get('SELECT * FROM users WHERE email = $1', [email]);
  if (!row || !bcrypt.compareSync(password, row.password_hash)) {
    return res.status(401).json({ error: 'Email ou senha incorretos.' });
  }
  req.session.userId = row.id;
  res.json({ user: publicUser(row) });
});

app.post('/api/auth/logout', (req, res) => {
  req.session.destroy(() => res.json({ ok: true }));
});

// Trocar a própria senha (logado). Serve para o dono e para os alunos.
app.post('/api/auth/change-password', requireAuth, async (req, res) => {
  const currentPassword = String(req.body.currentPassword || '');
  const newPassword = String(req.body.newPassword || '');
  if (!bcrypt.compareSync(currentPassword, req.user.password_hash)) {
    return res.status(401).json({ error: 'Senha atual incorreta.' });
  }
  if (newPassword.length < 6) {
    return res.status(400).json({ error: 'A senha nova precisa ter pelo menos 6 caracteres.' });
  }
  const hash = bcrypt.hashSync(newPassword, 10);
  await db.run('UPDATE users SET password_hash = $1 WHERE id = $2', [hash, req.user.id]);
  res.json({ ok: true });
});

app.get('/api/me', requireAuth, (req, res) => {
  res.json({ user: publicUser(req.user) });
});

// ---------------------------------------------------------------------------
// "Minha rotina" — o aluno salva os próprios dias, horário, idade e
// matérias de interesse. Só o próprio usuário (logado); sem rotina salva
// o app usa os padrões (seg–sáb, 21h30, meta 120).
// ---------------------------------------------------------------------------
app.post('/api/routine', requireAuth, async (req, res) => {
  const body = req.body || {};
  const studyDays = body.studyDays;
  const studyStartTime = body.studyStartTime;
  const age = body.age === undefined ? null : body.age;
  const interests = body.interests === undefined ? [] : body.interests;

  if (!Array.isArray(studyDays) || studyDays.length < 1 || studyDays.length > 7) {
    return res.status(400).json({ error: 'Escolha de 1 a 7 dias de estudo na semana.' });
  }
  if (!studyDays.every((d) => Number.isInteger(d) && d >= 0 && d <= 6)) {
    return res.status(400).json({ error: 'Os dias de estudo precisam ser números de 0 (domingo) a 6 (sábado).' });
  }
  if (new Set(studyDays).size !== studyDays.length) {
    return res.status(400).json({ error: 'Os dias de estudo não podem se repetir.' });
  }
  if (typeof studyStartTime !== 'string' || !/^([01]\d|2[0-3]):[0-5]\d$/.test(studyStartTime)) {
    return res.status(400).json({ error: 'Informe o horário de início no formato HH:MM, por exemplo 21:30.' });
  }
  if (age !== null && (!Number.isInteger(age) || age < 0 || age > 120)) {
    return res.status(400).json({ error: 'Informe uma idade válida, de 0 a 120 anos.' });
  }
  const validSubjects = Object.keys(TOPICS);
  if (!Array.isArray(interests) || !interests.every((s) => typeof s === 'string' && validSubjects.includes(s))) {
    return res.status(400).json({ error: 'Escolha as matérias de interesse na lista de matérias do plano.' });
  }

  await db.run(
    'UPDATE users SET study_days = $1, study_start_time = $2, age = $3, interests = $4 WHERE id = $5',
    [JSON.stringify(studyDays), studyStartTime, age, JSON.stringify(interests), req.user.id]
  );
  const routine = parseRoutine({
    study_days: JSON.stringify(studyDays),
    study_start_time: studyStartTime,
    age,
    interests: JSON.stringify(interests),
  });
  res.json({ ok: true, routine });
});

// ---------------------------------------------------------------------------
// Rastreador: direcionamento do dia, registro diário, resumo semanal
// ---------------------------------------------------------------------------
app.get('/api/today', requireAuth, requireActiveAccess, async (req, res) => {
  const today = spParts();
  const view = parseViewDate(req.query.date, today.date) || today;
  const { date, weekday } = view;
  const routine = parseRoutine(req.user);
  const isStudyDay = routine.studyDays.includes(weekday);
  const subjects = isStudyDay ? (WEEK_PLAN[weekday] || []) : [];
  const direction = [];
  for (const subject of subjects) {
    const next = await nextTopicFor(req.user.id, subject);
    direction.push({
      subject,
      nextTopic: next ? next.title : null,
      index: next ? next.index : 0,
      total: next ? next.total : 0,
      links: next ? await topicLinksFor(subject, next.title) : [],
    });
  }

  const log = await db.get('SELECT * FROM study_logs WHERE user_id = $1 AND date = $2', [req.user.id, date]);

  const monday = mondayOfWeek(date);
  const sunday = addDays(monday, 6);
  const week = await db.get(
    `SELECT COALESCE(SUM(questions_done), 0) AS done,
            COALESCE(SUM(questions_correct), 0) AS correct
     FROM study_logs WHERE user_id = $1 AND date BETWEEN $2 AND $3`,
    [req.user.id, monday, sunday]
  );
  const weekErrors = week.done - week.correct;
  const weekPct = week.done > 0 ? Math.round((week.correct / week.done) * 100) : 0;

  res.json({
    date,
    weekday,
    isSunday: weekday === 0,
    isSaturday: weekday === 6,
    restDay: !isStudyDay,
    routine,
    direction,
    log: log
      ? {
          topic: log.topic,
          kind: log.kind || 'estudo',
          questionsDone: log.questions_done,
          questionsCorrect: log.questions_correct,
          errors: log.questions_done - log.questions_correct,
          pct: log.questions_done > 0 ? Math.round((log.questions_correct / log.questions_done) * 100) : 0,
          errorsNote: log.errors_note,
        }
      : null,
    week: {
      start: monday,
      end: sunday,
      done: week.done,
      correct: week.correct,
      errors: weekErrors,
      pct: weekPct,
      goal: 20 * routine.studyDays.length,
    },
  });
});

// "Estudei este" — avança o tópico da matéria para o próximo da lista.
app.post('/api/topic/done', requireAuth, requireActiveAccess, async (req, res) => {
  const subject = String(req.body.subject || '');
  if (!WEEK_PLAN[spParts().weekday].includes(subject) && !Object.keys(require('./db').TOPICS).includes(subject)) {
    return res.status(400).json({ error: 'Matéria inválida.' });
  }
  const result = await advanceTopic(req.user.id, subject);
  if (!result) return res.status(400).json({ error: 'Matéria sem tópicos.' });
  res.json(result);
});

// Salva/atualiza o registro do dia (o dia pode vir da navegação HOJE;
// sem data, vale hoje; dia futuro não pode ser registrado).
app.post('/api/log', requireAuth, requireActiveAccess, async (req, res) => {
  const today = spParts();
  let date = today.date;
  if (req.body.date !== undefined && req.body.date !== null && req.body.date !== '') {
    const view = parseViewDate(String(req.body.date), today.date);
    if (!view) return res.status(400).json({ error: 'Data inválida.' });
    if (view.date > today.date) return res.status(400).json({ error: 'Não dá para registrar um dia futuro.' });
    date = view.date;
  }
  const questionsDone = Math.max(0, parseInt(req.body.questionsDone, 10) || 0);
  const questionsCorrect = Math.max(0, Math.min(questionsDone, parseInt(req.body.questionsCorrect, 10) || 0));
  const topic = String(req.body.topic || '').slice(0, 200);
  const errorsNote = String(req.body.errorsNote || '').slice(0, 2000);
  const kind = req.body.kind === 'simulado' ? 'simulado' : 'estudo';
  const nowIso = new Date().toISOString();

  await db.run(
    `INSERT INTO study_logs (user_id, date, topic, questions_done, questions_correct, errors_note, kind, updated_at)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8)
     ON CONFLICT(user_id, date) DO UPDATE SET
       topic = EXCLUDED.topic,
       questions_done = EXCLUDED.questions_done,
       questions_correct = EXCLUDED.questions_correct,
       errors_note = EXCLUDED.errors_note,
       kind = EXCLUDED.kind,
       updated_at = EXCLUDED.updated_at`,
    [req.user.id, date, topic, questionsDone, questionsCorrect, errorsNote, kind, nowIso]
  );

  // Caderno de erros: cada linha da nota vira um item de revisão (sem duplicar
  // a mesma linha do mesmo dia). O aluno revisa os itens no sábado.
  const errorLines = errorsNote.split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
  for (const line of errorLines) {
    await db.run(
      `INSERT INTO error_items (user_id, log_date, note) VALUES ($1, $2, $3)
       ON CONFLICT(user_id, log_date, note) DO NOTHING`,
      [req.user.id, date, line.slice(0, 500)]
    );
  }

  res.json({
    ok: true,
    errors: questionsDone - questionsCorrect,
    pct: questionsDone > 0 ? Math.round((questionsCorrect / questionsDone) * 100) : 0,
  });
});

// Progresso por matéria — todas as matérias do plano, com dia da semana,
// quantos tópicos já foram estudados e qual é o próximo (igual ao cartão
// "Matérias e progresso" da tabela original).
app.get('/api/subjects', requireAuth, requireActiveAccess, async (req, res) => {
  const weekdayNames = [
    'Domingo', 'Segunda-feira', 'Terça-feira', 'Quarta-feira',
    'Quinta-feira', 'Sexta-feira', 'Sábado',
  ];
  const subjects = [];
  for (let weekday = 1; weekday <= 6; weekday++) {
    for (const subject of WEEK_PLAN[weekday] || []) {
      const next = await nextTopicFor(req.user.id, subject);
      if (!next) continue;
      subjects.push({
        subject,
        weekday,
        weekdayName: weekdayNames[weekday],
        studied: next.index,
        total: next.total,
        nextTopic: next.title,
        links: await topicLinksFor(subject, next.title),
      });
    }
  }
  res.json({ subjects });
});

// Histórico de registros (últimos 30 dias com registro).
app.get('/api/history', requireAuth, requireActiveAccess, async (req, res) => {
  const rows = await db.all(
    `SELECT date, topic, kind, questions_done, questions_correct, errors_note
     FROM study_logs WHERE user_id = $1 ORDER BY date DESC LIMIT 30`,
    [req.user.id]
  );
  res.json({
    history: rows.map((r) => ({
      date: r.date,
      topic: r.topic,
      kind: r.kind || 'estudo',
      done: r.questions_done,
      correct: r.questions_correct,
      errors: r.questions_done - r.questions_correct,
      pct: r.questions_done > 0 ? Math.round((r.questions_correct / r.questions_done) * 100) : 0,
      errorsNote: r.errors_note,
    })),
  });
});

// ---------------------------------------------------------------------------
// Caderno de erros — itens de revisão criados a partir das notas do log
// ---------------------------------------------------------------------------
app.get('/api/errors', requireAuth, requireActiveAccess, async (req, res) => {
  const unresolved = await db.all(
    `SELECT e.id, e.log_date, e.note, e.resolved, l.topic AS topic
     FROM error_items e LEFT JOIN study_logs l
       ON l.user_id = e.user_id AND l.date = e.log_date
     WHERE e.user_id = $1 AND e.resolved = 0 ORDER BY e.log_date DESC, e.id ASC`,
    [req.user.id]
  );
  const resolved = await db.all(
    `SELECT e.id, e.log_date, e.note, e.resolved, l.topic AS topic
     FROM error_items e LEFT JOIN study_logs l
       ON l.user_id = e.user_id AND l.date = e.log_date
     WHERE e.user_id = $1 AND e.resolved = 1 ORDER BY e.log_date DESC, e.id DESC LIMIT 20`,
    [req.user.id]
  );
  res.json({ unresolved, resolved });
});

async function setErrorResolved(req, res, value) {
  const id = Number(req.params.id);
  const row = await db.get('SELECT id FROM error_items WHERE id = $1 AND user_id = $2', [id, req.user.id]);
  if (!row) return res.status(404).json({ error: 'Erro não encontrado.' });
  await db.run('UPDATE error_items SET resolved = $1 WHERE id = $2', [value, id]);
  res.json({ ok: true });
}

// "Acertei na revisão" — o erro sai da lista de revisão.
app.post('/api/errors/:id/resolve', requireAuth, requireActiveAccess, (req, res) => setErrorResolved(req, res, 1));
// "Ainda erro" — o erro volta (ou continua) na lista de revisão.
app.post('/api/errors/:id/reopen', requireAuth, requireActiveAccess, (req, res) => setErrorResolved(req, res, 0));

// Criar um item no caderno de erros a partir de um flashcard errado.
// Usado pela página de Flashcards; o erro aparece para revisar no sábado.
app.post('/api/errors', requireAuth, requireActiveAccess, async (req, res) => {
  const note = String(req.body.note || '').trim().slice(0, 500);
  if (!note) return res.status(400).json({ error: 'Informe o erro para guardar no caderno.' });
  const { date } = spParts();
  await db.run(
    `INSERT INTO error_items (user_id, log_date, note) VALUES ($1, $2, $3)
     ON CONFLICT(user_id, log_date, note) DO NOTHING`,
    [req.user.id, date, note]
  );
  res.json({ ok: true });
});

// ---------------------------------------------------------------------------
// Flashcards — revisão espaçada por aluno
// ---------------------------------------------------------------------------
// Estado por card: streak (acertos seguidos), wrongs (erros seguidos),
// next_review (data YYYY-MM-DD) e learned (1 quando chega a 3 acertos seguidos).
// Errou: volta em 1 dia; errou de novo, em 3 dias; depois, em 7 dias.
// Acertou: volta no dia seguinte até completar 3 acertos seguidos — aí o card
// sai da fila de revisão. A fila "Revisar hoje" é calculada no navegador:
// cards não aprendidos com next_review até hoje.
app.get('/api/flashcards/state', requireAuth, requireActiveAccess, async (req, res) => {
  const rows = await db.all(
    'SELECT card_id, streak, wrongs, next_review, learned FROM flashcard_reviews WHERE user_id = $1',
    [req.user.id]
  );
  const state = {};
  for (const r of rows) {
    state[r.card_id] = {
      streak: Number(r.streak) || 0,
      wrongs: Number(r.wrongs) || 0,
      nextReview: r.next_review || null,
      learned: Number(r.learned) === 1,
    };
  }
  res.json({ state });
});

app.post('/api/flashcards/review', requireAuth, requireActiveAccess, async (req, res) => {
  const cardId = String(req.body.cardId || '').trim().slice(0, 80);
  if (!cardId) return res.status(400).json({ error: 'Informe o card.' });
  const correct = req.body.correct === true;
  const today = spParts().date;
  const prev = await db.get(
    'SELECT streak, wrongs FROM flashcard_reviews WHERE user_id = $1 AND card_id = $2',
    [req.user.id, cardId]
  );
  const prevStreak = prev ? Number(prev.streak) || 0 : 0;
  const prevWrongs = prev ? Number(prev.wrongs) || 0 : 0;
  let streak; let wrongs; let nextReview; let learned = 0;
  if (correct) {
    streak = prevStreak + 1;
    wrongs = 0;
    learned = streak >= 3 ? 1 : 0;
    nextReview = learned ? null : addDays(today, 1);
  } else {
    streak = 0;
    wrongs = prevWrongs + 1;
    nextReview = addDays(today, wrongs === 1 ? 1 : wrongs === 2 ? 3 : 7);
  }
  const nowIso = new Date().toISOString();
  await db.run(
    `INSERT INTO flashcard_reviews (user_id, card_id, streak, wrongs, next_review, learned, updated_at)
     VALUES ($1, $2, $3, $4, $5, $6, $7)
     ON CONFLICT(user_id, card_id) DO UPDATE SET
       streak = EXCLUDED.streak, wrongs = EXCLUDED.wrongs,
       next_review = EXCLUDED.next_review, learned = EXCLUDED.learned,
       updated_at = EXCLUDED.updated_at`,
    [req.user.id, cardId, streak, wrongs, nextReview, learned, nowIso]
  );
  res.json({ ok: true, state: { streak, wrongs, nextReview, learned: learned === 1 } });
});

// ---------------------------------------------------------------------------
// Banco de questões — sorteio, resposta e estatísticas por aluno
// ---------------------------------------------------------------------------
// As questões vivem em data/questions.json e são sincronizadas para a tabela
// `questions` a cada boot (db.js → syncQuestions). A listagem NUNCA devolve
// answer, explanation ou source — o gabarito só aparece depois de responder.
app.get('/api/questions/meta', requireAuth, requireActiveAccess, (req, res) => {
  const meta = Object.entries(TOPICS).map(([subject, topics]) => ({ subject, topics: [...topics] }));
  res.json(meta);
});

app.get('/api/questions', requireAuth, requireActiveAccess, async (req, res) => {
  const subject = String(req.query.subject || '').trim();
  const topic = String(req.query.topic || '').trim();
  let limit = parseInt(req.query.limit, 10);
  if (!Number.isFinite(limit) || limit <= 0) limit = 10;
  limit = Math.min(limit, 50);

  const where = [];
  const params = [];
  if (subject) { where.push(`subject = $${params.length + 1}`); params.push(subject); }
  if (topic) { where.push(`topic = $${params.length + 1}`); params.push(topic); }
  const whereSql = where.length ? `WHERE ${where.join(' AND ')}` : '';

  // ORDER BY RANDOM() funciona no Postgres e no SQLite.
  const rows = await db.all(
    `SELECT id, subject, topic, type, statement, options
     FROM questions ${whereSql} ORDER BY RANDOM() LIMIT $${params.length + 1}`,
    [...params, limit]
  );
  res.json({
    questions: rows.map((r) => {
      let options = [];
      try { options = JSON.parse(r.options || '[]'); } catch (e) { options = []; }
      return { id: r.id, subject: r.subject, topic: r.topic, type: r.type, statement: r.statement, options };
    }),
  });
});

app.post('/api/questions/:id/answer', requireAuth, requireActiveAccess, async (req, res) => {
  const row = await db.get('SELECT * FROM questions WHERE id = $1', [req.params.id]);
  if (!row) return res.status(404).json({ error: 'Questão não encontrada.' });

  let options = [];
  try { options = JSON.parse(row.options || '[]'); } catch (e) { options = []; }
  const answer = Number(req.body.answer);
  if (!Number.isInteger(answer) || answer < 0 || answer >= options.length) {
    return res.status(400).json({ error: 'Resposta inválida. Escolha uma das alternativas.' });
  }

  const correct = answer === row.answer ? 1 : 0;
  const nowIso = new Date().toISOString();
  await db.run(
    `INSERT INTO question_answers (user_id, question_id, correct, attempts, updated_at)
     VALUES ($1, $2, $3, 1, $4)
     ON CONFLICT(user_id, question_id) DO UPDATE SET
       correct = EXCLUDED.correct,
       attempts = question_answers.attempts + 1,
       updated_at = EXCLUDED.updated_at`,
    [req.user.id, row.id, correct, nowIso]
  );

  // Histórico da tentativa (uma linha por resposta): alimenta o resumo
  // de hoje no /api/questions/stats e o preenchimento automático do
  // registro do dia. A data é a de Fortaleza (America/Sao_Paulo).
  await db.run(
    `INSERT INTO question_attempt_events (user_id, question_id, correct, log_date, answered_at)
     VALUES ($1, $2, $3, $4, $5)`,
    [req.user.id, row.id, correct, spParts().date, nowIso]
  );

  // Errou: o erro vai sozinho para o caderno de erros, para revisar no sábado.
  if (!correct) {
    const { date } = spParts();
    const note = `${row.topic} — ${row.statement}`.slice(0, 500);
    await db.run(
      `INSERT INTO error_items (user_id, log_date, note) VALUES ($1, $2, $3)
       ON CONFLICT(user_id, log_date, note) DO NOTHING`,
      [req.user.id, date, note]
    );
  }

  res.json({ correct: correct === 1, correctAnswer: row.answer, explanation: row.explanation || '' });
});

app.get('/api/questions/stats', requireAuth, requireActiveAccess, async (req, res) => {
  const row = await db.get(
    `SELECT COUNT(*) AS answered, COALESCE(SUM(correct), 0) AS correct
     FROM question_answers WHERE user_id = $1`,
    [req.user.id]
  );
  const answered = Number(row.answered);
  const correct = Number(row.correct);
  const bySubjectRows = await db.all(
    `SELECT q.subject AS subject, COUNT(*) AS answered, COALESCE(SUM(qa.correct), 0) AS correct
     FROM question_answers qa
     JOIN questions q ON q.id = qa.question_id
     WHERE qa.user_id = $1
     GROUP BY q.subject`,
    [req.user.id]
  );
  const bySubject = bySubjectRows.map((r) => {
    const a = Number(r.answered);
    const c = Number(r.correct);
    return { subject: r.subject, answered: a, correct: c, pct: a > 0 ? Math.round((c / a) * 100) : 0 };
  });
  // Resumo de hoje (Fortaleza): tentativas do dia, para o preenchimento
  // automático do registro. Tópicos na ordem em que foram feitos.
  const today = spParts().date;
  const todayRow = await db.get(
    `SELECT COUNT(*) AS answered, COALESCE(SUM(correct), 0) AS correct
     FROM question_attempt_events WHERE user_id = $1 AND log_date = $2`,
    [req.user.id, today]
  );
  const todayTopicsRows = await db.all(
    `SELECT q.topic AS topic, MIN(e.id) AS first_id
     FROM question_attempt_events e
     JOIN questions q ON q.id = e.question_id
     WHERE e.user_id = $1 AND e.log_date = $2
     GROUP BY q.topic ORDER BY first_id`,
    [req.user.id, today]
  );
  const todayAnswered = Number(todayRow.answered);
  const todayCorrect = Number(todayRow.correct);
  res.json({
    answered,
    correct,
    pct: answered > 0 ? Math.round((correct / answered) * 100) : 0,
    bySubject,
    today: {
      date: today,
      answered: todayAnswered,
      correct: todayCorrect,
      topics: todayTopicsRows.map((r) => r.topic),
    },
  });
});

// ---------------------------------------------------------------------------
// Questão do dia — uma questão por dia, a MESMA para todos os alunos,
// escolhida de forma determinística pela data (Fortaleza). O mesmo
// algoritmo roda na Tabela pessoal, então lá cai a mesma questão no
// mesmo dia. Algoritmo:
//   1. Elegíveis: todos os ids do banco exceto os com ressalva de
//      qualidade conhecida (DAILY_QUESTION_EXCLUDED), ordenados em
//      ordem crescente lexicográfica.
//   2. Seed: "questao-do-dia:YYYY-MM-DD" (data de Fortaleza).
//   3. Hash FNV-1a de 32 bits sobre a seed.
//   4. Índice = hash % nº de elegíveis.
// Responder registra a tentativa em question_attempt_events (conta para
// a meta da semana e para o Ranking), uma vez por aluno por dia; erro
// vai para o caderno de erros, igual à aba Questões.
// ---------------------------------------------------------------------------
const DAILY_QUESTION_EXCLUDED = new Set([
  'con-026', 'con-101', 'con-102', 'con-103', 'con-104',
  'con-105', 'con-106', 'con-107', 'con-108',
  'for-126', 'leg-018', 'leg-086',
]);

// Hash FNV-1a de 32 bits sobre uma seed textual → índice em [0, count).
// Usado pela Questão do dia e pela página pública de demonstração.
function hashIndex(seed, count) {
  let h = 2166136261;
  for (let i = 0; i < seed.length; i++) {
    h ^= seed.charCodeAt(i);
    h = Math.imul(h, 16777619) >>> 0;
  }
  return h % count;
}

function dailyQuestionIndex(dateStr, count) {
  return hashIndex(`questao-do-dia:${dateStr}`, count);
}

async function dailyQuestionFor(dateStr) {
  const rows = await db.all('SELECT id FROM questions');
  const eligible = rows.map((r) => r.id).filter((id) => !DAILY_QUESTION_EXCLUDED.has(id)).sort();
  if (!eligible.length) return null;
  const id = eligible[dailyQuestionIndex(dateStr, eligible.length)];
  return db.get('SELECT * FROM questions WHERE id = $1', [id]);
}

function parseOptions(row) {
  try { return JSON.parse(row.options || '[]'); } catch (e) { return []; }
}

function dailyQuestionPayload(row) {
  return {
    id: row.id,
    subject: row.subject,
    topic: row.topic,
    type: row.type,
    statement: row.statement,
    options: parseOptions(row),
  };
}

app.get('/api/questao-do-dia', requireAuth, requireActiveAccess, async (req, res) => {
  const date = spParts().date;
  const row = await dailyQuestionFor(date);
  if (!row) return res.status(404).json({ error: 'Questão do dia não encontrada.' });
  const mine = await db.get(
    'SELECT chosen, correct FROM daily_question_answers WHERE user_id = $1 AND log_date = $2',
    [req.user.id, date]
  );
  const payload = { date, question: dailyQuestionPayload(row), answered: !!mine };
  if (mine) {
    payload.result = {
      chosen: Number(mine.chosen),
      correct: Number(mine.correct) === 1,
      correctAnswer: row.answer,
      explanation: row.explanation || '',
    };
  }
  res.json(payload);
});

app.post('/api/questao-do-dia/responder', requireAuth, requireActiveAccess, async (req, res) => {
  const date = spParts().date;
  const row = await dailyQuestionFor(date);
  if (!row) return res.status(404).json({ error: 'Questão do dia não encontrada.' });

  const options = parseOptions(row);
  const chosen = Number(req.body.option !== undefined ? req.body.option : req.body.answer);
  if (!Number.isInteger(chosen) || chosen < 0 || chosen >= options.length) {
    return res.status(400).json({ error: 'Resposta inválida. Escolha uma das alternativas.' });
  }

  const correct = chosen === row.answer ? 1 : 0;
  const nowIso = new Date().toISOString();
  // Uma resposta por dia: a chave (user_id, log_date) barra a segunda.
  const inserted = await db.run(
    `INSERT INTO daily_question_answers (user_id, log_date, question_id, chosen, correct, answered_at)
     VALUES ($1, $2, $3, $4, $5, $6)
     ON CONFLICT(user_id, log_date) DO NOTHING`,
    [req.user.id, date, row.id, chosen, correct, nowIso]
  );
  if (!inserted.changes) {
    const mine = await db.get(
      'SELECT chosen, correct FROM daily_question_answers WHERE user_id = $1 AND log_date = $2',
      [req.user.id, date]
    );
    return res.status(409).json({
      error: 'Você já respondeu a questão de hoje. Amanhã tem uma nova!',
      alreadyAnswered: true,
      result: mine ? {
        chosen: Number(mine.chosen),
        correct: Number(mine.correct) === 1,
        correctAnswer: row.answer,
        explanation: row.explanation || '',
      } : null,
    });
  }

  // Mesmo registro de uma resposta na aba Questões: última tentativa,
  // histórico do dia (meta da semana + Ranking) e caderno de erros.
  await db.run(
    `INSERT INTO question_answers (user_id, question_id, correct, attempts, updated_at)
     VALUES ($1, $2, $3, 1, $4)
     ON CONFLICT(user_id, question_id) DO UPDATE SET
       correct = EXCLUDED.correct,
       attempts = question_answers.attempts + 1,
       updated_at = EXCLUDED.updated_at`,
    [req.user.id, row.id, correct, nowIso]
  );
  await db.run(
    `INSERT INTO question_attempt_events (user_id, question_id, correct, log_date, answered_at)
     VALUES ($1, $2, $3, $4, $5)`,
    [req.user.id, row.id, correct, date, nowIso]
  );
  if (!correct) {
    const note = `${row.topic} — ${row.statement}`.slice(0, 500);
    await db.run(
      `INSERT INTO error_items (user_id, log_date, note) VALUES ($1, $2, $3)
       ON CONFLICT(user_id, log_date, note) DO NOTHING`,
      [req.user.id, date, note]
    );
  }

  res.json({
    correct: correct === 1,
    chosen,
    correctAnswer: row.answer,
    explanation: row.explanation || '',
  });
});

// ---------------------------------------------------------------------------
// Página pública de demonstração (/conhecer) — um "gostinho" da plataforma
// sem login e sem gravar nada: a Questão do dia real, 1 questão de treino
// que roda por dia e 1 flashcard que roda por dia. A conferência da
// resposta é feita no servidor SOMENTE para as 2 questões de demonstração
// daquele dia — qualquer outro qid é rejeitado, para a rota não virar um
// oráculo de gabarito do banco inteiro.
// ---------------------------------------------------------------------------

// Flashcards achatados (255) a partir do JSON público, ordenados por id.
const DEMO_FLASHCARDS = (() => {
  try {
    const data = JSON.parse(fs.readFileSync(path.join(__dirname, 'public', 'data', 'flashcards.json'), 'utf8'));
    const cards = [];
    for (const subj of data.subjects || []) {
      for (const topic of subj.topics || []) {
        for (const card of topic.cards || []) {
          cards.push({
            id: card.id,
            subject: subj.subject,
            topic: topic.topic,
            color: subj.color || '#12284B',
            front: card.front,
            back: card.back,
          });
        }
      }
    }
    return cards.sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
  } catch (e) {
    console.warn('[AVISO] Não foi possível carregar os flashcards da demonstração:', e.message);
    return [];
  }
})();

function demoFlashcardFor(dateStr) {
  if (!DEMO_FLASHCARDS.length) return null;
  return DEMO_FLASHCARDS[hashIndex(`conhecer-flashcard:${dateStr}`, DEMO_FLASHCARDS.length)];
}

// Questão de treino da demonstração: determinística pela data (seed
// própria), mesmas exclusões da Questão do dia e, quando possível, de
// matéria diferente da questão do dia (avança no índice até trocar).
async function demoTrainingQuestionFor(dateStr, dailyRow) {
  const rows = await db.all('SELECT id, subject FROM questions');
  const eligible = rows
    .filter((r) => !DAILY_QUESTION_EXCLUDED.has(r.id))
    .sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
  if (!eligible.length) return null;
  let idx = hashIndex(`conhecer-treino:${dateStr}`, eligible.length);
  for (let step = 0; step < eligible.length; step++) {
    const cand = eligible[(idx + step) % eligible.length];
    if (!dailyRow || (cand.id !== dailyRow.id && cand.subject !== dailyRow.subject)) {
      return db.get('SELECT * FROM questions WHERE id = $1', [cand.id]);
    }
  }
  return db.get('SELECT * FROM questions WHERE id = $1', [eligible[idx].id]);
}

async function demoQuestionsFor(dateStr) {
  const daily = await dailyQuestionFor(dateStr);
  const training = await demoTrainingQuestionFor(dateStr, daily);
  return { daily, training };
}

app.get('/api/conhecer', async (req, res) => {
  const date = spParts().date;
  const { daily, training } = await demoQuestionsFor(date);
  if (!daily || !training) return res.status(404).json({ error: 'Demonstração indisponível no momento.' });
  res.json({
    date,
    daily: dailyQuestionPayload(daily),
    training: dailyQuestionPayload(training),
    flashcard: demoFlashcardFor(date),
  });
});

app.post('/api/conhecer/responder', async (req, res) => {
  const date = spParts().date;
  const { daily, training } = await demoQuestionsFor(date);
  const qid = req.body && req.body.qid;
  const row = [daily, training].find((r) => r && r.id === qid);
  if (!row) {
    return res.status(404).json({ error: 'Essa questão não faz parte da demonstração de hoje.' });
  }
  const options = parseOptions(row);
  const chosen = Number(req.body.option !== undefined ? req.body.option : req.body.answer);
  if (!Number.isInteger(chosen) || chosen < 0 || chosen >= options.length) {
    return res.status(400).json({ error: 'Resposta inválida. Escolha uma das alternativas.' });
  }
  // Visitante sem conta: confere e devolve o gabarito, sem gravar nada.
  res.json({
    correct: chosen === row.answer,
    chosen,
    correctAnswer: row.answer,
    explanation: row.explanation || '',
  });
});

// ---------------------------------------------------------------------------
// Ranking da semana — top 10 alunos por questões respondidas na semana
// atual (segunda a domingo, data de Fortaleza). Conta as tentativas de
// question_attempt_events (uma linha por resposta). Desempate: mais
// acertos, depois quem respondeu primeiro na semana. O admin não entra.
// Só o primeiro nome aparece — nunca email nem nome completo.
// ---------------------------------------------------------------------------
app.get('/api/ranking', requireAuth, requireActiveAccess, async (req, res) => {
  const { date, weekday } = spParts(); // weekday: 0 = domingo ... 6 = sábado
  const monday = new Date(`${date}T12:00:00Z`);
  monday.setUTCDate(monday.getUTCDate() - ((weekday + 6) % 7));
  const sunday = new Date(monday);
  sunday.setUTCDate(sunday.getUTCDate() + 6);
  const weekStart = monday.toISOString().slice(0, 10);
  const weekEnd = sunday.toISOString().slice(0, 10);

  const rows = await db.all(
    `SELECT u.id AS user_id, u.name AS name,
            COUNT(*) AS answered,
            COALESCE(SUM(e.correct), 0) AS correct,
            MIN(e.answered_at) AS first_at
     FROM question_attempt_events e
     JOIN users u ON u.id = e.user_id
     WHERE u.is_admin = 0 AND e.log_date >= $1 AND e.log_date <= $2
     GROUP BY u.id, u.name
     ORDER BY answered DESC, correct DESC, first_at ASC, u.id ASC`,
    [weekStart, weekEnd]
  );

  const firstName = (name) => String(name || '').trim().split(/\s+/)[0] || 'Aluno';
  const ranked = rows.map((r, i) => {
    const answered = Number(r.answered);
    const correct = Number(r.correct);
    return {
      position: i + 1,
      userId: Number(r.user_id),
      name: firstName(r.name),
      answered,
      correct,
      pct: answered > 0 ? Math.round((correct / answered) * 100) : 0,
      isMe: Number(r.user_id) === req.user.id,
    };
  });

  const mine = ranked.find((r) => r.isMe);
  let me;
  if (mine) {
    me = { ...mine, isAdmin: false };
  } else {
    // Fora do ranking: admin (não entra) ou aluno sem questões na semana.
    const own = await db.get(
      `SELECT COUNT(*) AS answered, COALESCE(SUM(correct), 0) AS correct
       FROM question_attempt_events
       WHERE user_id = $1 AND log_date >= $2 AND log_date <= $3`,
      [req.user.id, weekStart, weekEnd]
    );
    const answered = Number(own.answered);
    const correct = Number(own.correct);
    me = {
      position: null,
      name: firstName(req.user.name),
      answered,
      correct,
      pct: answered > 0 ? Math.round((correct / answered) * 100) : 0,
      isMe: true,
      isAdmin: req.user.is_admin === 1,
    };
  }

  res.json({
    week: { start: weekStart, end: weekEnd },
    top: ranked.slice(0, 10).map(({ userId, ...rest }) => rest),
    me: (({ userId, ...rest }) => rest)(me),
    totalStudents: ranked.length,
  });
});

// ---------------------------------------------------------------------------
// Reta final — contagem regressiva até a prova e plano por fase.
// O edital de 2027 ainda não saiu: sem data definida pelo admin, fica em
// modo de espera (standby). Quando o edital sair, o admin define a data
// da prova na página /admin e a contagem aparece para todos os alunos.
// Nenhuma data é inventada: sem o admin definir, não há contagem.
// ---------------------------------------------------------------------------
const RETA_FINAL_PHASES = [
  { key: 'conteudo', min: 61, title: 'Fase de conteúdo',
    plan: 'Termine os tópicos na Missão de hoje, um dia de cada vez, e mantenha a sua meta de questões da semana.' },
  { key: 'revisao', min: 31, title: 'Fase de revisão e simulados',
    plan: 'Um simulado por semana, no ritmo da prova, e reforço nas matérias mais fracas do seu Desempenho.' },
  { key: 'reta-final', min: 8, title: 'Reta final',
    plan: 'Questões todos os dias, caderno de erros aberto e flashcards para fixar o que mais cai.' },
  { key: 'semana', min: 1, title: 'Semana da prova',
    plan: 'Revisão leve: só o caderno de erros e os flashcards. Durma bem e chegue descansado no dia da prova.' },
  { key: 'hoje', min: 0, title: 'É hoje. Boa prova!',
    plan: 'Chegue cedo, leve documento com foto e confie no que você estudou.' },
  { key: 'encerrado', min: -Infinity, title: 'Prova encerrada',
    plan: 'A data da prova já passou. Quando sair o próximo edital, a contagem recomeça aqui.' },
];

function retaFinalPhase(daysLeft) {
  const phase = RETA_FINAL_PHASES.find((p) => daysLeft >= p.min);
  return { key: phase.key, title: phase.title, plan: phase.plan };
}

async function retaFinalState() {
  const row = await db.get("SELECT value FROM settings WHERE key = 'exam_date'");
  const examDate = row && row.value ? row.value : null;
  if (!examDate) return { examDate: null, standby: true, daysLeft: null, phase: null };
  const today = spParts().date;
  const daysLeft = Math.round(
    (new Date(`${examDate}T12:00:00Z`) - new Date(`${today}T12:00:00Z`)) / 86400000
  );
  return { examDate, standby: false, daysLeft, phase: retaFinalPhase(daysLeft) };
}

app.get('/api/reta-final', requireAuth, requireActiveAccess, async (req, res) => {
  res.json(await retaFinalState());
});

// Só o admin define/limpa a data da prova (quando o edital sair).
// examDate: 'YYYY-MM-DD' para definir, null (ou vazio) para limpar e
// voltar ao modo de espera.
app.post('/api/admin/reta-final', requireAuth, requireAdmin, async (req, res) => {
  const examDate = req.body ? req.body.examDate : undefined;
  if (examDate === null || examDate === '') {
    await db.run("DELETE FROM settings WHERE key = 'exam_date'");
    return res.json(await retaFinalState());
  }
  if (typeof examDate !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(examDate)) {
    return res.status(400).json({ error: 'Informe a data da prova no formato AAAA-MM-DD.' });
  }
  const parsed = new Date(`${examDate}T12:00:00Z`);
  if (Number.isNaN(parsed.getTime()) || parsed.toISOString().slice(0, 10) !== examDate) {
    return res.status(400).json({ error: 'Essa data não existe. Confira o dia, o mês e o ano.' });
  }
  await db.run(
    `INSERT INTO settings (key, value) VALUES ('exam_date', $1)
     ON CONFLICT(key) DO UPDATE SET value = excluded.value`,
    [examDate]
  );
  res.json(await retaFinalState());
});

// ---------------------------------------------------------------------------
// Pagamento (PLACEHOLDER — integração futura com Pix via Mercado Pago)
// ---------------------------------------------------------------------------
// Pagamento manual via Pix: a chave e o QR Code estão na página /pay.
// A confirmação é manual: o aluno envia o comprovante e o admin libera
// 1 ano em /admin. A integração automática com o Mercado Pago (webhook)
// continua pendente — ver TODO abaixo.
app.post('/api/pay/pix', requireAuth, (req, res) => {
  res.status(501).json({
    error: 'O pagamento é feito na página /pay (Pix manual). Após pagar, envie o comprovante com o email da sua conta e o acesso de 1 ano (R$ 99,90) será liberado.',
    redirect: '/pay',
    priceBRL: 99.9,
    years: 1,
  });
});

// ---------------------------------------------------------------------------
// Admin — dono: lista usuários, validade do acesso e progresso de cada aluno
// ---------------------------------------------------------------------------
// Progresso por aluno (sem expor password_hash):
//  - questionsDone / questionsCorrect: soma de study_logs
//  - accuracyPct: % de acertos (null quando o aluno ainda não fez questões)
//  - streak: sequência atual de dias com registro (domingo nunca quebra)
//  - lastStudyDate: última data com registro (null sem logs)
//  - topicsDone: soma de next_index em user_progress (quantos tópicos de
//    cada matéria o aluno já estudou). RESSALVA: quando o aluno completa
//    todos os tópicos de uma matéria, o índice volta a 0 (volta do
//    roteiro), então esse número pode subestimar quem já deu a volta.
app.get('/api/admin/users', requireAuth, requireAdmin, async (req, res) => {
  const rows = await db.all(
    `SELECT id, name, email, is_admin, access_expires_at, created_at,
            study_days, study_start_time, age, interests
     FROM users ORDER BY created_at ASC`
  );
  const totals = await db.all(
    `SELECT user_id,
            COALESCE(SUM(questions_done), 0) AS done,
            COALESCE(SUM(questions_correct), 0) AS correct,
            MAX(date) AS last_date
     FROM study_logs GROUP BY user_id`
  );
  const logDates = await db.all('SELECT user_id, date FROM study_logs ORDER BY user_id, date');
  const topics = await db.all(
    `SELECT user_id, COALESCE(SUM(next_index), 0) AS topics_done
     FROM user_progress GROUP BY user_id`
  );
  const { date: today } = spParts();
  const totalsById = new Map(totals.map((t) => [t.user_id, t]));
  const datesById = new Map();
  for (const r of logDates) {
    if (!datesById.has(r.user_id)) datesById.set(r.user_id, []);
    datesById.get(r.user_id).push(r.date);
  }
  const topicsById = new Map(topics.map((t) => [t.user_id, Number(t.topics_done)]));
  res.json({
    users: rows.map((r) => {
      const t = totalsById.get(r.id);
      const done = t ? Number(t.done) : 0;
      const correct = t ? Number(t.correct) : 0;
      const dates = datesById.get(r.id) || [];
      const routine = parseRoutine(r);
      return {
        id: r.id,
        name: r.name,
        email: r.email,
        isAdmin: r.is_admin === 1,
        accessExpiresAt: r.access_expires_at,
        accessActive: new Date(r.access_expires_at).getTime() > Date.now(),
        createdAt: r.created_at,
        age: routine.age,
        interests: routine.interests,
        questionsDone: done,
        questionsCorrect: correct,
        accuracyPct: done > 0 ? Math.round((correct / done) * 100) : null,
        streak: computeStreak(dates, today),
        lastStudyDate: t && t.last_date ? t.last_date : null,
        topicsDone: topicsById.get(r.id) || 0,
        topicsTotal: TOTAL_TOPICS,
      };
    }),
  });
});

// Liberar (ou renovar) 1 ano de acesso para um usuário — só o admin.
// A validade nova conta a partir da validade atual (se ainda estiver ativa)
// ou de hoje (se já expirou).
app.post('/api/admin/users/:id/grant', requireAuth, requireAdmin, async (req, res) => {
  const id = Number(req.params.id);
  const row = await db.get('SELECT id, access_expires_at FROM users WHERE id = $1', [id]);
  if (!row) return res.status(404).json({ error: 'Usuário não encontrado.' });
  const base = Math.max(new Date(row.access_expires_at).getTime(), Date.now());
  const accessExpiresAt = new Date(base + 365 * 24 * 60 * 60 * 1000).toISOString();
  await db.run('UPDATE users SET access_expires_at = $1 WHERE id = $2', [accessExpiresAt, id]);
  res.json({ ok: true, accessExpiresAt });
});

// Redefinir a senha de um usuário — só o admin. Gera uma senha temporária
// legível de 8 caracteres (sem caracteres ambíguos: 0/O, 1/l/I) e a devolve
// UMA vez na resposta; o admin repassa ao aluno (ex.: no WhatsApp) e o
// aluno troca a senha depois de entrar. A senha temporária nunca é gravada
// em log — só o hash vai para o banco.
app.post('/api/admin/users/:id/reset-password', requireAuth, requireAdmin, async (req, res) => {
  const id = Number(req.params.id);
  const row = await db.get('SELECT id FROM users WHERE id = $1', [id]);
  if (!row) return res.status(404).json({ error: 'Usuário não encontrado.' });
  const alphabet = 'ABCDEFGHJKLMNPQRSTUVWXYZabcdefghjkmnpqrstuvwxyz23456789';
  const bytes = crypto.randomBytes(8);
  let tempPassword = '';
  for (const b of bytes) tempPassword += alphabet[b % alphabet.length];
  const hash = bcrypt.hashSync(tempPassword, 10);
  await db.run('UPDATE users SET password_hash = $1 WHERE id = $2', [hash, id]);
  res.json({ ok: true, tempPassword });
});

// Páginas
app.get('/app', (req, res) => res.sendFile(path.join(__dirname, 'public', 'app.html')));
app.get('/admin', (req, res) => res.sendFile(path.join(__dirname, 'public', 'admin.html')));
app.get('/auth', (req, res) => res.sendFile(path.join(__dirname, 'public', 'auth.html')));
app.get('/pay', (req, res) => res.sendFile(path.join(__dirname, 'public', 'pay.html')));
app.get('/conhecer', (req, res) => res.sendFile(path.join(__dirname, 'public', 'conhecer.html')));

// Só começa a ouvir depois que o banco está pronto (schema + 51 tópicos).
ready
  .then(() => {
    app.listen(PORT, () => {
      console.log(`Rumo à Farda rodando em http://localhost:${PORT}`);
    });
  })
  .catch((err) => {
    console.error('Falha ao iniciar o banco de dados:', err);
    process.exit(1);
  });
