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

document.getElementById('logout-link').addEventListener('click', async (e) => {
  e.preventDefault();
  await fetch('/api/auth/logout', { method: 'POST' });
  location.href = '/';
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

  const dir = document.getElementById('direction');
  if (data.isSunday) {
    document.getElementById('sunday-note').style.display = 'block';
    dir.innerHTML = '';
  } else {
    dir.innerHTML = data.direction.map((item) => `
      <div class="topic">
        <div>
          <div class="t">${escapeHtml(item.subject)}: ${escapeHtml(item.nextTopic || '—')}</div>
          <div class="s">Tópico ${item.index + 1} de ${item.total}</div>
        </div>
        <button class="btn small" data-subject="${escapeHtml(item.subject)}">✓ Estudei este</button>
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
    return;
  }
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
  }
})();
