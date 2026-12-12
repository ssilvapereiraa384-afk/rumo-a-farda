'use strict';
/* Flashcards — 5 cards por tópico, em todas as matérias.
   Lê /data/flashcards.json (matérias com cor, tópicos, cards com formato
   qa / fill / tf). Cada card: virar para ver a resposta, botão Ouvir (voz
   do navegador, pt-BR), Acertei / Errei.
   Revisão espaçada: o estado por card (acertos seguidos, erros seguidos,
   próxima revisão, aprendido) fica no servidor quando o aluno está logado
   (GET/POST /api/flashcards/review) e no navegador quando não está.
   Errou: volta em 1 dia; errou de novo, em 3 dias; depois, em 7 dias.
   Acertou 3 vezes seguidas: aprendido, sai da fila de revisão.
   O erro vai para o caderno de erros (POST /api/errors) quando logado.
   Progresso por tópico é derivado do estado: vistos = cards já respondidos;
   acerto = última resposta certa. */
(function () {
  var view = document.getElementById('fc-view');
  var title = document.getElementById('fc-title');
  var sub = document.getElementById('fc-sub');
  var reviewBox = document.getElementById('fc-review');
  var reviewText = document.getElementById('fc-review-text');
  var reviewStart = document.getElementById('fc-review-start');
  var invite = document.getElementById('fc-invite');

  var LS_KEY = 'rf-flashcards-state-v1';
  var data = null; // flashcards.json
  var loggedIn = false;
  var state = {}; // cardId -> {streak, wrongs, nextReview, learned}
  var queue = null; // {kind: 'topic'|'review', label, cards: [], index: 0}
  var revealed = false;

  function esc(s) {
    return String(s == null ? '' : s).replace(/[&<>"]/g, function (c) {
      return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c];
    });
  }
  function pad(n) { return String(n).padStart(2, '0'); }
  function todayStr() {
    var d = new Date();
    return d.getFullYear() + '-' + pad(d.getMonth() + 1) + '-' + pad(d.getDate());
  }
  function addDaysStr(dateStr, n) {
    var d = new Date(dateStr + 'T12:00:00Z');
    d.setUTCDate(d.getUTCDate() + n);
    return d.toISOString().slice(0, 10);
  }
  function fmtDateBR(dateStr) {
    if (!dateStr) return '';
    var p = dateStr.split('-');
    return p[2] + '/' + p[1] + '/' + p[0];
  }

  function loadLocalState() {
    try { state = JSON.parse(localStorage.getItem(LS_KEY) || '{}') || {}; }
    catch (e) { state = {}; }
  }
  function saveLocalState() {
    try { localStorage.setItem(LS_KEY, JSON.stringify(state)); } catch (e) { /* sem espaço */ }
  }

  function allCards() {
    var list = [];
    (data.subjects || []).forEach(function (s) {
      (s.topics || []).forEach(function (t) {
        (t.cards || []).forEach(function (c) {
          list.push({ subject: s.subject, color: s.color || '#12284b', topic: t.topic, card: c });
        });
      });
    });
    return list;
  }
  function findCard(cardId) {
    var found = null;
    allCards().forEach(function (it) { if (it.card.id === cardId) found = it; });
    return found;
  }
  function topicProgress(subject, topic) {
    var total = 0; var seen = 0; var correct = 0; var learned = 0;
    (data.subjects || []).forEach(function (s) {
      if (s.subject !== subject) return;
      (s.topics || []).forEach(function (t) {
        if (t.topic !== topic) return;
        (t.cards || []).forEach(function (c) {
          total++;
          var st = state[c.id];
          if (st && (st.streak > 0 || st.wrongs > 0)) {
            seen++;
            if (st.streak > 0) correct++;
            if (st.learned) learned++;
          }
        });
      });
    });
    return { total: total, seen: seen, correct: correct, learned: learned,
      pct: seen > 0 ? Math.round((correct / seen) * 100) : 0 };
  }
  function subjectProgress(subject) {
    var total = 0; var seen = 0; var correct = 0; var learned = 0;
    (data.subjects || []).forEach(function (s) {
      if (s.subject !== subject) return;
      (s.topics || []).forEach(function (t) {
        (t.cards || []).forEach(function (c) {
          total++;
          var st = state[c.id];
          if (st && (st.streak > 0 || st.wrongs > 0)) {
            seen++;
            if (st.streak > 0) correct++;
            if (st.learned) learned++;
          }
        });
      });
    });
    return { total: total, seen: seen, correct: correct, learned: learned,
      pct: seen > 0 ? Math.round((correct / seen) * 100) : 0 };
  }
  function dueCards() {
    var today = todayStr();
    return allCards().filter(function (it) {
      var st = state[it.card.id];
      return st && !st.learned && st.nextReview && st.nextReview <= today;
    });
  }
  function learnedCount() {
    var n = 0;
    Object.keys(state).forEach(function (id) { if (state[id].learned) n++; });
    return n;
  }

  function formatLabel(fmt) {
    if (fmt === 'fill') return 'Completar';
    if (fmt === 'tf') return 'Certo ou errado';
    return 'Pergunta';
  }

  function speak(text) {
    if (!('speechSynthesis' in window)) {
      alert('Seu navegador não tem leitura em voz alta.');
      return;
    }
    window.speechSynthesis.cancel();
    var u = new SpeechSynthesisUtterance(text);
    u.lang = 'pt-BR';
    try {
      var v = window.speechSynthesis.getVoices().filter(function (voice) {
        return (voice.lang || '').toLowerCase().indexOf('pt') === 0;
      })[0];
      if (v) u.voice = v;
    } catch (e) { /* segue com a voz padrão */ }
    window.speechSynthesis.speak(u);
  }

  // Revisão espaçada — mesmo cálculo do servidor, para o modo sem login.
  function localReview(cardId, correct) {
    var today = todayStr();
    var prev = state[cardId] || { streak: 0, wrongs: 0, nextReview: null, learned: false };
    var next;
    if (correct) {
      next = { streak: prev.streak + 1, wrongs: 0, nextReview: null, learned: false };
      if (next.streak >= 3) next.learned = true;
      else next.nextReview = addDaysStr(today, 1);
    } else {
      var wrongs = prev.wrongs + 1;
      next = { streak: 0, wrongs: wrongs, nextReview: addDaysStr(today, wrongs === 1 ? 1 : wrongs === 2 ? 3 : 7), learned: false };
    }
    state[cardId] = next;
    saveLocalState();
    return next;
  }

  function renderReviewBox() {
    var due = dueCards();
    var total = allCards().length;
    reviewBox.style.display = 'block';
    reviewText.innerHTML = 'Você tem <strong>' + due.length + ' card' + (due.length === 1 ? '' : 's') +
      ' para revisar hoje</strong> · ' + learnedCount() + ' de ' + total + ' aprendidos.';
    reviewStart.disabled = due.length === 0;
    reviewStart.textContent = due.length === 0 ? 'Nada para revisar hoje' : 'Começar revisão (' + due.length + ')';
  }

  function setBand(text, colorClass) {
    title.textContent = text;
    title.className = 'fc-band ' + colorClass;
  }

  function renderSubjects() {
    queue = null;
    setBand('1 · Escolha a matéria', 'fc-band-green');
    sub.innerHTML = 'São 255 cards — 5 por tópico, em todas as matérias. <span class="fc-arrow">Toque numa matéria para começar →</span>';
    renderReviewBox();
    var html = '<section class="fc-block fc-block-green"><div class="fc-grid">';
    (data.subjects || []).forEach(function (s) {
      var p = subjectProgress(s.subject);
      var color = s.color || '#12284b';
      html += '<button type="button" class="fc-subj-btn" data-subject="' + esc(s.subject) + '" style="border-left-color:' + esc(color) + ';background:color-mix(in srgb, ' + esc(color) + ' 10%, #fff);">' +
        '<strong>' + esc(s.subject) + '</strong>' +
        '<span class="muted">' + (s.topics || []).length + ' tópicos · ' + p.seen + '/' + p.total + ' vistos' +
        (p.seen > 0 ? ' · ' + p.pct + '% de acerto' : '') +
        (p.learned > 0 ? ' · ' + p.learned + ' aprendidos' : '') + '</span>' +
        '<span class="fc-progress"><span style="width:' + (p.total ? Math.round((p.seen / p.total) * 100) : 0) + '%;background:' + esc(color) + ';"></span></span>' +
        '</button>';
    });
    html += '</div></section>';
    view.innerHTML = html;
    view.querySelectorAll('[data-subject]').forEach(function (btn) {
      btn.addEventListener('click', function () { renderTopics(btn.dataset.subject); });
    });
  }

  function renderTopics(subject) {
    queue = null;
    var s = null;
    (data.subjects || []).forEach(function (x) { if (x.subject === subject) s = x; });
    if (!s) { renderSubjects(); return; }
    setBand('2 · Escolha o tópico', 'fc-band-blue');
    sub.innerHTML = '<a href="#" id="fc-back-subjects">← Todas as matérias</a> · <strong>' + esc(subject) + '</strong> — <span class="fc-arrow">toque num tópico →</span>';
    document.getElementById('fc-back-subjects').addEventListener('click', function (e) { e.preventDefault(); renderSubjects(); });
    renderReviewBox();
    var color = s.color || '#12284b';
    var html = '<section class="fc-block fc-block-blue">';
    (s.topics || []).forEach(function (t) {
      var p = topicProgress(subject, t.topic);
      html += '<button type="button" class="fc-topic-btn" data-topic="' + esc(t.topic) + '" style="background:color-mix(in srgb, ' + esc(color) + ' 7%, #fff);">' +
        '<strong><span class="fc-dot" style="background:' + esc(color) + ';"></span>' + esc(t.topic) + '</strong>' +
        '<span class="muted">' + p.seen + '/' + p.total + ' vistos' +
        (p.seen > 0 ? ' · ' + p.pct + '% de acerto' : '') +
        (p.learned > 0 ? ' · ' + p.learned + ' aprendidos' : '') + '</span>' +
        '<span class="fc-progress"><span style="width:' + (p.total ? Math.round((p.seen / p.total) * 100) : 0) + '%;background:' + esc(color) + ';"></span></span>' +
        '</button>';
    });
    html += '</section>';
    view.innerHTML = html;
    view.querySelectorAll('[data-topic]').forEach(function (btn) {
      btn.addEventListener('click', function () { startTopic(subject, btn.dataset.topic); });
    });
  }

  function startTopic(subject, topic) {
    var s = null;
    (data.subjects || []).forEach(function (x) { if (x.subject === subject) s = x; });
    var t = null;
    if (s) (s.topics || []).forEach(function (x) { if (x.topic === topic) t = x; });
    if (!t) { renderTopics(subject); return; }
    queue = { kind: 'topic', subject: subject, color: s.color || '#12284b', topic: topic,
      cards: (t.cards || []).map(function (c) { return { subject: subject, color: s.color || '#12284b', topic: topic, card: c }; }),
      index: 0 };
    renderStudy();
  }

  function startReview() {
    var due = dueCards();
    if (due.length === 0) return;
    queue = { kind: 'review', subject: '', color: '#12284b', topic: 'Revisar hoje',
      cards: due, index: 0 };
    renderStudy();
  }

  function renderStudy() {
    if (!queue || queue.index >= queue.cards.length) { renderStudyEnd(); return; }
    var it = queue.cards[queue.index];
    var card = it.card;
    var st = state[card.id];
    revealed = false;
    setBand(queue.kind === 'review' ? 'Revisar hoje' : '3 · Vire e responda', 'fc-band-yellow');
    sub.innerHTML = queue.kind === 'review'
      ? '<a href="#" id="fc-back-list">← Voltar</a> · Card ' + (queue.index + 1) + ' de ' + queue.cards.length
      : '<a href="#" id="fc-back-list">← ' + esc(it.subject) + '</a> · ' + esc(it.topic) + ' · Card ' + (queue.index + 1) + ' de ' + queue.cards.length;
    document.getElementById('fc-back-list').addEventListener('click', function (e) {
      e.preventDefault();
      window.speechSynthesis && window.speechSynthesis.cancel();
      if (queue.kind === 'review') renderSubjects(); else renderTopics(it.subject);
    });
    renderReviewBox();
    var fmt = card.format || 'qa';
    var html = '<div class="fc-wrap"><span class="fc-stack st-yellow" aria-hidden="true"></span>' +
      '<div class="fc-card" id="fc-card" style="border-top-color:' + esc(it.color) + ';">' +
      '<span class="fc-ring" aria-hidden="true"></span>' +
      '<span class="fc-subject" style="background:' + esc(it.color) + ';">' + esc(it.subject) + '</span>' +
      (st && st.learned ? '<span class="fc-learned">✓ Aprendido</span>' : '') +
      '<br><span class="fc-format">' + esc(formatLabel(fmt)) + '</span>' +
      '<div class="fc-front">' + esc(card.front) + '</div>' +
      '<div class="fc-back" style="display:none;"><span class="fc-ans-tag">Resposta</span>' + esc(card.back) + '</div>' +
      '<p class="muted fc-hint" id="fc-hint">Toque no card ou em "Ver resposta" para virar.</p>' +
      '</div></div>' +
      '<div class="btn-row">' +
      '<button class="btn secondary" type="button" id="fc-flip">Ver resposta</button>' +
      '<button class="btn secondary" type="button" id="fc-listen">🔊 Ouvir</button>' +
      '</div>' +
      '<div class="btn-row">' +
      '<button class="btn" type="button" id="fc-right" disabled>Acertei ✓</button>' +
      '<button class="btn danger" type="button" id="fc-wrong" disabled>Errei ✗</button>' +
      '</div>' +
      '<p class="fc-feedback" id="fc-feedback"></p>' +
      '<div class="btn-row" id="fc-next-row" style="display:none;">' +
      '<button class="btn dark" type="button" id="fc-next">Próximo →</button>' +
      '</div>';
    view.innerHTML = html;

    var cardEl = document.getElementById('fc-card');
    var flipBtn = document.getElementById('fc-flip');
    var listenBtn = document.getElementById('fc-listen');
    var rightBtn = document.getElementById('fc-right');
    var wrongBtn = document.getElementById('fc-wrong');
    var feedback = document.getElementById('fc-feedback');
    var nextRow = document.getElementById('fc-next-row');

    function flip() {
      revealed = !revealed;
      cardEl.classList.toggle('flipped', revealed);
      // A visibilidade do verso é controlada também por estilo inline, para
      // não depender só da cascata do CSS: a resposta sempre aparece ao virar.
      var backEl = cardEl.querySelector('.fc-back');
      if (backEl) backEl.style.display = revealed ? 'block' : 'none';
      flipBtn.textContent = revealed ? 'Esconder resposta' : 'Ver resposta';
      document.getElementById('fc-hint').textContent = revealed
        ? 'Resposta revelada — marque Acertei ou Errei.'
        : 'Toque no card ou em "Ver resposta" para virar.';
      rightBtn.disabled = !revealed;
      wrongBtn.disabled = !revealed;
    }
    cardEl.addEventListener('click', function (e) {
      if (e.target.closest('button')) return;
      flip();
    });
    flipBtn.addEventListener('click', flip);
    listenBtn.addEventListener('click', function () {
      speak(card.front + '. ' + card.back);
    });
    function afterAnswer(result, correct) {
      var msg;
      if (correct) {
        msg = result.learned
          ? '<strong>✓ Aprendido!</strong> 3 acertos seguidos — o card saiu da fila de revisão.'
          : '<strong>✓ Certo!</strong> Volta para revisão amanhã (' + fmtDateBR(result.nextReview) + ').';
      } else {
        var days = result.wrongs === 1 ? '1 dia' : result.wrongs === 2 ? '3 dias' : '7 dias';
        msg = '<strong>✗ Errou.</strong> Foi para o caderno de erros e volta para revisão em ' + days +
          ' (' + fmtDateBR(result.nextReview) + ').';
      }
      feedback.innerHTML = msg;
      nextRow.style.display = 'flex';
      rightBtn.disabled = true;
      wrongBtn.disabled = true;
      document.getElementById('fc-next').addEventListener('click', function () {
        window.speechSynthesis && window.speechSynthesis.cancel();
        queue.index++;
        renderStudy();
      });
      renderReviewBox();
    }
    rightBtn.addEventListener('click', function () { answer(it, true, afterAnswer); });
    wrongBtn.addEventListener('click', function () { answer(it, false, afterAnswer); });
  }

  function renderStudyEnd() {
    var label = queue.kind === 'review' ? 'Revisão de hoje concluída!' : 'Tópico concluído!';
    setBand(label, 'fc-band-green');
    sub.textContent = queue.kind === 'review'
      ? 'Você revisou todos os cards devidos por hoje.'
      : queue.topic + ' — ' + queue.subject;
    var p = queue.kind === 'review' ? null : topicProgress(queue.subject, queue.topic);
    var html = '<div class="fc-end-card"><p class="fc-end-big">✓ ' + esc(label) + '</p>';
    if (p) {
      html += '<p class="muted">' + p.seen + '/' + p.total + ' vistos · ' + p.pct + '% de acerto · ' + p.learned + ' aprendidos.</p>';
    }
    html += '<div class="btn-row">' +
      (queue.kind === 'topic'
        ? '<button class="btn dark" type="button" id="fc-again">Rever tópico</button>' +
          '<button class="btn secondary" type="button" id="fc-back2">Voltar aos tópicos</button>'
        : '<button class="btn dark" type="button" id="fc-back2">Voltar às matérias</button>') +
      '</div></div>';
    view.innerHTML = html;
    if (queue.kind === 'topic') {
      document.getElementById('fc-again').addEventListener('click', function () {
        queue.index = 0;
        renderStudy();
      });
      document.getElementById('fc-back2').addEventListener('click', function () { renderTopics(queue.subject); });
    } else {
      document.getElementById('fc-back2').addEventListener('click', function () { renderSubjects(); });
    }
  }

  function answer(it, correct, done) {
    var card = it.card;
    function applyResult(result) {
      state[card.id] = result;
      done(result, correct);
    }
    if (loggedIn) {
      fetch('/api/flashcards/review', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ cardId: card.id, correct: correct }),
      })
        .then(function (r) { return r.json(); })
        .then(function (d) {
          if (d && d.state) applyResult(d.state);
          else applyResult(localReview(card.id, correct));
        })
        .catch(function () { applyResult(localReview(card.id, correct)); });
      if (!correct) {
        fetch('/api/errors', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ note: 'Flashcard — ' + it.subject + ' · ' + it.topic + ': ' + card.front + ' → ' + card.back }),
        }).catch(function () { /* o erro local continua valendo na revisão */ });
      }
    } else {
      applyResult(localReview(card.id, correct));
    }
  }

  function init() {
    reviewStart.addEventListener('click', startReview);
    Promise.all([
      fetch('/data/flashcards.json').then(function (r) { if (!r.ok) throw new Error('HTTP ' + r.status); return r.json(); }),
      fetch('/api/me').then(function (r) { return r.ok; }).catch(function () { return false; }),
    ])
      .then(function (results) {
        data = results[0];
        loggedIn = results[1];
        if (!loggedIn) invite.style.display = 'block';
        if (loggedIn) {
          return fetch('/api/flashcards/state')
            .then(function (r) { return r.ok ? r.json() : null; })
            .then(function (d) { if (d && d.state) state = d.state; })
            .catch(function () { loadLocalState(); });
        }
        loadLocalState();
      })
      .then(function () { renderSubjects(); })
      .catch(function () {
        view.innerHTML = '<p class="muted">Não foi possível carregar os flashcards agora. Tente de novo mais tarde.</p>';
      });
  }

  if ('speechSynthesis' in window) {
    try { window.speechSynthesis.getVoices(); } catch (e) { /* carrega depois */ }
  }
  init();
})();
