'use strict';
/* Menu ☰ da prova — "Matérias que mais caem na prova", "Artigos mais
   importantes para estudar" e o link "Vade Mecum" (/vade-mecum.html).
   Um arquivo só, usado pelo app, pelo admin e pela página inicial. Os dados
   dos dois painéis vêm de /data/subject-weights.json (Edital 01/2023, IDECAN). */
(function () {
  const btn = document.getElementById('menu-btn');
  const drop = document.getElementById('menu-drop');
  const modal = document.getElementById('menu-modal');
  const modalTitle = document.getElementById('menu-modal-title');
  const modalBody = document.getElementById('menu-modal-body');
  const closeBtn = document.getElementById('menu-modal-close');
  if (!btn || !drop || !modal || !modalTitle || !modalBody || !closeBtn) return;

  function esc(s) {
    return String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  }
  function fmtWeight(w) {
    return String(w ?? '').replace('.', ',');
  }

  let weightsPromise = null;
  function loadWeights() {
    if (!weightsPromise) {
      weightsPromise = fetch('/data/subject-weights.json')
        .then((r) => { if (!r.ok) throw new Error('HTTP ' + r.status); return r.json(); })
        .catch(() => null);
    }
    return weightsPromise;
  }

  function noticeHtml(d) {
    return d && d.notice ? `<p class="menu-notice">${esc(d.notice)}</p>` : '';
  }

  function renderPesos(d) {
    if (!d || !Array.isArray(d.heavy) || d.heavy.length === 0) {
      return '<p class="muted">Ainda não consegui carregar os pesos das matérias. Tente de novo mais tarde.</p>';
    }
    const totalQ = (d.exam && d.exam.totalQuestions) || 80;
    const totalP = (d.exam && d.exam.totalPoints) || 100;
    let html = `<p>Prova de <strong>${esc(totalQ)} questões e ${esc(totalP)} pontos</strong>. Quem manda é o peso: cada questão de Conhecimentos Específicos vale <strong>1,5</strong> — é nelas que a prova se decide.</p>`;
    html += '<ul class="weights-list">' + d.heavy.map((h) => `
      <li>
        <span class="weights-head"><strong>${esc(h.name)}</strong> <span class="badge gold">★ Peso ${esc(fmtWeight(h.weight))} · específica</span></span>
        <span class="muted">${esc(h.questions)} questões · ${esc(h.table || '')}</span>
      </li>`).join('') + '</ul>';
    if (d.heavySummary) html += `<p>${esc(d.heavySummary)}</p>`;
    const extra = [];
    if (d.portuguese) {
      extra.push(`
      <li>
        <span class="weights-head"><strong>${esc(d.portuguese.name)}</strong> <span class="badge gold">Peso ${esc(fmtWeight(d.portuguese.weight))} · desempate</span></span>
        <span class="muted">${esc(d.portuguese.questions)} questões · ${esc(d.portuguese.note || '')}</span>
      </li>`);
    }
    if (d.otherCommon) {
      const subjects = Array.isArray(d.otherCommon.subjects) ? d.otherCommon.subjects.join(', ') : '';
      extra.push(`
      <li>
        <span class="weights-head"><strong>${esc(d.otherCommon.name)}</strong> <span class="badge">Peso ${esc(fmtWeight(d.otherCommon.weight))}</span></span>
        <span class="muted">${esc(subjects)} — ${esc(d.otherCommon.note || '')}</span>
      </li>`);
    }
    if (extra.length) html += '<ul class="weights-list">' + extra.join('') + '</ul>';
    return html + noticeHtml(d);
  }

  function renderArtigos(d) {
    if (!d || !d.articles || Object.keys(d.articles).length === 0) {
      return '<p class="muted">Ainda não consegui carregar os artigos. Tente de novo mais tarde.</p>';
    }
    let html = `<p>${esc(d.articlesIntro || 'Os artigos que mais caem nas matérias de peso, conferidos no texto oficial de cada lei.')}</p>`;
    for (const [subject, items] of Object.entries(d.articles)) {
      if (!Array.isArray(items) || items.length === 0) continue;
      html += `<h3>${esc(subject)}</h3><ul class="articles-list">` + items.map((a) => `
        <li><strong>${esc(a.ref)}</strong> — ${esc(a.note)} <a href="${esc(a.url)}" target="_blank" rel="noopener">${esc(a.law)} no Planalto ↗</a></li>`).join('') + '</ul>';
    }
    return html + noticeHtml(d);
  }

  async function openPanel(which) {
    closeDrop();
    modalTitle.textContent = which === 'pesos'
      ? 'Matérias que mais caem na prova'
      : 'Artigos mais importantes para estudar';
    modalBody.innerHTML = '<p class="muted">Carregando…</p>';
    modal.style.display = 'flex';
    const data = await loadWeights();
    modalBody.innerHTML = which === 'pesos' ? renderPesos(data) : renderArtigos(data);
  }
  function closeModal() { modal.style.display = 'none'; }
  function closeDrop() {
    drop.style.display = 'none';
    btn.setAttribute('aria-expanded', 'false');
  }

  btn.addEventListener('click', (e) => {
    e.stopPropagation();
    if (drop.style.display !== 'none') closeDrop();
    else {
      drop.style.display = 'block';
      btn.setAttribute('aria-expanded', 'true');
    }
  });
  drop.querySelectorAll('[data-menu-panel]').forEach((item) => {
    item.addEventListener('click', () => openPanel(item.dataset.menuPanel));
  });
  drop.querySelectorAll('[data-menu-link]').forEach((item) => {
    item.addEventListener('click', () => { window.location.href = item.dataset.menuLink; });
  });
  // Ações dentro do app (ex.: "Mini simulado"): o app escuta o evento
  // 'menu:action' e abre a ferramenta. Em páginas sem o app, nada acontece.
  drop.querySelectorAll('[data-menu-action]').forEach((item) => {
    item.addEventListener('click', () => {
      closeDrop();
      window.dispatchEvent(new CustomEvent('menu:action', { detail: item.dataset.menuAction }));
    });
  });
  closeBtn.addEventListener('click', closeModal);
  modal.addEventListener('click', (e) => { if (e.target === modal) closeModal(); });
  document.addEventListener('click', (e) => {
    if (drop.style.display !== 'none' && !drop.contains(e.target) && e.target !== btn) closeDrop();
  });
  document.addEventListener('keydown', (e) => {
    if (e.key === 'Escape') { closeModal(); closeDrop(); }
  });
})();
