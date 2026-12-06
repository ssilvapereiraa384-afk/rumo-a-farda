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

  const [y, m, d] = data.date.split('-').map(Number);
  const dateStr = new Date(y, m - 1, d).toLocaleDateString('pt-BR', { weekday: 'long', day: '2-digit', month: '2-digit' });
  document.getElementById('today-date').textContent = `— ${dateStr}`;
  initSteps(data.date);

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
        </div>
        <button class="btn dark" data-subject="${escapeHtml(item.subject)}">✓ Estudei este</button>
      </div>`).join('');
    if (data.isSaturday) document.getElementById('saturday-note').style.display = 'block';
  }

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
          <td>${escapeHtml(h.topic || '—')}</td>
          <td>${h.done}</td><td>${h.correct}</td><td>${h.errors}</td><td>${h.done > 0 ? h.pct + '%' : '—'}</td>
        </tr>`;
      }).join('')}</tbody></table>`;
  }

  // Revisar no sábado — os erros anotados nesta semana (segunda a sábado).
  const review = document.getElementById('saturday-review');
  const weekNotes = history.filter(
    (h) => (!weekStart || h.date >= weekStart) && (!weekEnd || h.date <= weekEnd) && (h.errorsNote || '').trim()
  );
  if (weekNotes.length === 0) {
    review.innerHTML = '<p class="muted">Nenhum erro anotado nesta semana. Sábado é só revisão leve.</p>';
  } else {
    review.innerHTML = `<ul class="review-list">${weekNotes.map((h) => {
      const [y, m, d] = h.date.split('-').map(Number);
      return `<li><strong>${new Date(y, m - 1, d).toLocaleDateString('pt-BR')} — ${escapeHtml(h.topic || 'Registro do dia')}:</strong> ${escapeHtml(h.errorsNote)}</li>`;
    }).join('')}</ul>`;
  }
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
    box.addEventListener('change', () => {
      saved[box.dataset.step] = box.checked;
      try { localStorage.setItem(key, JSON.stringify(saved)); } catch (e) { /* sem armazenamento */ }
    });
  });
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
});

(async () => {
  const user = await loadMe();
  if (!user) return;
  if (user.accessActive) {
    await loadToday();
    await loadHistory();
    await loadSubjects();
  }
})();
