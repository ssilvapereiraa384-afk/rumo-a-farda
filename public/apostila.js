'use strict';
/* Apostilas — teoria dentro da plataforma, sem sair do app.
   Lê /data/apostilas.json (chave "Matéria|||Tópico").
   Com ?materia=...&topico=... mostra a apostila daquele tópico;
   sem parâmetros, lista todas as apostilas por matéria. */
(function () {
  const content = document.getElementById('ap-content');
  const empty = document.getElementById('ap-empty');
  const title = document.getElementById('ap-title');
  const sub = document.getElementById('ap-sub');

  function esc(s) {
    return String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  }

  const params = new URLSearchParams(window.location.search);
  const materia = params.get('materia') || '';
  const topico = params.get('topico') || '';

  fetch('/data/apostilas.json')
    .then((r) => { if (!r.ok) throw new Error('HTTP ' + r.status); return r.json(); })
    .then((data) => {
      if (materia && topico) return renderOne(data, materia, topico);
      renderList(data);
    })
    .catch(() => {
      content.innerHTML = '<p class="muted">Não foi possível carregar as apostilas agora. Tente de novo mais tarde.</p>';
    });

  function renderOne(data, subject, topic) {
    const key = subject + '|||' + topic;
    const ap = data[key];
    if (!ap) {
      title.textContent = topic;
      sub.textContent = subject;
      content.innerHTML = '<p class="muted">Essa apostila ainda não está pronta. Enquanto isso, use os links de estudo da Missão de hoje na sua tabela — eles abrem o material da teoria.</p>';
      return;
    }
    title.textContent = ap.title || topic;
    sub.innerHTML = '';
    let html = '<span class="ap-subject">' + esc(ap.subject || subject) + '</span>';
    if (ap.intro) html += '<p class="ap-intro">' + esc(ap.intro) + '</p>';
    (ap.sections || []).forEach((s) => {
      html += '<section class="ap-section"><h2>' + esc(s.h) + '</h2>';
      (s.p || []).forEach((p) => { html += '<p>' + esc(p) + '</p>'; });
      html += '</section>';
    });
    if (ap.tip) {
      html += '<div class="ap-tip"><h3>Dica de prova</h3><p>' + esc(ap.tip) + '</p></div>';
    }
    if (ap.example) {
      const ex = ap.example;
      html += '<div class="ap-example"><h3>Exemplo</h3>';
      if (ex.text) html += '<p class="ap-ex-text">' + esc(ex.text) + '</p>';
      html += '<p><strong>' + esc(ex.q) + '</strong></p>';
      (ex.options || []).forEach((opt, i) => {
        html += '<button type="button" class="ap-ex-opt" data-i="' + i + '">' + esc(opt) + '</button>';
      });
      html += '<p class="ap-ex-why" id="ap-ex-why"><strong>Resposta:</strong> ' + esc(ex.why || '') + '</p></div>';
      content.innerHTML = html;
      const opts = content.querySelectorAll('.ap-ex-opt');
      const why = document.getElementById('ap-ex-why');
      opts.forEach((btn) => {
        btn.addEventListener('click', () => {
          opts.forEach((b) => { b.disabled = true; });
          const correct = Number(ex.answer || 0);
          opts[correct].classList.add('correct');
          if (Number(btn.dataset.i) !== correct) btn.classList.add('wrong');
          why.classList.add('show');
        });
      });
      return;
    }
    content.innerHTML = html;
  }

  function renderList(data) {
    const keys = Object.keys(data);
    title.textContent = 'Apostilas';
    sub.textContent = keys.length + ' apostilas — a teoria de cada tópico, direto na plataforma.';
    // Ordem das matérias igual à da plataforma (não alfabética).
    const SUBJECT_ORDER = ['Português', 'Atualidades', 'Constitucional', 'Direitos Humanos', 'Raciocínio Lógico', 'Informática', 'Administrativo', 'Penal', 'Processo Penal', 'Legislação Específica', 'Conhecimentos sobre Fortaleza'];
    const bySubject = {};
    const order = [];
    keys.forEach((k) => {
      const ap = data[k];
      const s = ap.subject || k.split('|||')[0];
      if (!bySubject[s]) { bySubject[s] = []; order.push(s); }
      bySubject[s].push(ap);
    });
    order.sort((a, b) => {
      const ia = SUBJECT_ORDER.indexOf(a);
      const ib = SUBJECT_ORDER.indexOf(b);
      return (ia === -1 ? 99 : ia) - (ib === -1 ? 99 : ib);
    });
    let html = '';
    order.forEach((s) => {
      html += '<section class="ap-list-subject"><h2>' + esc(s) + '</h2><ul class="ap-list">';
      bySubject[s].forEach((ap) => {
        const href = '/apostila.html?materia=' + encodeURIComponent(ap.subject || s) + '&topico=' + encodeURIComponent(ap.title);
        html += '<li><a href="' + href + '">' + esc(ap.title) + '</a></li>';
      });
      html += '</ul></section>';
    });
    content.innerHTML = html || '<p class="muted">Nenhuma apostila disponível ainda.</p>';
    empty.style.display = 'none';
  }
})();
