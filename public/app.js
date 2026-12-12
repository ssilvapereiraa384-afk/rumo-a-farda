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
function firstNameOf(name) {
  return String(name || '').trim().split(/\s+/)[0] || '';
}

// Índice das apostilas (data/apostilas.json, chave "Matéria|||Tópico").
// Carregado uma vez e guardado em memória; se falhar, só não mostra o
// botão "Ler apostila" — nada quebra.
let apostilasCache = null;
async function loadApostilasIndex() {
  if (apostilasCache) return apostilasCache;
  try {
    const r = await fetch('data/apostilas.json');
    if (!r.ok) throw new Error('HTTP ' + r.status);
    apostilasCache = await r.json();
  } catch (_) { apostilasCache = {}; }
  return apostilasCache;
}

// Seletor de abas (Tabela | Questões) — igual ao da tabela: a aba ativa
// fica destacada e só a parte dela aparece.
function showTabs() {
  document.getElementById('tabs').style.display = 'grid';
}
function setTab(tab) {
  document.querySelectorAll('#tabs .tab').forEach((b) => {
    const active = b.dataset.tab === tab;
    b.classList.toggle('active', active);
    b.setAttribute('aria-selected', active ? 'true' : 'false');
  });
  document.querySelectorAll('#tracker [data-tab-section]').forEach((sec) => {
    let show = sec.dataset.tabSection === tab;
    // O formulário e o cartão da rotina têm visibilidade própria (aberto /
    // fechado): trocar de aba não pode ressuscitar o formulário depois de
    // "Preencher depois", nem sumir com o cartão-resumo.
    if (sec.id === 'routine-form-card') show = show && routineFormOpen;
    if (sec.id === 'routine-card') show = show && routineCardVisible;
    sec.style.display = show ? '' : 'none';
  });
}
document.querySelectorAll('#tabs .tab').forEach((b) => {
  b.addEventListener('click', () => setTab(b.dataset.tab));
});

// Segunda a domingo da semana atual (preenchido por loadToday).
let weekStart = null;
let weekEnd = null;
let todayStr = null; // o dia de hoje de verdade — âncora da sequência (não muda ao navegar)
let realToday = null; // YYYY-MM-DD de hoje, vindo do servidor
let viewDate = null; // dia que está na tela (navegação HOJE ← →)
let todayLog = null; // registro do dia (para o aviso do simulado)
let lastHistory = [];

// ---------------------------------------------------------------------------
// Minha rotina — dias, horário, idade e interesses do aluno (de /api/me).
// Padrões do plano quando o aluno ainda não salvou a rotina.
// ---------------------------------------------------------------------------
const DEFAULT_ROUTINE = { studyDays: [1, 2, 3, 4, 5, 6], studyStartTime: '21:30', age: null, interests: [], hasRoutine: false };
const FALLBACK_SUBJECTS = ['Português', 'Atualidades', 'Constitucional', 'Direitos Humanos', 'Raciocínio Lógico', 'Informática', 'Administrativo', 'Conhecimentos sobre Fortaleza', 'Penal', 'Processo Penal', 'Legislação Específica'];
const DAY_SHORT = ['Dom', 'Seg', 'Ter', 'Qua', 'Qui', 'Sex', 'Sáb'];
const DAY_FULL = ['domingo', 'segunda-feira', 'terça-feira', 'quarta-feira', 'quinta-feira', 'sexta-feira', 'sábado'];
let myRoutine = { ...DEFAULT_ROUTINE };
let routinePending = false; // onboarding aberto: a tabela só aparece depois de salvar (ou de "Preencher depois")
let routineFormBuilt = false;
let routineFormOpen = false; // o formulário está aberto na tela
let routineCardVisible = false; // o cartão-resumo/convite está visível
let subjectsList = []; // nomes das matérias vindos de /api/subjects

function normalizeRoutine(r) {
  const base = { ...DEFAULT_ROUTINE, studyDays: [...DEFAULT_ROUTINE.studyDays], interests: [] };
  if (!r || typeof r !== 'object') return base;
  if (Array.isArray(r.studyDays) && r.studyDays.length) {
    base.studyDays = [...new Set(r.studyDays.map(Number))].filter((d) => d >= 0 && d <= 6);
    if (base.studyDays.length === 0) base.studyDays = [...DEFAULT_ROUTINE.studyDays];
  }
  if (typeof r.studyStartTime === 'string' && /^\d{2}:\d{2}$/.test(r.studyStartTime)) base.studyStartTime = r.studyStartTime;
  if (r.age === null || r.age === undefined || r.age === '') base.age = null;
  else { const a = Number(r.age); if (Number.isFinite(a)) base.age = a; }
  if (Array.isArray(r.interests)) base.interests = r.interests.map(String);
  base.hasRoutine = r.hasRoutine === true;
  return base;
}

function fmtTimeShort(hhmm) {
  const [h, m] = String(hhmm).split(':');
  return `${Number(h)}h${m}`;
}
function addMinutes(hhmm, mins) {
  const [h, m] = String(hhmm).split(':').map(Number);
  const total = ((h * 60 + m + mins) % (24 * 60) + (24 * 60)) % (24 * 60);
  return `${String(Math.floor(total / 60)).padStart(2, '0')}:${String(total % 60).padStart(2, '0')}`;
}
// Etapas da noite a partir do horário inicial da rotina:
// Teoria 40 min, pausa 10 min, Questões 40 min, Correção 30 min.
function renderStepTimes(start) {
  const teoria = document.getElementById('step-time-teoria');
  if (!teoria) return;
  teoria.textContent = `${fmtTimeShort(start)} – ${fmtTimeShort(addMinutes(start, 40))}`;
  document.getElementById('step-time-questoes').textContent = `${fmtTimeShort(addMinutes(start, 50))} – ${fmtTimeShort(addMinutes(start, 90))}`;
  document.getElementById('step-time-correcao').textContent = `até ${fmtTimeShort(addMinutes(start, 120))}`;
}
function nextStudyDay(fromWeekday) {
  const days = myRoutine.studyDays.length ? myRoutine.studyDays : DEFAULT_ROUTINE.studyDays;
  for (let i = 1; i <= 7; i++) {
    const d = (fromWeekday + i) % 7;
    if (days.includes(d)) return d;
  }
  return 1;
}
function routineDaysText(days) {
  const sorted = [...days].sort((a, b) => a - b);
  if (sorted.length === 6 && sorted.join() === '1,2,3,4,5,6') return 'Segunda a sábado';
  if (sorted.length === 7) return 'Todos os dias';
  return sorted.map((d) => DAY_SHORT[d]).join(', ');
}
function renderRoutineCard() {
  const card = document.getElementById('routine-card');
  const r = myRoutine;
  const editBtn = document.getElementById('routine-edit');
  const openBtn = document.getElementById('routine-open');
  if (r.hasRoutine) {
    document.getElementById('routine-summary').innerHTML =
      `<strong>${escapeHtml(routineDaysText(r.studyDays))}</strong> · começa às <strong>${escapeHtml(fmtTimeShort(r.studyStartTime))}</strong>` +
      (r.age !== null && r.age !== undefined ? ` · ${escapeHtml(String(r.age))} anos` : '') +
      `<br><span class="muted">Interesses: ${r.interests.length ? escapeHtml(r.interests.join(', ')) : '—'}</span>`;
    editBtn.style.display = '';
    openBtn.style.display = 'none';
  } else {
    // Sem rotina salva: cartão pequeno com o convite para montar a rotina.
    // O formulário aparece logo abaixo da missão; este cartão fica no lugar
    // dele quando o aluno toca em "Preencher depois".
    document.getElementById('routine-summary').innerHTML =
      'Você ainda não montou sua rotina — a plataforma se adapta a você: só mostra missão nos seus dias e no seu horário.';
    editBtn.style.display = 'none';
    openBtn.style.display = '';
  }
  card.style.display = 'block';
  routineCardVisible = true;
}

function subjectNamesForForm() {
  return subjectsList.length ? subjectsList : FALLBACK_SUBJECTS;
}
function buildRoutineInterests(names) {
  const box = document.getElementById('routine-interests');
  const checked = new Set([...box.querySelectorAll('input:checked')].map((i) => i.value));
  box.innerHTML = names.map((n) => `<label><input type="checkbox" value="${escapeHtml(n)}" ${checked.has(n) || myRoutine.interests.includes(n) ? 'checked' : ''}> ${escapeHtml(n)}</label>`).join('');
}
function buildRoutineForm() {
  const daysBox = document.getElementById('routine-days');
  const order = [1, 2, 3, 4, 5, 6, 0]; // seg a dom
  daysBox.innerHTML = order.map((d) => `<label><input type="checkbox" value="${d}" ${myRoutine.studyDays.includes(d) ? 'checked' : ''}> ${DAY_SHORT[d]}</label>`).join('');
  buildRoutineInterests(subjectNamesForForm());
  document.getElementById('routine-start').value = myRoutine.studyStartTime;
  document.getElementById('routine-age').value = myRoutine.age ?? '';
  routineFormBuilt = true;
}
function showRoutineForm(editing) {
  buildRoutineForm();
  document.getElementById('routine-form-title').textContent = editing ? 'Editar minha rotina' : 'Minha rotina';
  document.getElementById('routine-form-card').style.display = 'block';
  routineFormOpen = true;
  // O formulário fica logo abaixo da missão — o cartão-resumo some enquanto
  // ele está aberto, e a missão continua visível acima dele (nada de rolar
  // a tela para baixo na abertura).
  document.getElementById('routine-card').style.display = 'none';
  routineCardVisible = false;
  document.getElementById('routine-cancel').style.display = editing ? '' : 'none';
  document.getElementById('routine-later').style.display = editing ? 'none' : '';
  document.getElementById('routine-error').style.display = 'none';
}
function hideRoutineForm() {
  document.getElementById('routine-form-card').style.display = 'none';
  routineFormOpen = false;
}

document.getElementById('routine-form').addEventListener('submit', async (e) => {
  e.preventDefault();
  const err = document.getElementById('routine-error');
  err.style.display = 'none';
  const studyDays = [...document.querySelectorAll('#routine-days input:checked')].map((i) => Number(i.value));
  const studyStartTime = document.getElementById('routine-start').value;
  const ageRaw = document.getElementById('routine-age').value.trim();
  const age = ageRaw === '' ? null : Number(ageRaw);
  const interests = [...document.querySelectorAll('#routine-interests input:checked')].map((i) => i.value);
  if (studyDays.length === 0) {
    err.textContent = 'Escolha pelo menos 1 dia da semana para estudar.';
    err.style.display = 'block';
    return;
  }
  if (!/^\d{2}:\d{2}$/.test(studyStartTime)) {
    err.textContent = 'Escolha o horário em que você começa a estudar.';
    err.style.display = 'block';
    return;
  }
  if (age !== null && (!Number.isFinite(age) || age < 0 || age > 120)) {
    err.textContent = 'A idade precisa estar entre 0 e 120 anos — ou deixe em branco.';
    err.style.display = 'block';
    return;
  }
  const btn = document.getElementById('routine-save');
  btn.disabled = true;
  btn.textContent = 'Salvando…';
  try {
    const res = await fetch('/api/routine', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ studyDays, studyStartTime, age, interests }),
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) {
      err.textContent = data.error || 'Não consegui salvar sua rotina. Tente de novo.';
      err.style.display = 'block';
      return;
    }
    myRoutine = normalizeRoutine(data.routine || { studyDays, studyStartTime, age, interests, hasRoutine: true });
    myRoutine.hasRoutine = true;
    routinePending = false;
    hideRoutineForm();
    renderRoutineCard();
    renderStepTimes(myRoutine.studyStartTime);
    showSuccess('Rotina salva! A plataforma agora segue os seus dias e horários.');
    loadToday(viewDate);
  } finally {
    btn.disabled = false;
    btn.textContent = 'Salvar minha rotina';
  }
});
document.getElementById('routine-edit').addEventListener('click', () => showRoutineForm(true));
document.getElementById('routine-open').addEventListener('click', () => showRoutineForm(false));
document.getElementById('routine-cancel').addEventListener('click', () => {
  hideRoutineForm();
  renderRoutineCard();
});
document.getElementById('routine-later').addEventListener('click', () => {
  // "Preencher depois": o formulário some e fica só o cartão pequeno com o
  // convite para montar a rotina — a missão e a tabela continuam na tela.
  hideRoutineForm();
  renderRoutineCard();
});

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
  // Abertura — igual à tabela: "Olá, [nome]", frase pessoal e selo dourado
  // com o acesso. Nunca "vitalício": o acesso é de 1 ano (admin: 10 anos),
  // então o selo mostra a data de validade.
  const first = firstNameOf(user.name);
  document.getElementById('greeting').textContent = `Olá, ${first}`;
  document.getElementById('welcome-phrase').textContent = user.isAdmin
    ? 'Você é o administrador da plataforma — controle total.'
    : `Esta plataforma foi feita para você, ${first} — seu estudo, do seu jeito.`;
  const exp = new Date(user.accessExpiresAt).toLocaleDateString('pt-BR');
  const badge = document.getElementById('expiry-badge');
  badge.textContent = user.accessActive
    ? (user.isAdmin ? `✓ Admin · Acesso até ${exp}` : `✓ Acesso até ${exp}`)
    : `Acesso expirado em ${exp}`;
  document.getElementById('welcome-card').style.display = 'block';
  if (!user.accessActive) {
    document.getElementById('expired-card').style.display = 'block';
    badge.className = 'badge red';
  }
  if (user.isAdmin) {
    document.getElementById('admin-link').style.display = '';
  }
  // Minha rotina: valores do aluno. Sem rotina salva, o formulário abre
  // logo abaixo da missão — a missão, as abas e a tabela aparecem na abertura
  // do mesmo jeito (nada fica escondido atrás do formulário).
  myRoutine = normalizeRoutine(user.routine);
  renderStepTimes(myRoutine.studyStartTime);
  if (user.accessActive) {
    showTabs();
    setTab('tabela');
    if (!myRoutine.hasRoutine) {
      routinePending = true;
      showRoutineForm(false);
    } else {
      renderRoutineCard();
    }
  } else {
    renderRoutineCard();
  }
  return user;
}

// Navegação de data — igual à tabela: HOJE (← Hoje →). O dia na tela pode
// ser outro dia (até 30 dias para cada lado); a missão, as etapas, os
// cronômetros e o registro são daquele dia. A sequência continua contando
// a partir do dia de hoje de verdade.
function addDaysStr(dateStr, n) {
  const [y, m, d] = dateStr.split('-').map(Number);
  const dt = new Date(y, m - 1, d);
  dt.setDate(dt.getDate() + n);
  return `${dt.getFullYear()}-${String(dt.getMonth() + 1).padStart(2, '0')}-${String(dt.getDate()).padStart(2, '0')}`;
}
function updateDayNav() {
  if (!realToday || !viewDate) return;
  document.getElementById('day-prev').disabled = viewDate <= addDaysStr(realToday, -30);
  document.getElementById('day-next').disabled = viewDate >= addDaysStr(realToday, 30);
  document.getElementById('day-today').disabled = viewDate === realToday;
  const title = document.getElementById('day-nav-title');
  if (viewDate === realToday) {
    title.textContent = 'Hoje';
  } else {
    const [y, m, d] = viewDate.split('-').map(Number);
    title.textContent = new Date(y, m - 1, d).toLocaleDateString('pt-BR', { weekday: 'short', day: 'numeric', month: 'short' });
  }
}
document.getElementById('day-prev').addEventListener('click', () => { if (viewDate) loadToday(addDaysStr(viewDate, -1)); });
document.getElementById('day-next').addEventListener('click', () => { if (viewDate) loadToday(addDaysStr(viewDate, 1)); });
document.getElementById('day-today').addEventListener('click', () => loadToday());

async function loadToday(dateStr) {
  const url = dateStr ? `/api/today?date=${encodeURIComponent(dateStr)}` : '/api/today';
  const res = await fetch(url);
  if (res.status === 403) {
    document.getElementById('expired-card').style.display = 'block';
    return;
  }
  if (!res.ok) { showError('Não foi possível carregar o direcionamento de hoje.'); return; }
  const data = await res.json();
  // Se o mini simulado estiver aberto, ele continua na tela; senão, mostra o app.
  const miniCard = document.getElementById('mini-card');
  if (!miniCard || miniCard.style.display === 'none') {
    document.getElementById('tracker').style.display = 'block';
  }
  if (!dateStr) realToday = data.date;
  if (!realToday) realToday = data.date;
  viewDate = data.date;
  todayStr = realToday; // a sequência conta a partir de hoje, não do dia navegado
  todayLog = data.log || null;
  updateDayNav();
  // Dia de descanso: vem do servidor (restDay); se ele ainda não mandar,
  // vale a rotina do aluno (hoje não está entre os dias de estudo).
  const restDay = typeof data.restDay === 'boolean'
    ? data.restDay
    : !myRoutine.studyDays.includes(data.weekday);
  if (data.isSaturday && !restDay) satSimulado.init(data.date);
  miniSimulado.init(data.date); // todo dia, abre só pelo menu ☰

  const [y, m, d] = data.date.split('-').map(Number);
  // Cabeçalho da missão — igual à tabela: o dia em letras grandes, a linha
  // com o horário da rotina + GMF + matérias do dia (ou o descanso, no dia
  // de descanso) e o chip da data.
  const weekdayName = DAY_FULL[data.weekday];
  document.getElementById('mission-weekday').textContent =
    weekdayName.charAt(0).toUpperCase() + weekdayName.slice(1);
  const start = myRoutine.studyStartTime;
  const subjectsLine = restDay
    ? (data.weekday === 0 ? 'Descanso com a família' : 'Dia de descanso')
    : data.direction.map((i) => i.subject).join(' + ') + (data.isSaturday ? ' + Revisão Geral' : '');
  document.getElementById('mission-line').textContent =
    `${fmtTimeShort(start)} às ${fmtTimeShort(addMinutes(start, 120))} · Guarda Municipal de Fortaleza · ${subjectsLine}`;
  document.getElementById('today-date').textContent =
    new Date(y, m - 1, d).toLocaleDateString('pt-BR', { weekday: 'short', day: 'numeric', month: 'short' });
  initSteps(data.date);
  initTimers(data.date);
  renderStepTimes(myRoutine.studyStartTime);

  // No sábado, a revisão de erros aparece em primeiro (logo após a
  // navegação de data); nos outros dias ela volta para o lugar dela,
  // antes do registro do dia.
  const reviewCard = document.getElementById('review-card');
  const trackerEl = document.getElementById('tracker');
  if (data.isSaturday) {
    trackerEl.insertBefore(reviewCard, document.getElementById('day-nav').nextSibling);
  } else {
    trackerEl.insertBefore(reviewCard, document.getElementById('log-card'));
  }

  const dir = document.getElementById('direction');
  const note = document.getElementById('sunday-note');
  if (restDay) {
    const nextDay = nextStudyDay(data.weekday);
    if (data.weekday === 0) {
      note.textContent = `Hoje é domingo — descanso com a família. Nos vemos ${DAY_FULL[nextDay]} às ${fmtTimeShort(myRoutine.studyStartTime)}.`;
    } else {
      note.textContent = `Hoje é dia de descanso — não é dia de estudo na sua rotina. Nos vemos ${DAY_FULL[nextDay]} às ${fmtTimeShort(myRoutine.studyStartTime)}.`;
    }
    note.style.display = 'block';
    dir.innerHTML = '';
    document.getElementById('saturday-note').style.display = 'none';
  } else {
    note.style.display = 'none';
    const apostilas = await loadApostilasIndex();
    dir.innerHTML = '<p class="direction-heading">1 · Estudar isto hoje — por onde começar</p>' + data.direction.map((item) => `
      <div class="topic">
        <div>
          <div class="direction-subject">${escapeHtml(item.subject)}</div>
          <div class="direction-topic">${escapeHtml(item.nextTopic || '—')}</div>
          <div class="direction-meta">Tópico ${item.index + 1} de ${item.total}</div>
          ${apostilas[item.subject + '|||' + (item.nextTopic || '')] ? `<div><a class="btn dark apostila-btn" href="/apostila.html?materia=${encodeURIComponent(item.subject)}&topico=${encodeURIComponent(item.nextTopic || '')}">Ler apostila</a></div>` : ''}
          ${item.links && item.links.length ? `<div class="direction-links">Estudar aqui: ${item.links.map((l) => `<a href="${escapeHtml(l.url)}" target="_blank" rel="noopener">${escapeHtml(l.label)}</a>`).join(' • ')}</div>` : ''}
        </div>
        <button class="btn dark" data-subject="${escapeHtml(item.subject)}">✓ Estudei este</button>
      </div>`).join('');
    if (data.isSaturday) document.getElementById('saturday-note').style.display = 'block';
  }
  document.getElementById('start-row').style.display = restDay ? 'none' : 'flex';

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
      loadToday(viewDate);
    });
  });

  if (data.log) {
    document.getElementById('topic').value = data.log.topic || '';
    document.getElementById('done').value = data.log.questionsDone;
    document.getElementById('correct').value = data.log.questionsCorrect;
    document.getElementById('errors-note').value = data.log.errorsNote || '';
    updateLive();
  } else {
    // Sem registro salvo no dia: tira os valores do preenchimento
    // automático anterior (evita mostrar números de outro dia) e repõe
    // os números de hoje, se já houver questões respondidas. O que o
    // aluno digitou à mão não é apagado.
    const prev = logAutofill || { topic: '', done: 0, correct: 0 };
    const topicEl = document.getElementById('topic');
    const doneEl = document.getElementById('done');
    const correctEl = document.getElementById('correct');
    if (topicEl.value.trim() === prev.topic) topicEl.value = '';
    if ((parseInt(doneEl.value, 10) || 0) === prev.done) doneEl.value = 0;
    if ((parseInt(correctEl.value, 10) || 0) === prev.correct) correctEl.value = 0;
    logAutofill = null;
    updateLive();
    autofillLogForm();
  }

  // Título do registro e botão de salvar acompanham o dia na tela: dia
  // futuro não pode ser registrado — volte para Hoje.
  const isFuture = !!(realToday && viewDate > realToday);
  document.getElementById('log-card-title').textContent = viewDate === realToday ? 'Registro de hoje' : 'Registro do dia';
  document.getElementById('log-future-note').style.display = isFuture ? 'block' : 'none';
  document.getElementById('log-save-btn').disabled = isFuture;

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
  // Meta da semana: vem do servidor (20 × dias de estudo); se ele ainda não
  // mandar, calcula da rotina do aluno.
  const goal = (w.goal && w.goal > 0) ? w.goal : 20 * myRoutine.studyDays.length;
  document.getElementById('week-goal').textContent = goal;
  document.getElementById('week-bar').style.width = `${Math.min(100, Math.round((w.done / goal) * 100))}%`;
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
  renderDesempenho(history);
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
  subjectsList = subjects.map((s) => s.subject);
  if (routineFormBuilt) buildRoutineInterests(subjectNamesForForm());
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
  // Se já estamos no horário de uma etapa, ela começa sozinha.
  if (autoStartTimers()) { saveTimers(); renderAllTimers(); }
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
    t.manual = true; // pausou à mão: não começa sozinho de novo
  } else {
    t.running = true;
    t.updatedAt = now;
  }
  saveTimers();
  renderTimer(step);
}

function resetTimer(step) {
  const t = timerState[step];
  if (!t) return;
  t.remaining = TIMER_MINUTES[step] * 60;
  t.running = false;
  t.updatedAt = Date.now();
  t.manual = true; // reiniciou à mão: não começa sozinho de novo
  saveTimers();
  renderTimer(step);
}

// Janelas das etapas em minutos desde a meia-noite, a partir do início
// da rotina do aluno (Teoria 40, pausa 10, Questões 40, Correção 30).
const STEP_WINDOW_OFFSETS = { teoria: [0, 40], questoes: [50, 90], correcao: [90, 120] };
function stepWindowMinutes(step) {
  const [h, m] = String(myRoutine.studyStartTime || DEFAULT_ROUTINE.studyStartTime).split(':').map(Number);
  const start = h * 60 + m;
  const [from, to] = STEP_WINDOW_OFFSETS[step];
  return { start: start + from, end: start + to };
}

// Início automático: se hoje é dia de estudo e estamos dentro do horário
// de uma etapa, o cronômetro dela começa sozinho, com o tempo que falta
// (ex.: abrir às 21h45 começa a Teoria com 25 min). Não dispara se o
// aluno já pausou ou reiniciou a etapa — o toque manual manda.
function autoStartTimers() {
  if (!timerDate || !realToday || timerDate !== realToday) return false;
  const [y, mo, d] = timerDate.split('-').map(Number);
  const weekday = new Date(y, mo - 1, d).getDay();
  const days = myRoutine.studyDays.length ? myRoutine.studyDays : DEFAULT_ROUTINE.studyDays;
  if (!days.includes(weekday)) return false;
  const now = new Date();
  const nowMin = now.getHours() * 60 + now.getMinutes() + now.getSeconds() / 60;
  let started = false;
  for (const step of Object.keys(TIMER_MINUTES)) {
    const t = timerState[step];
    if (!t || t.running || t.manual || t.remaining <= 0) continue;
    // Só começa sozinho uma etapa "nova" (nunca iniciada hoje).
    if (t.remaining !== TIMER_MINUTES[step] * 60) continue;
    const w = stepWindowMinutes(step);
    if (nowMin >= w.start && nowMin < w.end) {
      t.remaining = Math.max(1, Math.round((w.end - nowMin) * 60));
      t.running = true;
      t.updatedAt = Date.now();
      started = true;
    }
  }
  return started;
}

setInterval(() => {
  if (!timerDate) return;
  const now = Date.now();
  let changed = autoStartTimers();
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
document.querySelectorAll('.timer-reset').forEach((btn) => {
  btn.addEventListener('click', () => resetTimer(btn.closest('.timer').dataset.timer));
});

document.getElementById('start-mission').addEventListener('click', () => {
  const t = timerState.teoria;
  if (t && t.remaining > 0 && !t.running) toggleTimer('teoria');
  document.getElementById('steps-card').scrollIntoView({ behavior: 'smooth' });
});

// ---------------------------------------------------------------------------
// Simulados — o de sábado (só no sábado) e o mini (todo dia, no menu ☰).
// Mesmo motor: sorteia questões do banco, uma por vez, com o cronômetro
// correndo; ao terminar, salva no registro do dia como simulado.
// Estado salvo por data no celular (chave rf-simulado-<data> / rf-mini-<data>),
// mesmo padrão dos cronômetros das etapas.
// ---------------------------------------------------------------------------
function createSimulado(cfg) {
  const api = { date: null, state: null };
  const id = (name) => document.getElementById(`${cfg.prefix}-${name}`);

  function key(dateStr) { return `${cfg.storagePrefix}-${dateStr}`; }
  function save() {
    try { localStorage.setItem(key(api.date), JSON.stringify(api.state)); } catch (e) { /* sem armazenamento */ }
  }
  function totalSeconds() {
    return api.state.questions * api.state.minutesPer * 60;
  }
  function roundActive() {
    return !!(api.state && api.state.round && !api.state.round.finished);
  }
  function resetTimer() {
    const now = Date.now();
    api.state.remaining = totalSeconds();
    api.state.running = false;
    api.state.updatedAt = now;
    save();
    render();
  }

  async function startRound(n) {
    if (roundActive()) return;
    const prev = api.state.round;
    if (prev && prev.finished && !prev.saved && prev.answered > 0) {
      const ok = confirm(`Você ainda não salvou o ${cfg.shortName} anterior. Começar um novo sem salvar?`);
      if (!ok) return;
    }
    hideMessages();
    const res = await fetch(`/api/questions?limit=${n}`);
    const data = await res.json().catch(() => ({}));
    if (!res.ok || !Array.isArray(data.questions) || data.questions.length === 0) {
      showError('Não foi possível sortear as questões. Tente de novo.');
      return;
    }
    api.state.questions = data.questions.length;
    api.state.round = {
      items: data.questions,
      index: 0,
      correct: 0,
      answered: 0,
      finished: false,
      saved: false,
      current: { answered: false, chosen: null, correctAnswer: null, explanation: '', correct: false, feedbackHtml: '' },
    };
    const now = Date.now();
    api.state.remaining = totalSeconds();
    api.state.running = true;
    api.state.updatedAt = now;
    save();
    render();
  }

  function render() {
    const card = id('card');
    if (!card || !api.state) return;
    const active = roundActive();
    card.querySelectorAll(`#${cfg.prefix}-qty-row [data-qty]`).forEach((btn) => {
      btn.classList.toggle('qty-selected', Number(btn.dataset.qty) === api.state.questions);
      btn.disabled = active;
    });
    const minInput = id('min');
    minInput.value = api.state.minutesPer;
    minInput.disabled = active;
    id('total').textContent = `${api.state.questions * api.state.minutesPer} min`;
    id('display').textContent = fmtClock(api.state.remaining);
    const toggle = id('toggle');
    toggle.textContent = api.state.running ? 'Pausar' : 'Iniciar';
    toggle.disabled = !active;
    id('timer').classList.toggle('done', api.state.remaining === 0);
    // Aviso: salvar o simulado substitui um registro de estudo do dia.
    id('warn').style.display =
      (todayLog && todayLog.kind !== 'simulado') ? 'block' : 'none';
    renderRound();
  }

  function renderRound() {
    const round = api.state.round;
    const roundEl = id('round');
    const resultEl = id('result');
    if (!round) { roundEl.style.display = 'none'; resultEl.style.display = 'none'; return; }
    if (!round.current) round.current = { answered: false, chosen: null, correctAnswer: null, explanation: '', correct: false, feedbackHtml: '' };
    if (round.finished) {
      roundEl.style.display = 'none';
      resultEl.style.display = 'block';
      id('result-text').textContent =
        round.answered === 0
          ? `${cfg.doneLabel} encerrado sem respostas.`
          : `${cfg.doneLabel} Você acertou ${round.correct} de ${round.answered}.`;
      id('save').style.display = round.saved ? 'none' : 'inline-block';
      return;
    }
    resultEl.style.display = 'none';
    roundEl.style.display = 'block';
    const q = round.items[round.index];
    const total = round.items.length;
    id('progress').textContent = `Questão ${round.index + 1} de ${total}`;
    id('score').textContent = `${round.correct} ${round.correct === 1 ? 'certa' : 'certas'}`;
    id('statement').textContent = q.statement;
    const letters = qLetters(q.options.length);
    const optionsEl = id('options');
    optionsEl.innerHTML = q.options.map((opt, i) => `
      <button type="button" class="q-option" data-answer="${i}" ${round.current.answered ? 'disabled' : ''}>
        <span class="q-letter">${letters[i]})</span>${escapeHtml(opt)}
      </button>`).join('');
    optionsEl.querySelectorAll('.q-option').forEach((btn) => {
      btn.addEventListener('click', () => answer(Number(btn.dataset.answer)));
    });
    const feedback = id('feedback');
    const nextBtn = id('next');
    if (round.current.answered) {
      // Mostra de novo o gabarito da questão atual (ao recarregar a página).
      optionsEl.querySelectorAll('.q-option').forEach((btn) => {
        const idx = Number(btn.dataset.answer);
        if (idx === round.current.correctAnswer) btn.classList.add('correct');
        if (idx === round.current.chosen && !round.current.correct) btn.classList.add('wrong');
      });
      feedback.style.display = 'block';
      feedback.className = 'q-feedback ' + (round.current.correct ? 'ok' : 'bad');
      feedback.innerHTML = round.current.feedbackHtml;
      nextBtn.style.display = 'inline-block';
      nextBtn.textContent = round.index + 1 >= total ? 'Ver resultado' : 'Próxima';
    } else {
      feedback.style.display = 'none';
      nextBtn.style.display = 'none';
    }
  }

  async function answer(answerIdx) {
    const round = api.state.round;
    if (!round || round.finished || round.current.answered) return;
    const q = round.items[round.index];
    id('options').querySelectorAll('.q-option').forEach((btn) => { btn.disabled = true; });
    const res = await fetch(`/api/questions/${encodeURIComponent(q.id)}/answer`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ answer: answerIdx }),
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) { showError(data.error || 'Não foi possível registrar a resposta.'); render(); return; }
    round.answered++;
    round.current = {
      answered: true,
      chosen: answerIdx,
      correctAnswer: data.correctAnswer,
      explanation: data.explanation || '',
      correct: data.correct,
      feedbackHtml: data.correct
        ? `<strong>✓ Você acertou!</strong>${data.explanation ? `<br>${escapeHtml(data.explanation)}` : ''}`
        : `<strong>✗ Errou — a certa é a ${qLetters(q.options.length)[data.correctAnswer]}.</strong> Ela foi para o seu caderno de erros, para revisar no sábado.${data.explanation ? `<br>${escapeHtml(data.explanation)}` : ''}`,
    };
    if (data.correct) round.correct++;
    else loadErrors(); // atualiza o caderno de erros com o item novo
    save();
    render();
  }

  function next() {
    const round = api.state.round;
    if (!round || round.finished) return;
    if (round.index + 1 >= round.items.length) { finish(true); return; }
    round.index++;
    round.current = { answered: false, chosen: null, correctAnswer: null, explanation: '', correct: false, feedbackHtml: '' };
    save();
    render();
  }

  function finish(autoSave) {
    const round = api.state.round;
    if (!round || round.finished) return;
    round.finished = true;
    api.state.running = false;
    save();
    render();
    if (autoSave) saveLog();
  }

  function toggleTimer() {
    if (!api.state || !roundActive()) return;
    const now = Date.now();
    if (api.state.running) {
      api.state.remaining = Math.max(0, api.state.remaining - Math.floor((now - api.state.updatedAt) / 1000));
      api.state.running = false;
      api.state.updatedAt = now;
    } else {
      api.state.running = true;
      api.state.updatedAt = now;
    }
    save();
    render();
  }

  function tick() {
    if (!api.date || !api.state || !api.state.running) return;
    const now = Date.now();
    api.state.remaining = Math.max(0, api.state.remaining - Math.floor((now - api.state.updatedAt) / 1000));
    api.state.updatedAt = now;
    if (api.state.remaining === 0) {
      api.state.running = false;
      save();
      render();
      if (roundActive()) finish(true); // tempo acabou: encerra e salva
      return;
    }
    save();
    render();
  }

  function init(dateStr) {
    const card = id('card');
    if (!card) return;
    if (cfg.autoShow) card.style.display = 'block';
    api.date = dateStr;
    try { api.state = JSON.parse(localStorage.getItem(key(dateStr)) || 'null'); } catch (e) { api.state = null; }
    const now = Date.now();
    if (!api.state || typeof api.state.remaining !== 'number') {
      api.state = { ...cfg.defaults, remaining: cfg.defaults.questions * cfg.defaults.minutesPer * 60, running: false, updatedAt: now, round: null };
    }
    if (!api.state.round) api.state.round = null;
    if (api.state.running) {
      api.state.remaining = Math.max(0, api.state.remaining - Math.floor((now - api.state.updatedAt) / 1000));
      api.state.updatedAt = now;
      if (api.state.remaining === 0) {
        api.state.running = false;
        // O tempo acabou com a página fechada: encerra sem salvar sozinho;
        // o aluno salva tocando em "Salvar" no resultado.
        if (roundActive()) finish(false);
      }
    }
    save();
    render();
    bindOnce();
  }

  function bindOnce() {
    const card = id('card');
    if (card.dataset.bound) return;
    card.dataset.bound = '1';
    card.querySelectorAll(`#${cfg.prefix}-qty-row [data-qty]`).forEach((btn) => {
      btn.addEventListener('click', () => startRound(Number(btn.dataset.qty)));
    });
    id('min').addEventListener('change', (e) => {
      const v = Math.max(1, Math.min(10, parseInt(e.target.value, 10) || 3));
      api.state.minutesPer = v;
      if (!roundActive()) resetTimer();
    });
    id('toggle').addEventListener('click', toggleTimer);
    id('next').addEventListener('click', next);
    id('finish').addEventListener('click', () => finish(true));
    id('save').addEventListener('click', saveLog);
  }

  async function saveLog() {
    const round = api.state.round;
    if (!round || !round.finished || round.saved) return;
    const done = round.answered;
    const correct = round.correct;
    if (done === 0) {
      round.saved = true;
      save();
      render();
      showSuccess(`${cfg.logTopic} encerrado sem respostas — nada para salvar.`);
      return;
    }
    // Um registro por dia: se já existe um registro de estudo nesse dia,
    // avisar e pedir confirmação antes de substituir.
    if (todayLog && todayLog.kind !== 'simulado') {
      const dayWord = viewDate === realToday ? 'hoje' : 'nesse dia';
      const ok = confirm(`Já existe um registro de estudo ${dayWord} (${todayLog.topic || 'sem tópico'}). Salvar o ${cfg.shortName} vai substituir o registro do dia. Continuar?`);
      if (!ok) return;
    }
    hideMessages();
    const res = await fetch('/api/log', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        date: viewDate,
        topic: cfg.logTopic,
        questionsDone: done,
        questionsCorrect: correct,
        errorsNote: '',
        kind: 'simulado',
      }),
    });
    const data = await res.json();
    if (!res.ok) { showError(data.error || 'Não foi possível salvar.'); return; }
    round.saved = true;
    todayLog = { ...todayLog, kind: 'simulado', topic: cfg.logTopic };
    save();
    render();
    showSuccess(`${cfg.logTopic} salvo! ${done} feitas, ${correct} certas (${data.pct}%).`);
    loadToday(viewDate);
    loadHistory();
    loadErrors();
  }

  // O mini simulado abre só pelo item do menu ☰ — não fica no corpo do app.
  function open() {
    const tracker = document.getElementById('tracker');
    const card = id('card');
    if (tracker) tracker.style.display = 'none';
    if (card) card.style.display = 'block';
    render();
    window.scrollTo({ top: 0, behavior: 'smooth' });
  }
  function close() {
    const tracker = document.getElementById('tracker');
    const card = id('card');
    if (card) card.style.display = 'none';
    if (tracker) tracker.style.display = 'block';
    window.scrollTo({ top: 0, behavior: 'smooth' });
  }

  return { init, tick, open, close };
}

const satSimulado = createSimulado({
  prefix: 'simulado',
  storagePrefix: 'rf-simulado',
  defaults: { questions: 20, minutesPer: 3 },
  logTopic: 'Simulado de sábado',
  doneLabel: 'Simulado pronto!',
  shortName: 'simulado',
  autoShow: true,
});
const miniSimulado = createSimulado({
  prefix: 'mini',
  storagePrefix: 'rf-mini',
  defaults: { questions: 30, minutesPer: 3 },
  logTopic: 'Mini simulado',
  doneLabel: 'Mini simulado pronto!',
  shortName: 'mini simulado',
  autoShow: false,
});

setInterval(() => { satSimulado.tick(); miniSimulado.tick(); }, 1000);

// Mini simulado — abre pelo item do menu ☰ e volta pelo botão da seção.
window.addEventListener('menu:action', (e) => {
  if (e.detail === 'mini-simulado') miniSimulado.open();
});
document.getElementById('mini-back').addEventListener('click', () => miniSimulado.close());

// Desempenho — resumo, acerto por matéria e evolução por semana.
// Usa só dados que já existem: registros diários (histórico), tentativas
// da aba Questões e caderno de erros. Sem termos técnicos.
let qStats = null;

function parseYMD(s) {
  const [y, m, d] = s.split('-').map(Number);
  return new Date(y, m - 1, d);
}
function fmtYMD(d) {
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}

function computeStreak(dates, studyDays) {
  const set = new Set(dates);
  const days = Array.isArray(studyDays) && studyDays.length ? studyDays : [1, 2, 3, 4, 5, 6];
  if (!todayStr) return 0;
  const cursor = parseYMD(todayStr);
  // Se hoje é dia de estudo e ainda não tem registro, a sequência conta até ontem.
  // Se hoje é dia de descanso, a sequência conta até o último dia de estudo.
  if (days.includes(cursor.getDay()) && !set.has(todayStr)) cursor.setDate(cursor.getDate() - 1);
  let streak = 0;
  for (let i = 0; i < 400; i++) {
    if (!days.includes(cursor.getDay())) { cursor.setDate(cursor.getDate() - 1); continue; } // dia sem estudo não quebra
    if (set.has(fmtYMD(cursor))) { streak++; cursor.setDate(cursor.getDate() - 1); }
    else break;
  }
  return streak;
}

function renderDesempenho(history) {
  // O Desempenho mora na página própria /desempenho.html (menu ☰) — se esta
  // página não tem a seção, não há nada para desenhar aqui.
  if (!document.getElementById('perf-total')) return;
  // Sequência (selo) — só os dias de estudo da rotina contam; os outros não quebram.
  const dates = history.map((h) => h.date);
  const streak = computeStreak(dates, myRoutine.studyDays);
  document.getElementById('streak-badge').textContent = streak === 1 ? '1 dia seguido' : `${streak} dias seguidos`;
  const defaultDays = myRoutine.studyDays.join() === '1,2,3,4,5,6';
  document.getElementById('streak-note').textContent = streak > 0
    ? (defaultDays ? 'Sem falhar de segunda a sábado.' : 'Sem falhar nos seus dias de estudo.')
    : 'Registre hoje para começar a sequência.';

  // (a) Resumo: total de questões + % de acertos.
  const logDone = history.reduce((s, h) => s + (Number(h.done) || 0), 0);
  const logCorrect = history.reduce((s, h) => s + (Number(h.correct) || 0), 0);
  const tabAnswered = qStats ? qStats.answered : 0;
  const tabCorrect = qStats ? qStats.correct : 0;
  const total = logDone + tabAnswered;
  const totalCorrect = logCorrect + tabCorrect;
  const totalEl = document.getElementById('perf-total');
  const totalSub = document.getElementById('perf-total-sub');
  const pctEl = document.getElementById('perf-pct');
  const pctSub = document.getElementById('perf-pct-sub');
  if (total === 0) {
    totalEl.textContent = '0';
    totalSub.textContent = 'Responda questões para ver seu desempenho.';
    pctEl.textContent = '—';
    pctSub.textContent = '';
  } else {
    totalEl.textContent = String(total);
    totalSub.textContent = `${logDone} no registro do dia • ${tabAnswered} na aba Questões`;
    pctEl.textContent = `${Math.round((totalCorrect / total) * 100)}%`;
    pctSub.textContent = `${totalCorrect} certas de ${total}`;
  }

  // (b) Acerto por matéria (aba Questões) — uma barra por matéria.
  const subjectsBox = document.getElementById('perf-subjects');
  if (!qStats) {
    subjectsBox.innerHTML = '<p class="muted">Carregando…</p>';
  } else {
    const bySubject = new Map((qStats.bySubject || []).map((s) => [s.subject, s]));
    const subjects = (qMeta.length > 0 ? qMeta.map((m) => m.subject) : [...bySubject.keys()]);
    subjectsBox.innerHTML = subjects.map((subject) => {
      const s = bySubject.get(subject);
      const pct = s && s.answered > 0 ? s.pct : 0;
      const info = s && s.answered > 0
        ? `${pct}% · ${s.answered} ${s.answered === 1 ? 'questão' : 'questões'}`
        : 'ainda sem questões';
      return `<div class="perf-row">
        <span class="perf-subject">${escapeHtml(subject)}</span>
        <span class="perf-track"><span class="perf-fill" style="width:${pct}%"></span></span>
        <span class="perf-pct">${info}</span>
      </div>`;
    }).join('');
  }

  // (c) Evolução por semana — linha de questões por semana, com % de acertos.
  renderPerfWeekly(history);
}

function mondayOf(dateStr) {
  const d = parseYMD(dateStr);
  const dow = d.getDay(); // 0 = domingo
  const diff = dow === 0 ? -6 : 1 - dow; // segunda da semana
  d.setDate(d.getDate() + diff);
  return fmtYMD(d);
}

function renderPerfWeekly(history) {
  const box = document.getElementById('perf-weekly');
  const weeksMap = new Map();
  history.forEach((h) => {
    const key = mondayOf(h.date);
    const cur = weeksMap.get(key) || { done: 0, correct: 0 };
    cur.done += Number(h.done) || 0;
    cur.correct += Number(h.correct) || 0;
    weeksMap.set(key, cur);
  });
  const weeks = [...weeksMap.entries()]
    .sort((a, b) => a[0].localeCompare(b[0]))
    .slice(-8)
    .map(([monday, v]) => ({
      label: `${monday.slice(8, 10)}/${monday.slice(5, 7)}`,
      done: v.done,
      pct: v.done > 0 ? Math.round((v.correct / v.done) * 100) : null,
    }));
  if (weeks.length === 0) {
    box.innerHTML = '<p class="muted">Sem registros ainda — registre o estudo de hoje para começar.</p>';
    return;
  }
  const W = 560, H = 190, PAD_L = 8, PAD_R = 8, BASE = 150, TOP = 24;
  const maxQ = Math.max(1, ...weeks.map((w) => w.done));
  const xs = weeks.map((_, i) => (weeks.length === 1 ? W / 2 : PAD_L + (i * (W - PAD_L - PAD_R)) / (weeks.length - 1)));
  const ys = weeks.map((w) => BASE - (w.done / maxQ) * (BASE - TOP));
  const points = xs.map((x, i) => `${x.toFixed(1)},${ys[i].toFixed(1)}`).join(' ');
  box.innerHTML = `<svg class="perf-chart" viewBox="0 0 ${W} ${H}" role="img" aria-label="Evolução de questões por semana">
    <line x1="${PAD_L}" y1="${BASE}" x2="${W - PAD_R}" y2="${BASE}" stroke="var(--border)" stroke-width="1" />
    <polyline points="${points}" fill="none" stroke="var(--navy)" stroke-width="3" stroke-linejoin="round" stroke-linecap="round" />
    ${xs.map((x, i) => `
      <circle cx="${x.toFixed(1)}" cy="${ys[i].toFixed(1)}" r="5" fill="var(--accent)" stroke="var(--navy)" stroke-width="2" />
      <text x="${x.toFixed(1)}" y="${(ys[i] - 12).toFixed(1)}" text-anchor="middle" font-size="13" font-weight="700" fill="var(--text)">${weeks[i].done}</text>
      <text x="${x.toFixed(1)}" y="${BASE + 18}" text-anchor="middle" font-size="11" fill="var(--muted)">${weeks[i].label}</text>
      <text x="${x.toFixed(1)}" y="${BASE + 34}" text-anchor="middle" font-size="11" fill="var(--muted)">${weeks[i].pct === null ? '—' : weeks[i].pct + '% de acerto'}</text>`).join('')}
  </svg>`;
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
      date: viewDate,
      topic: document.getElementById('topic').value.trim(),
      questionsDone: document.getElementById('done').value,
      questionsCorrect: document.getElementById('correct').value,
      errorsNote: document.getElementById('errors-note').value.trim(),
    }),
  });
  const data = await res.json();
  if (!res.ok) { showError(data.error || 'Não foi possível salvar o registro.'); return; }
  showSuccess(`Registro salvo! Erros: ${data.errors} • Acerto: ${data.pct}%.`);
  loadToday(viewDate);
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
  renderDesempenho(lastHistory); // lista de matérias completa nas barras
}

async function loadQuestionStats() {
  const box = document.getElementById('questions-stats');
  const res = await fetch('/api/questions/stats');
  if (!res.ok) { box.textContent = ''; return; }
  const s = await res.json();
  qStats = s;
  box.textContent = s.answered === 0
    ? 'Você ainda não respondeu nenhuma questão. Bora começar?'
    : `Você já respondeu ${s.answered} ${s.answered === 1 ? 'questão' : 'questões'} • ${s.pct}% de acerto.`;
  renderDesempenho(lastHistory);
  autofillLogForm();
}

// Registro de hoje — preenchimento automático com o que o aluno já fez
// hoje na aba Questões (igual ao anel de Desempenho, que calcula
// sozinho). Só preenche quando ainda não há registro salvo no dia e
// quando o dia na tela é hoje. O aluno pode corrigir tudo antes de
// salvar. Um campo só é sobrescrito se ainda está vazio/zero ou se
// ainda tem o valor do último preenchimento automático — o que o aluno
// digitou à mão nunca é apagado.
let logAutofill = null; // { topic, done, correct } do último preenchimento
function autofillLogForm() {
  if (!qStats || !qStats.today || !qStats.today.answered) return;
  if (!viewDate || !realToday || viewDate !== realToday) return;
  if (todayLog) return; // já tem registro salvo: mostra o salvo, não mexe
  const t = qStats.today;
  const topicEl = document.getElementById('topic');
  const doneEl = document.getElementById('done');
  const correctEl = document.getElementById('correct');
  const next = {
    topic: (t.topics || []).join(', '),
    done: t.answered,
    correct: t.correct,
  };
  const prev = logAutofill || { topic: '', done: 0, correct: 0 };
  if (topicEl.value.trim() === '' || topicEl.value.trim() === prev.topic) topicEl.value = next.topic;
  if ((parseInt(doneEl.value, 10) || 0) === 0 || (parseInt(doneEl.value, 10) || 0) === prev.done) doneEl.value = next.done;
  if ((parseInt(correctEl.value, 10) || 0) === 0 || (parseInt(correctEl.value, 10) || 0) === prev.correct) correctEl.value = next.correct;
  logAutofill = next;
  updateLive();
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
  setTab('tabela'); // o caderno de erros fica na aba Tabela
  document.getElementById('review-card').scrollIntoView({ behavior: 'smooth' });
});

// Questão do dia — card logo abaixo da Missão de hoje. Uma questão por
// dia, a mesma para todos os alunos; responde no próprio card, com o
// mesmo feedback da aba Questões. Depois de responder, o card mostra o
// estado respondido e só libera de novo no dia seguinte.
let dailyQuestion = null;

function renderDailyQuestion(result) {
  const q = dailyQuestion;
  const letters = qLetters(q.options.length);
  const body = document.getElementById('daily-question-body');
  body.innerHTML = `
    <p style="margin:12px 0 0;"><span class="badge gold">${escapeHtml(q.subject)}</span> <span class="muted">${escapeHtml(q.topic)}</span></p>
    <p class="q-statement">${escapeHtml(q.statement)}</p>
    ${q.options.map((opt, i) => `
      <button type="button" class="q-option" data-answer="${i}" ${result ? 'disabled' : ''}>
        <span class="q-letter">${letters[i]})</span>${escapeHtml(opt)}
      </button>`).join('')}`;

  const feedback = document.getElementById('daily-question-feedback');
  if (!result) {
    feedback.style.display = 'none';
    body.querySelectorAll('.q-option').forEach((btn) => {
      btn.addEventListener('click', () => answerDailyQuestion(Number(btn.dataset.answer)));
    });
    return;
  }

  body.querySelectorAll('.q-option').forEach((btn) => {
    const idx = Number(btn.dataset.answer);
    if (idx === result.correctAnswer) btn.classList.add('correct');
    if (idx === result.chosen && !result.correct) btn.classList.add('wrong');
  });
  feedback.style.display = 'block';
  if (result.correct) {
    feedback.className = 'q-feedback ok';
    feedback.innerHTML = `<strong>✓ Você acertou!</strong> Amanhã tem uma questão nova.${result.explanation ? `<br>${escapeHtml(result.explanation)}` : ''}`;
  } else {
    feedback.className = 'q-feedback bad';
    feedback.innerHTML = `<strong>✗ Errou — a certa é a ${letters[result.correctAnswer]}.</strong> Ela foi para o seu caderno de erros, para revisar no sábado. Amanhã tem uma questão nova.${result.explanation ? `<br>${escapeHtml(result.explanation)}` : ''}`;
  }
}

async function loadDailyQuestion() {
  const card = document.getElementById('daily-question-card');
  const res = await fetch('/api/questao-do-dia');
  if (!res.ok) { card.style.display = 'none'; return; }
  const data = await res.json();
  dailyQuestion = data.question;
  card.style.display = '';
  renderDailyQuestion(data.answered ? data.result : null);
}

async function answerDailyQuestion(answerIdx) {
  const body = document.getElementById('daily-question-body');
  body.querySelectorAll('.q-option').forEach((btn) => { btn.disabled = true; });
  const res = await fetch('/api/questao-do-dia/responder', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ option: answerIdx }),
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    // Já respondeu hoje (ex.: em outro aparelho): mostra o estado salvo.
    if (data.alreadyAnswered && data.result) { renderDailyQuestion(data.result); return; }
    showError(data.error || 'Não foi possível registrar a resposta.');
    loadDailyQuestion();
    return;
  }
  renderDailyQuestion(data);
  if (!data.correct) loadErrors(); // atualiza o caderno de erros com o item novo
  loadQuestionStats(); // meta da semana / registro do dia acompanham
}

// Reta final — card abaixo da Questão do dia, SÓ quando a data da prova
// estiver definida (edital saiu). Sem data, nenhum card novo na frente:
// a abertura aprovada fica intacta e a reta final espera no menu ☰.
async function loadRetaFinal() {
  const card = document.getElementById('reta-final-card');
  let res;
  try {
    res = await fetch('/api/reta-final');
  } catch (e) {
    card.style.display = 'none';
    return;
  }
  if (!res.ok) { card.style.display = 'none'; return; }
  const data = await res.json();
  if (data.standby || !data.examDate) { card.style.display = 'none'; return; }
  const daysEl = document.getElementById('reta-card-days');
  if (data.daysLeft > 1) daysEl.textContent = `Faltam ${data.daysLeft} dias pra prova`;
  else if (data.daysLeft === 1) daysEl.textContent = 'Falta 1 dia pra prova';
  else if (data.daysLeft === 0) daysEl.textContent = 'É hoje. Boa prova!';
  else daysEl.textContent = 'Prova encerrada';
  document.getElementById('reta-card-phase').textContent = data.phase ? data.phase.title : '';
  card.style.display = '';
  const go = () => { window.location.href = '/reta-final.html'; };
  card.addEventListener('click', go);
  card.addEventListener('keydown', (e) => {
    if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); go(); }
  });
}

(async () => {
  const user = await loadMe();
  if (!user) return;
  if (user.accessActive) {
    await loadToday();
    await loadDailyQuestion();
    await loadRetaFinal();
    await loadHistory();
    await loadErrors();
    await loadSubjects();
    await loadQuestionsMeta();
    await loadQuestionStats();
    // A abertura é igual à tabela: saudação, abas, navegação HOJE e missão
    // aparecem sempre — o formulário da rotina fica logo abaixo da missão
    // e nunca esconde a tabela.
  }
})();
