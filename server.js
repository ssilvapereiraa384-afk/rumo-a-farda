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
const path = require('node:path');
const { db, TOPICS, WEEK_PLAN, WEEKLY_QUESTION_GOAL, nextTopicFor, topicLinksFor, advanceTopic, ready } = require('./db');

const app = express();
const PORT = process.env.PORT || 3000;

const SESSION_SECRET = process.env.SESSION_SECRET || 'dev-secret-trocar-em-producao';
if (!process.env.SESSION_SECRET) {
  console.warn('[AVISO] SESSION_SECRET não definido — usando segredo de desenvolvimento. Defina um segredo forte em produção.');
}

app.use(express.json());
app.use(express.urlencoded({ extended: false }));
app.use(
  session({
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
// Rastreador: direcionamento do dia, registro diário, resumo semanal
// ---------------------------------------------------------------------------
app.get('/api/today', requireAuth, requireActiveAccess, async (req, res) => {
  const { date, weekday } = spParts();
  const subjects = WEEK_PLAN[weekday] || [];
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
    direction,
    log: log
      ? {
          topic: log.topic,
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
      goal: WEEKLY_QUESTION_GOAL,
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

// Salva/atualiza o registro do dia.
app.post('/api/log', requireAuth, requireActiveAccess, async (req, res) => {
  const { date } = spParts();
  const questionsDone = Math.max(0, parseInt(req.body.questionsDone, 10) || 0);
  const questionsCorrect = Math.max(0, Math.min(questionsDone, parseInt(req.body.questionsCorrect, 10) || 0));
  const topic = String(req.body.topic || '').slice(0, 200);
  const errorsNote = String(req.body.errorsNote || '').slice(0, 2000);
  const nowIso = new Date().toISOString();

  await db.run(
    `INSERT INTO study_logs (user_id, date, topic, questions_done, questions_correct, errors_note, updated_at)
     VALUES ($1, $2, $3, $4, $5, $6, $7)
     ON CONFLICT(user_id, date) DO UPDATE SET
       topic = EXCLUDED.topic,
       questions_done = EXCLUDED.questions_done,
       questions_correct = EXCLUDED.questions_correct,
       errors_note = EXCLUDED.errors_note,
       updated_at = EXCLUDED.updated_at`,
    [req.user.id, date, topic, questionsDone, questionsCorrect, errorsNote, nowIso]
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
    `SELECT date, topic, questions_done, questions_correct, errors_note
     FROM study_logs WHERE user_id = $1 ORDER BY date DESC LIMIT 30`,
    [req.user.id]
  );
  res.json({
    history: rows.map((r) => ({
      date: r.date,
      topic: r.topic,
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
  res.json({
    answered,
    correct,
    pct: answered > 0 ? Math.round((correct / answered) * 100) : 0,
  });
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
// Admin — dono: lista usuários e validade do acesso
// ---------------------------------------------------------------------------
app.get('/api/admin/users', requireAuth, requireAdmin, async (req, res) => {
  const rows = await db.all(
    `SELECT id, name, email, is_admin, access_expires_at, created_at
     FROM users ORDER BY created_at ASC`
  );
  res.json({
    users: rows.map((r) => ({
      id: r.id,
      name: r.name,
      email: r.email,
      isAdmin: r.is_admin === 1,
      accessExpiresAt: r.access_expires_at,
      accessActive: new Date(r.access_expires_at).getTime() > Date.now(),
      createdAt: r.created_at,
    })),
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

// Páginas
app.get('/app', (req, res) => res.sendFile(path.join(__dirname, 'public', 'app.html')));
app.get('/admin', (req, res) => res.sendFile(path.join(__dirname, 'public', 'admin.html')));
app.get('/auth', (req, res) => res.sendFile(path.join(__dirname, 'public', 'auth.html')));
app.get('/pay', (req, res) => res.sendFile(path.join(__dirname, 'public', 'pay.html')));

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
