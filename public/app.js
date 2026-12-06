'use strict';
/* Rumo à Farda — lógica da página do rastreador (/app). */

const errorBox = document.getElementById('error');
const successBox = document.getElementById('success');

function showError(msg) {
  errorBox.textContent = msg;
  errorBox.style.display = 'block';
  successBox.style.display = 'none';
}
function showSuccess(msg) {
  successBox.textContent = msg;
  successBox.style.display = 'block';
  errorBox.style.display = 'none';
}
function hideMessages() {
  errorBox.style.display = 'none';
  successBox.style.display = 'none';
}
function escapeHtml(s) {
  return String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
}

// Segunda a domingo da semana atual (preenchido por loadToday).
let weekStart = null;
let weekEnd = null;
let todayStr = null;
let todayLog = null; // registro do dia (para o aviso do simulado)
let lastHistory = [];

document.getElementById('logout-link').addEventListener('click', async (e) => {
  e.preventDefault();
  await fetch('/api/auth/logout', { method: 'POST' });
  location.href = '/';
});

document.getElementById('password-form').addEventListener('submit', async (e) => {
  e.preventDefault();
  const err = document.getElementById('password-error');
  const ok = document.getElementById('password-ok');
  err.style.display = 'none';
  ok.style.display = 'none';
  const res = await fetch('/api/auth/change-password', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      currentPassword: document.getElementById('current-password').value,
      newPassword: document.getElementById('new-password').value,
    }),
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    err.textContent = data.error || 'Não consegui trocar a senha.';
    err.style.display = 'block';
    return;
  }
  ok.style.display = 'block';
  e.target.reset();
});

async function loadMe() {
  const res = await fetch('/api/me');
  if (res.status === 401) { location.href = '/auth'; return null; }
  const { user } = await res.json();
  document.getElementById('greeting').textContent = `Olá, ${user.name}!`;
  const exp = new Date(user.accessExpiresAt).toLocaleDateString('pt-BR');
  document.getElementById('access-info').textContent =
    `Plano GMF Fortaleza — acesso de 1 ano por R$ 99,90.`;
  document.getElementById('expiry-badge').textContent =
    user.accessActive ? `Acesso ativo até ${exp}` : `Acesso expirado em ${exp}`;
  if (!user.accessActive) {
    document.getElementById('expired-card').style.display = 'block';
    document.getElementById('expiry-badge').className = 'badge red';
  }
  if (user.isAdmin) {
    document.getElementById('admin-link').style.display = '';
  }
  return user;
}

async function loadToday() {
  const res = await fetch('/api/today');
  if (res.status === 403) {
    document.getElementById('expired-card').style.display = 'block';
    return;
  }
  if (!res.ok) { showError('Não foi possível carregar o direcionamento de hoje.'); return; }
  const data = await res.json();
  document.getElementById('tracker').style.display = 'block';
  todayStr = data.date;
  todayLog = data.log || null;
  if (data.isSaturday) initSimulado(data.date);

  const [y, m, d] = data.date.split('-').map(Number);
  const dateStr = new Date(y, m - 1, d).toLocaleDateString('pt-BR', { weekday: 'long', day: '2-digit', month: '2-digit' });
  document.getElementById('today-date').textContent = `— ${dateStr}`;
  initSteps(data.date);
  initTimers(data.date);

  // No sábado, a revisão de erros aparece em primeiro.
  if (data.isSaturday) {
    const tracker = document.getElementById('tracker');
    tracker.insertBefore(document.getElementById('review-card'), tracker.firstChild);
  }

  const dir = document.getElementById('direction');
  if (data.isSunday) {
    document.getElementById('sunday-note').style.display = 'block';
    dir.innerHTML = '';
  } else {
    dir.innerHTML = data.direction.map((item) => `
      <div class="topic">
        <div>
          <div class="direction-subject">${escapeHtml(item.subject)}</div>
          <div class="direction-topic">${escapeHtml(item.nextTopic || '—')}</div>
          <div class="direction-meta">Tópico ${item.index + 1} de ${item.total}</div>
          ${item.links && item.links.length ? `<div class="direction-links">Estudar aqui: ${item.links.map((l) => `<a href="${escapeHtml(l.url)}" target="_blank" rel="noopener">${escapeHtml(l.label)}</a>`).join(' • ')}</div>` : ''}
        </div>
        <button class="btn dark" data-subject="${escapeHtml(item.subject)}">✓ Estudei este</button>
      </div>`).join('');
    if (data.isSaturday) document.getElementById('saturday-note').style.display = 'block';
  }
  document.getElementById('start-row').style.display = data.isSunday ? 'none' : 'flex';

  dir.querySelectorAll('button[data-subject]').forEach((btn) => {
    btn.addEventListener('click', async () => {
      btn.disabled = true;
      const r = await fetch('/api/topic/done', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ subject: btn.dataset.subject }),
      });
      const result = await r.json();
      if (!r.ok) { showError(result.error || 'Não foi possível avançar o tópico.'); btn.disabled = false; return; }
      showSuccess(result.cycled
        ? `Você completou todos os tópicos de ${btn.dataset.subject}! Voltando ao início da lista.`
        : `Registrado: ${result.studied}. Próximo: ${result.next}.`);
      loadToday();
    });
  });

  if (data.log) {
    document.getElementById('topic').value = data.log.topic || '';
    document.getElementById('done').value = data.log.questionsDone;
    document.getElementById('correct').value = data.log.questionsCorrect;
    document.getElementById('errors-note').value = data.log.errorsNote || '';
    updateLive();
  }

  const w = data.week;
  weekStart = w.start;
  weekEnd = w.end;
  const [wy, wm, wd] = w.start.split('-').map(Number);
  const [sy, sm, sd] = w.end.split('-').map(Number);
  document.getElementById('week-range').textContent =
    `Semana de ${new Date(wy, wm - 1, wd).toLocaleDateString('pt-BR')} a ${new Date(sy, sm - 1, sd).toLocaleDateString('pt-BR')}`;
  document.getElementById('week-done').textContent = w.done;
  document.getElementById('week-correct').textContent = w.correct;
  document.getElementById('week-errors').textContent = w.errors;
  document.getElementById('week-pct').textContent = w.done > 0 ? `${w.pct}%` : '—';
  document.getElementById('week-bar').style.width = `${Math.min(100, Math.round((w.done / w.goal) * 100))}%`;
}

async function loadHistory() {
  const res = await fetch('/api/history');
  if (!res.ok) return;
  const { history } = await res.json();
  const box = document.getElementById('history');
  if (history.length === 0) {
    box.innerHTML = '<p class="muted">Nenhum registro ainda.</p>';
  } else {
    box.innerHTML = `<table>
      <thead><tr><th>Data</th><th>Tópico</th><th>Feitas</th><th>Acertos</th><th>Erros</th><th>%</th></tr></thead>
      <tbody>${history.map((h) => {
        const [y, m, d] = h.date.split('-').map(Number);
        return `<tr>
          <td>${new Date(y, m - 1, d).toLocaleDateString('pt-BR')}</td>
          <td>${h.kind === 'simulado' ? '<span class="badge gold">Simulado</span> ' : ''}${escapeHtml(h.topic || '—')}</td>
          <td>${h.done}</td><td>${h.correct}</td><td>${h.errors}</td><td>${h.done > 0 ? h.pct + '%' : '—'}</td>
        </tr>`;
      }).join('')}</tbody></table>`;
  }
  lastHistory = history;
  renderStreakAndCalendar(history);
}

// Revisar no sábado — itens do caderno de erros, com "Acertei" / "Ainda erro".
async function loadErrors() {
  const box = document.getElementById('saturday-review');
  const res = await fetch('/api/errors');
  if (!res.ok) { box.innerHTML = '<p class="muted">Não foi possível carregar os erros.</p>'; return; }
  const { unresolved, resolved } = await res.json();

  const itemHtml = (item, isResolved) => {
    const [y, m, d] = item.log_date.split('-').map(Number);
    const dateStr = new Date(y, m - 1, d).toLocaleDateString('pt-BR');
    return `<li class="error-item${isResolved ? ' resolved' : ''}">
      <div><strong>${dateStr}${item.topic ? ` — ${escapeHtml(item.topic)}` : ''}:</strong> ${escapeHtml(item.note)}</div>
      <div class="btn-row">
        ${isResolved
          ? `<button class="btn small secondary" data-reopen="${item.id}">Ainda erro</button>`
          : `<button class="btn small" data-resolve="${item.id}">✓ Acertei na revisão</button>
             <button class="btn small secondary" data-reopen="${item.id}">Ainda erro</button>`}
      </div>
    </li>`;
  };

  let html = '';
  if (unresolved.length > 0) {
    html += `<p>Erros para revisar — marque o que você já acertou:</p><ul class="review-list">${unresolved.map((i) => itemHtml(i, false)).join('')}</ul>`;
  }
  if (resolved.length > 0) {
    html += `<p class="muted" style="margin-top:12px;">Já revisados:</p><ul class="review-list">${resolved.map((i) => itemHtml(i, true)).join('')}</ul>`;
  }
  if (!html) {
    // Sem itens ainda: mostra as anotações antigas da semana (de antes deste recurso).
    const weekNotes = lastHistory.filter(
      (h) => (!weekStart || h.date >= weekStart) && (!weekEnd || h.date <= weekEnd) && (h.errorsNote || '').trim()
    );
    if (weekNotes.length === 0) {
      html = '<p class="muted">Nenhum erro anotado nesta semana. Sábado é só revisão leve.</p>';
    } else {
      html = `<ul class="review-list">${weekNotes.map((h) => {
        const [y, m, d] = h.date.split('-').map(Number);
        return `<li><strong>${new Date(y, m - 1, d).toLocaleDateString('pt-BR')} — ${escapeHtml(h.topic || 'Registro do dia')}:</strong> ${escapeHtml(h.errorsNote)}</li>`;
      }).join('')}</ul>`;
    }
  }
  box.innerHTML = html;

  box.querySelectorAll('[data-resolve]').forEach((btn) => {
    btn.addEventListener('click', async () => {
      await fetch(`/api/errors/${btn.dataset.resolve}/resolve`, { method: 'POST' });
      showSuccess('Erro marcado como acertado. Ele saiu da lista de revisão.');
      loadErrors();
    });
  });
  box.querySelectorAll('[data-reopen]').forEach((btn) => {
    btn.addEventListener('click', async () => {
      await fetch(`/api/errors/${btn.dataset.reopen}/reopen`, { method: 'POST' });
      showSuccess('Mantido na lista — revise de novo na próxima semana.');
      loadErrors();
    });
  });
}

// Matérias e progresso — todas as matérias do plano com o próximo tópico.
async function loadSubjects() {
  const box = document.getElementById('subjects');
  const res = await fetch('/api/subjects');
  if (!res.ok) { box.innerHTML = '<p class="muted">Não foi possível carregar o progresso das matérias.</p>'; return; }
  const { subjects } = await res.json();
  box.innerHTML = subjects.map((s) => {
    const pct = s.total > 0 ? Math.round((s.studied / s.total) * 100) : 0;
    return `<div class="subject-card">
      <div><strong>${escapeHtml(s.subject)}</strong> <span class="muted">${escapeHtml(s.weekdayName)}</span></div>
      <div class="muted">${s.studied} de ${s.total} estudados</div>
      <div class="progress"><div style="width:${pct}%"></div></div>
      <div>Próximo: <strong>${escapeHtml(s.nextTopic || '—')}</strong></div>
    </div>`;
  }).join('');
}

// Etapas da noite — checklist do dia, salva no próprio celular (por data).
function initSteps(dateStr) {
  const key = `rf-steps-${dateStr}`;
  let saved = {};
  try { saved = JSON.parse(localStorage.getItem(key) || '{}'); } catch (e) { saved = {}; }
  document.querySelectorAll('.step input[type="checkbox"]').forEach((box) => {
    box.checked = !!saved[box.dataset.step];
    if (box.dataset.bound) return;
    box.dataset.bound = '1';
    box.addEventListener('change', () => {
      saved[box.dataset.step] = box.checked;
      try { localStorage.setItem(key, JSON.stringify(saved)); } catch (e) { /* sem armazenamento */ }
    });
  });
}

// Cronômetros das etapas — contagem regressiva, salva por data no celular.
const TIMER_MINUTES = { teoria: 40, questoes: 40, correcao: 30 };
let timerDate = null;
let timerState = {};

function timerKey(dateStr) { return `rf-timers-${dateStr}`; }
function saveTimers() {
  try { localStorage.setItem(timerKey(timerDate), JSON.stringify(timerState)); } catch (e) { /* sem armazenamento */ }
}
function fmtClock(totalSeconds) {
  const m = Math.floor(totalSeconds / 60);
  const s = totalSeconds % 60;
  return `${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}`;
}
function renderTimer(step) {
  const box = document.querySelector(`.timer[data-timer="${step}"]`);
  if (!box) return;
  const t = timerState[step];
  box.querySelector('.timer-display').textContent = fmtClock(t.remaining);
  box.classList.toggle('done', t.remaining === 0);
  box.querySelector('.timer-btn').textContent = t.remaining === 0 ? 'Recomeçar' : (t.running ? 'Pausar' : 'Iniciar');
}
function renderAllTimers() { Object.keys(TIMER_MINUTES).forEach(renderTimer); }

function markStepDone(step) {
  const box = document.querySelector(`.step input[data-step="${step}"]`);
  if (box && !box.checked) {
    box.checked = true;
    box.dispatchEvent(new Event('change'));
  }
}

function finishStep(step, silent) {
  const t = timerState[step];
  t.remaining = 0;
  t.running = false;
  saveTimers();
  renderTimer(step);
  markStepDone(step);
  if (!silent) {
    const name = step === 'teoria' ? 'Teoria' : step === 'questoes' ? 'Questões' : 'Correção';
    showSuccess(`Tempo da ${name} acabou. Bora para a próxima etapa!`);
  }
}

function initTimers(dateStr) {
  timerDate = dateStr;
  try { timerState = JSON.parse(localStorage.getItem(timerKey(dateStr)) || '{}'); } catch (e) { timerState = {}; }
  const now = Date.now();
  for (const [step, mins] of Object.entries(TIMER_MINUTES)) {
    if (!timerState[step] || typeof timerState[step].remaining !== 'number') {
      timerState[step] = { remaining: mins * 60, running: false, updatedAt: now };
    }
    const t = timerState[step];
    if (t.running) {
      t.remaining = Math.max(0, t.remaining - Math.floor((now - t.updatedAt) / 1000));
      t.updatedAt = now;
      if (t.remaining === 0) { t.running = false; finishStep(step, true); }
    }
  }
  saveTimers();
  renderAllTimers();
}

function toggleTimer(step) {
  const t = timerState[step];
  if (!t) return;
  const now = Date.now();
  if (t.remaining === 0) {
    t.remaining = TIMER_MINUTES[step] * 60;
    t.running = true;
    t.updatedAt = now;
  } else if (t.running) {
    t.remaining = Math.max(0, t.remaining - Math.floor((now - t.updatedAt) / 1000));
    t.running = false;
    t.updatedAt = now;
  } else {
    t.running = true;
    t.updatedAt = now;
  }
  saveTimers();
  renderTimer(step);
}

setInterval(() => {
  if (!timerDate) return;
  const now = Date.now();
  let changed = false;
  for (const step of Object.keys(TIMER_MINUTES)) {
    const t = timerState[step];
    if (t && t.running) {
      t.remaining = Math.max(0, t.remaining - Math.floor((now - t.updatedAt) / 1000));
      t.updatedAt = now;
      changed = true;
      if (t.remaining === 0) { t.running = false; finishStep(step, false); }
    }
  }
  if (changed) { saveTimers(); renderAllTimers(); }
}, 1000);

document.querySelectorAll('.timer-btn').forEach((btn) => {
  btn.addEventListener('click', () => toggleTimer(btn.closest('.timer').dataset.timer));
});

document.getElementById('start-mission').addEventListener('click', () => {
  const t = timerState.teoria;
  if (t && t.remaining > 0 && !t.running) toggleTimer('teoria');
  document.getElementById('steps-card').scrollIntoView({ behavior: 'smooth' });
});

// ---------------------------------------------------------------------------
// Simulado de sábado — treino cronometrado, salvo por data no celular
// (mesmo padrão dos cronômetros das etapas: chave rf-simulado-<data>).
// ---------------------------------------------------------------------------
const SIMULADO_DEFAULT = { questions: 20, minutesPer: 3 };
let simuladoDate = null;
let simuladoState = null;

function simuladoKey(dateStr) { return `rf-simulado-${dateStr}`; }
function saveSimulado() {
  try { localStorage.setItem(simuladoKey(simuladoDate), JSON.stringify(simuladoState)); } catch (e) { /* sem armazenamento */ }
}
function simuladoTotalSeconds() {
  return simuladoState.questions * simuladoState.minutesPer * 60;
}
function resetSimuladoTimer() {
  const now = Date.now();
  simuladoState.remaining = simuladoTotalSeconds();
  simuladoState.running = false;
  simuladoState.updatedAt = now;
  saveSimulado();
  renderSimulado();
}

function renderSimulado() {
  const card = document.getElementById('simulado-card');
  if (!card || !simuladoState) return;
  document.querySelectorAll('#simulado-qty-row [data-qty]').forEach((btn) => {
    btn.classList.toggle('qty-selected', Number(btn.dataset.qty) === simuladoState.questions);
  });
  document.getElementById('simulado-min').value = simuladoState.minutesPer;
  document.getElementById('simulado-total').textContent = `${simuladoState.questions * simuladoState.minutesPer} min`;
  document.getElementById('simulado-display').textContent = fmtClock(simuladoState.remaining);
  document.getElementById('simulado-toggle').textContent =
    simuladoState.remaining === 0 ? 'Recomeçar' : (simuladoState.running ? 'Pausar' : 'Iniciar');
  document.getElementById('simulado-timer').classList.toggle('done', simuladoState.remaining === 0);
  // Aviso: salvar o simulado substitui um registro de estudo do dia.
  document.getElementById('simulado-warn').style.display =
    (todayLog && todayLog.kind !== 'simulado') ? 'block' : 'none';
}

function toggleSimuladoTimer() {
  if (!simuladoState) return;
  const now = Date.now();
  if (simuladoState.remaining === 0) {
    simuladoState.remaining = simuladoTotalSeconds();
    simuladoState.running = true;
    simuladoState.updatedAt = now;
  } else if (simuladoState.running) {
    simuladoState.remaining = Math.max(0, simuladoState.remaining - Math.floor((now - simuladoState.updatedAt) / 1000));
    simuladoState.running = false;
    simuladoState.updatedAt = now;
  } else {
    simuladoState.running = true;
    simuladoState.updatedAt = now;
  }
  saveSimulado();
  renderSimulado();
}

function initSimulado(dateStr) {
  document.getElementById('simulado-card').style.display = 'block';
  simuladoDate = dateStr;
  try { simuladoState = JSON.parse(localStorage.getItem(simuladoKey(dateStr)) || 'null'); } catch (e) { simuladoState = null; }
  const now = Date.now();
  if (!simuladoState || typeof simuladoState.remaining !== 'number') {
    simuladoState = { ...SIMULADO_DEFAULT, remaining: SIMULADO_DEFAULT.questions * SIMULADO_DEFAULT.minutesPer * 60, running: false, updatedAt: now };
  }
  if (simuladoState.running) {
    simuladoState.remaining = Math.max(0, simuladoState.remaining - Math.floor((now - simuladoState.updatedAt) / 1000));
    simuladoState.updatedAt = now;
    if (simuladoState.remaining === 0) simuladoState.running = false;
  }
  saveSimulado();
  renderSimulado();
  bindSimuladoOnce();
}

function bindSimuladoOnce() {
  const card = document.getElementById('simulado-card');
  if (card.dataset.bound) return;
  card.dataset.bound = '1';

  document.querySelectorAll('#simulado-qty-row [data-qty]').forEach((btn) => {
    btn.addEventListener('click', () => {
      simuladoState.questions = Number(btn.dataset.qty);
      resetSimuladoTimer();
    });
  });
  document.getElementById('simulado-min').addEventListener('change', (e) => {
    const v = Math.max(1, Math.min(10, parseInt(e.target.value, 10) || 3));
    simuladoState.minutesPer = v;
    resetSimuladoTimer();
  });
  document.getElementById('simulado-toggle').addEventListener('click', toggleSimuladoTimer);
  document.getElementById('simulado-save').addEventListener('click', saveSimuladoLog);
}

setInterval(() => {
  if (!simuladoDate || !simuladoState || !simuladoState.running) return;
  const now = Date.now();
  simuladoState.remaining = Math.max(0, simuladoState.remaining - Math.floor((now - simuladoState.updatedAt) / 1000));
  simuladoState.updatedAt = now;
  if (simuladoState.remaining === 0) {
    simuladoState.running = false;
    saveSimulado();
    renderSimulado();
    showSuccess('Tempo do simulado acabou! Anote quantas fez e quantas acertou e salve abaixo.');
    return;
  }
  saveSimulado();
  renderSimulado();
}, 1000);

async function saveSimuladoLog() {
  const done = Math.max(0, parseInt(document.getElementById('simulado-done').value, 10) || 0);
  const correct = Math.max(0, Math.min(done, parseInt(document.getElementById('simulado-correct').value, 10) || 0));
  if (done === 0) { showError('Informe quantas questões você fez no simulado.'); return; }
  if (done > simuladoState.questions) {
    showError(`Você escolheu ${simuladoState.questions} questões — o número de feitas não pode ser maior que isso.`);
    return;
  }
  // Um registro por dia: se já existe um registro de estudo hoje, avisar e
  // pedir confirmação antes de substituir.
  if (todayLog && todayLog.kind !== 'simulado') {
    const ok = confirm(`Já existe um registro de estudo hoje (${todayLog.topic || 'sem tópico'}). Salvar o simulado vai substituir o registro do dia. Continuar?`);
    if (!ok) return;
  }
  hideMessages();
  const res = await fetch('/api/log', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      topic: 'Simulado de sábado',
      questionsDone: done,
      questionsCorrect: correct,
      errorsNote: '',
      kind: 'simulado',
    }),
  });
  const data = await res.json();
  if (!res.ok) { showError(data.error || 'Não foi possível salvar o simulado.'); return; }
  showSuccess(`Simulado salvo! ${done} feitas, ${correct} certas (${data.pct}%).`);
  loadToday();
  loadHistory();
  loadErrors();
}

// Sequência de dias + calendário do mês — tudo no cliente, a partir do histórico.
function parseYMD(s) {
  const [y, m, d] = s.split('-').map(Number);
  return new Date(y, m - 1, d);
}
function fmtYMD(d) {
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}

function computeStreak(dates) {
  const set = new Set(dates);
  if (!todayStr) return 0;
  const cursor = parseYMD(todayStr);
  // Se hoje é dia de estudo e ainda não tem registro, a sequência conta até ontem.
  if (cursor.getDay() !== 0 && !set.has(todayStr)) cursor.setDate(cursor.getDate() - 1);
  let streak = 0;
  for (let i = 0; i < 400; i++) {
    if (cursor.getDay() === 0) { cursor.setDate(cursor.getDate() - 1); continue; } // domingo não quebra
    if (set.has(fmtYMD(cursor))) { streak++; cursor.setDate(cursor.getDate() - 1); }
    else break;
  }
  return streak;
}

function renderStreakAndCalendar(history) {
  const dates = history.map((h) => h.date);
  const streak = computeStreak(dates);
  document.getElementById('streak-badge').textContent = streak === 1 ? '1 dia seguido' : `${streak} dias seguidos`;
  document.getElementById('streak-note').textContent = streak > 0
    ? 'Sem falhar de segunda a sábado.'
    : 'Registre hoje para começar a sequência.';
  const set = new Set(dates);
  const today = todayStr ? parseYMD(todayStr) : new Date();
  const y = today.getFullYear();
  const m = today.getMonth();
  const first = new Date(y, m, 1);
  const daysInMonth = new Date(y, m + 1, 0).getDate();
  const monthName = today.toLocaleDateString('pt-BR', { month: 'long', year: 'numeric' });
  let html = `<p class="muted" style="margin:0 0 4px;"><strong>${monthName}</strong></p><div class="calendar">`;
  ['D', 'S', 'T', 'Q', 'Q', 'S', 'S'].forEach((h) => { html += `<div class="cal-head">${h}</div>`; });
  for (let i = 0; i < first.getDay(); i++) html += '<div></div>';
  for (let d = 1; d <= daysInMonth; d++) {
    const key = fmtYMD(new Date(y, m, d));
    const cls = ['cal-day'];
    if (set.has(key)) cls.push('has-log');
    if (key === todayStr) cls.push('today');
    if (key > todayStr) cls.push('future');
    html += `<div class="${cls.join(' ')}">${d}</div>`;
  }
  html += '</div>';
  document.getElementById('calendar').innerHTML = html;
}

function updateLive() {
  const done = parseInt(document.getElementById('done').value, 10) || 0;
  const correct = Math.min(done, parseInt(document.getElementById('correct').value, 10) || 0);
  document.getElementById('live-errors').textContent = done - correct;
  document.getElementById('live-pct').textContent = done > 0 ? `${Math.round((correct / done) * 100)}%` : '—';
}
document.getElementById('done').addEventListener('input', updateLive);
document.getElementById('correct').addEventListener('input', updateLive);

document.getElementById('log-form').addEventListener('submit', async (e) => {
  e.preventDefault();
  hideMessages();
  const res = await fetch('/api/log', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      topic: document.getElementById('topic').value.trim(),
      questionsDone: document.getElementById('done').value,
      questionsCorrect: document.getElementById('correct').value,
      errorsNote: document.getElementById('errors-note').value.trim(),
    }),
  });
  const data = await res.json();
  if (!res.ok) { showError(data.error || 'Não foi possível salvar o registro.'); return; }
  showSuccess(`Registro salvo! Erros: ${data.errors} • Acerto: ${data.pct}%.`);
  loadToday();
  loadHistory();
  loadErrors();
});

// ---------------------------------------------------------------------------
// Banco de questões — filtros, sorteio, resposta e gabarito na hora.
// O estado da rodada fica só em memória (nada salvo no celular).
// ---------------------------------------------------------------------------
let qMeta = [];
let qRound = null; // { questions, index, correctCount }

function qFillTopics() {
  const subjectSel = document.getElementById('q-subject');
  const topicSel = document.getElementById('q-topic');
  const subject = subjectSel.value;
  const entry = qMeta.find((m) => m.subject === subject);
  const topics = entry ? entry.topics : [];
  topicSel.innerHTML = '<option value="">Todos os tópicos</option>' +
    topics.map((t) => `<option value="${escapeHtml(t)}">${escapeHtml(t)}</option>`).join('');
}

async function loadQuestionsMeta() {
  const res = await fetch('/api/questions/meta');
  if (!res.ok) return;
  qMeta = await res.json();
  const subjectSel = document.getElementById('q-subject');
  subjectSel.innerHTML = '<option value="">Todas as matérias</option>' +
    qMeta.map((m) => `<option value="${escapeHtml(m.subject)}">${escapeHtml(m.subject)}</option>`).join('');
  qFillTopics();
  subjectSel.addEventListener('change', qFillTopics);
}

async function loadQuestionStats() {
  const box = document.getElementById('questions-stats');
  const res = await fetch('/api/questions/stats');
  if (!res.ok) { box.textContent = ''; return; }
  const s = await res.json();
  box.textContent = s.answered === 0
    ? 'Você ainda não respondeu nenhuma questão. Bora começar?'
    : `Você já respondeu ${s.answered} ${s.answered === 1 ? 'questão' : 'questões'} • ${s.pct}% de acerto.`;
}

function qLetters(n) {
  return ['A', 'B', 'C', 'D', 'E'].slice(0, n);
}

function renderQuestion() {
  const q = qRound.questions[qRound.index];
  const total = qRound.questions.length;
  document.getElementById('q-progress-bar').style.width = `${Math.round(((qRound.index) / total) * 100)}%`;
  document.getElementById('q-progress-text').textContent = `Questão ${qRound.index + 1} de ${total}`;
  document.getElementById('q-round-score').textContent = qRound.index > 0
    ? `• ${qRound.correctCount} ${qRound.correctCount === 1 ? 'acerto' : 'acertos'} até agora`
    : '';
  document.getElementById('q-feedback').style.display = 'none';
  document.getElementById('q-next').style.display = 'none';

  const letters = qLetters(q.options.length);
  document.getElementById('q-question').innerHTML = `
    <p><span class="badge gold">${escapeHtml(q.subject)}</span> <span class="muted">${escapeHtml(q.topic)}</span></p>
    <p class="q-statement">${escapeHtml(q.statement)}</p>
    ${q.options.map((opt, i) => `
      <button type="button" class="q-option" data-answer="${i}">
        <span class="q-letter">${letters[i]})</span>${escapeHtml(opt)}
      </button>`).join('')}`;

  document.querySelectorAll('#q-question .q-option').forEach((btn) => {
    btn.addEventListener('click', () => answerQuestion(Number(btn.dataset.answer)));
  });
}

async function answerQuestion(answerIdx) {
  const q = qRound.questions[qRound.index];
  document.querySelectorAll('#q-question .q-option').forEach((btn) => { btn.disabled = true; });
  const res = await fetch(`/api/questions/${encodeURIComponent(q.id)}/answer`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ answer: answerIdx }),
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) { showError(data.error || 'Não foi possível registrar a resposta.'); return; }

  const buttons = document.querySelectorAll('#q-question .q-option');
  buttons.forEach((btn) => {
    const idx = Number(btn.dataset.answer);
    if (idx === data.correctAnswer) btn.classList.add('correct');
    if (idx === answerIdx && !data.correct) btn.classList.add('wrong');
  });

  const feedback = document.getElementById('q-feedback');
  feedback.style.display = 'block';
  if (data.correct) {
    qRound.correctCount++;
    feedback.className = 'q-feedback ok';
    feedback.innerHTML = `<strong>✓ Você acertou!</strong>${data.explanation ? `<br>${escapeHtml(data.explanation)}` : ''}`;
  } else {
    feedback.className = 'q-feedback bad';
    feedback.innerHTML = `<strong>✗ Errou — a certa é a ${qLetters(q.options.length)[data.correctAnswer]}.</strong> Ela foi para o seu caderno de erros, para revisar no sábado.${data.explanation ? `<br>${escapeHtml(data.explanation)}` : ''}`;
    loadErrors(); // atualiza o caderno de erros com o item novo
  }

  const isLast = qRound.index === qRound.questions.length - 1;
  const nextBtn = document.getElementById('q-next');
  nextBtn.textContent = isLast ? 'Ver resultado da rodada' : 'Próxima →';
  nextBtn.style.display = '';
  document.getElementById('q-progress-bar').style.width = `${Math.round(((qRound.index + 1) / qRound.questions.length) * 100)}%`;
  loadQuestionStats();
}

function finishRound() {
  const total = qRound.questions.length;
  const pct = Math.round((qRound.correctCount / total) * 100);
  document.getElementById('q-question').innerHTML =
    `<p class="q-statement"><strong>Fim da rodada!</strong><br>Você acertou ${qRound.correctCount} de ${total} questões (${pct}%).</p>`;
  document.getElementById('q-feedback').style.display = 'none';
  document.getElementById('q-next').style.display = 'none';
  qRound = null;
}

async function startRound(limit) {
  hideMessages();
  const subject = document.getElementById('q-subject').value;
  const topic = document.getElementById('q-topic').value;
  const params = new URLSearchParams({ limit: String(limit) });
  if (subject) params.set('subject', subject);
  if (topic) params.set('topic', topic);
  const res = await fetch(`/api/questions?${params.toString()}`);
  if (!res.ok) { showError('Não foi possível sortear as questões.'); return; }
  const { questions } = await res.json();
  document.getElementById('q-empty').style.display = questions.length === 0 ? 'block' : 'none';
  document.getElementById('q-round').style.display = questions.length === 0 ? 'none' : 'block';
  if (questions.length === 0) return;
  qRound = { questions, index: 0, correctCount: 0 };
  renderQuestion();
}

document.getElementById('q-draw-10').addEventListener('click', () => startRound(10));
document.getElementById('q-draw-20').addEventListener('click', () => startRound(20));
document.getElementById('q-next').addEventListener('click', () => {
  if (!qRound) return;
  if (qRound.index === qRound.questions.length - 1) { finishRound(); return; }
  qRound.index++;
  renderQuestion();
});
document.getElementById('q-errors-link').addEventListener('click', () => {
  document.getElementById('review-card').scrollIntoView({ behavior: 'smooth' });
});

(async () => {
  const user = await loadMe();
  if (!user) return;
  if (user.accessActive) {
    await loadToday();
    await loadHistory();
    await loadErrors();
    await loadSubjects();
    await loadQuestionsMeta();
    await loadQuestionStats();
  }
})();
