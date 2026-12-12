'use strict';
/* Página pública de demonstração (/conhecer) — sem login, sem gravar nada.
   Busca as 2 questões do dia e o flashcard do dia em /api/conhecer e
   confere as respostas no servidor (só as questões da demonstração). */

function escapeHtml(s) {
  return String(s == null ? '' : s)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function letters(n) {
  return 'ABCDE'.slice(0, n).split('');
}

function renderQuestion(containerId, feedbackId, q) {
  const body = document.getElementById(containerId);
  const feedback = document.getElementById(feedbackId);
  const ls = letters(q.options.length);
  body.innerHTML = `
    <p style="margin:12px 0 0;"><span class="badge gold">${escapeHtml(q.subject)}</span> <span class="muted">${escapeHtml(q.topic)}</span></p>
    <p class="q-statement">${escapeHtml(q.statement)}</p>
    ${q.options.map((opt, i) => `
      <button type="button" class="q-option" data-answer="${i}">
        <span class="q-letter">${ls[i]})</span>${escapeHtml(opt)}
      </button>`).join('')}`;

  body.querySelectorAll('.q-option').forEach((btn) => {
    btn.addEventListener('click', async () => {
      const chosen = Number(btn.dataset.answer);
      body.querySelectorAll('.q-option').forEach((b) => { b.disabled = true; });
      let data = {};
      try {
        const res = await fetch('/api/conhecer/responder', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ qid: q.id, option: chosen }),
        });
        data = await res.json().catch(() => ({}));
        if (!res.ok) throw new Error(data.error || 'Não foi possível conferir a resposta.');
      } catch (e) {
        body.querySelectorAll('.q-option').forEach((b) => { b.disabled = false; });
        feedback.style.display = 'block';
        feedback.className = 'q-feedback bad';
        feedback.textContent = e.message || 'Não foi possível conferir a resposta. Tenta de novo.';
        return;
      }
      body.querySelectorAll('.q-option').forEach((b) => {
        const idx = Number(b.dataset.answer);
        if (idx === data.correctAnswer) b.classList.add('correct');
        if (idx === chosen && !data.correct) b.classList.add('wrong');
      });
      feedback.style.display = 'block';
      if (data.correct) {
        feedback.className = 'q-feedback ok';
        feedback.innerHTML = `<strong>✓ Você acertou!</strong>${data.explanation ? `<br>${escapeHtml(data.explanation)}` : ''}`;
      } else {
        feedback.className = 'q-feedback bad';
        feedback.innerHTML = `<strong>✗ Errou — a certa é a ${ls[data.correctAnswer]}.</strong> Na plataforma, ela iria direto para o seu caderno de erros, para revisar no sábado.${data.explanation ? `<br>${escapeHtml(data.explanation)}` : ''}`;
      }
    });
  });
}

function speak(text) {
  if (!('speechSynthesis' in window)) {
    alert('Seu navegador não tem leitura em voz alta.');
    return;
  }
  window.speechSynthesis.cancel();
  const u = new SpeechSynthesisUtterance(text);
  u.lang = 'pt-BR';
  try {
    const v = window.speechSynthesis.getVoices().filter((voice) =>
      (voice.lang || '').toLowerCase().indexOf('pt') === 0)[0];
    if (v) u.voice = v;
  } catch (e) { /* segue com a voz padrão */ }
  window.speechSynthesis.speak(u);
}

function renderFlashcard(card) {
  const wrap = document.getElementById('demo-flashcard');
  if (!card) {
    wrap.innerHTML = '<p class="muted">Flashcard indisponível no momento.</p>';
    return;
  }
  wrap.innerHTML = `
    <div class="demo-fc" id="demo-fc" role="button" tabindex="0" aria-label="Virar o flashcard" style="border-top-color:${escapeHtml(card.color)}">
      <span class="demo-fc-ring"></span>
      <span class="demo-fc-subject" style="background:${escapeHtml(card.color)}">${escapeHtml(card.subject)} • ${escapeHtml(card.topic)}</span>
      <div class="demo-fc-front">${escapeHtml(card.front)}</div>
      <div class="demo-fc-back"><span class="demo-fc-ans-tag">Resposta</span>${escapeHtml(card.back)}</div>
      <p class="demo-fc-hint" id="demo-fc-hint">Toca no card pra ver a resposta</p>
    </div>
    <div class="demo-fc-actions">
      <button type="button" class="btn" id="demo-fc-flip">Ver resposta</button>
      <button type="button" class="btn" id="demo-fc-listen">🔊 Ouvir</button>
    </div>`;

  const fc = document.getElementById('demo-fc');
  const hint = document.getElementById('demo-fc-hint');
  const flipBtn = document.getElementById('demo-fc-flip');
  function flip() {
    fc.classList.toggle('flipped');
    const flipped = fc.classList.contains('flipped');
    hint.textContent = flipped ? 'Toca no card pra voltar' : 'Toca no card pra ver a resposta';
    flipBtn.textContent = flipped ? 'Voltar' : 'Ver resposta';
  }
  fc.addEventListener('click', flip);
  fc.addEventListener('keydown', (e) => {
    if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); flip(); }
  });
  flipBtn.addEventListener('click', flip);
  document.getElementById('demo-fc-listen').addEventListener('click', () => {
    speak(`${card.front} Resposta: ${card.back}`);
  });
}

(async () => {
  try {
    const res = await fetch('/api/conhecer');
    if (!res.ok) throw new Error('indisponível');
    const data = await res.json();
    renderQuestion('demo-daily', 'demo-daily-feedback', data.daily);
    renderQuestion('demo-training', 'demo-training-feedback', data.training);
    renderFlashcard(data.flashcard);
  } catch (e) {
    ['demo-daily', 'demo-training', 'demo-flashcard'].forEach((id) => {
      document.getElementById(id).innerHTML =
        '<p class="muted">A demonstração não carregou agora. Recarrega a página pra tentar de novo.</p>';
    });
  }
})();
