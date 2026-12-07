// Seu desempenho — página própria no menu ☰.
// Lê os mesmos dados da tabela: /api/me (rotina), /api/history (registros),
// /api/questions/stats (questões da aba Questões) e /api/questions/meta
// (ordem das matérias). Nada aqui inventa número: sem registro, mostra zero.
(function () {
  'use strict';

  var DEFAULT_DAYS = [1, 2, 3, 4, 5, 6];
  var RING_C = 2 * Math.PI * 80; // circunferência do anel (raio 80)

  function $(id) { return document.getElementById(id); }
  function escapeHtml(s) {
    return String(s == null ? '' : s).replace(/[&<>"']/g, function (c) {
      return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c];
    });
  }
  function parseYMD(s) {
    var p = s.split('-').map(Number);
    return new Date(p[0], p[1] - 1, p[2]);
  }
  function fmtYMD(d) {
    return d.getFullYear() + '-' + String(d.getMonth() + 1).padStart(2, '0') + '-' + String(d.getDate()).padStart(2, '0');
  }

  // Sequência de dias de estudo — só os dias da rotina contam; os outros não quebram.
  function computeStreak(dates, studyDays, todayStr) {
    var set = {};
    dates.forEach(function (d) { set[d] = true; });
    var days = Array.isArray(studyDays) && studyDays.length ? studyDays : DEFAULT_DAYS;
    var cursor = parseYMD(todayStr);
    if (days.indexOf(cursor.getDay()) !== -1 && !set[todayStr]) cursor.setDate(cursor.getDate() - 1);
    var streak = 0;
    for (var i = 0; i < 400; i++) {
      if (days.indexOf(cursor.getDay()) === -1) { cursor.setDate(cursor.getDate() - 1); continue; }
      if (set[fmtYMD(cursor)]) { streak++; cursor.setDate(cursor.getDate() - 1); }
      else break;
    }
    return streak;
  }

  function mondayOf(dateStr) {
    var d = parseYMD(dateStr);
    var dow = d.getDay(); // 0 = domingo
    d.setDate(d.getDate() + (dow === 0 ? -6 : 1 - dow));
    return fmtYMD(d);
  }

  function renderWeekly(history) {
    var box = $('perf-weekly');
    var weeksMap = {};
    history.forEach(function (h) {
      var key = mondayOf(h.date);
      var cur = weeksMap[key] || { done: 0, correct: 0 };
      cur.done += Number(h.done) || 0;
      cur.correct += Number(h.correct) || 0;
      weeksMap[key] = cur;
    });
    var weeks = Object.keys(weeksMap).sort().slice(-8).map(function (monday) {
      var v = weeksMap[monday];
      return {
        label: monday.slice(8, 10) + '/' + monday.slice(5, 7),
        done: v.done,
        pct: v.done > 0 ? Math.round((v.correct / v.done) * 100) : null,
      };
    });
    if (weeks.length === 0) {
      box.innerHTML = '<p class="muted">Sem registros ainda — registre o estudo de hoje para começar.</p>';
      return;
    }
    var W = 560, H = 190, PAD_L = 8, PAD_R = 8, BASE = 150, TOP = 24;
    var maxQ = Math.max.apply(null, [1].concat(weeks.map(function (w) { return w.done; })));
    var xs = weeks.map(function (_, i) {
      return weeks.length === 1 ? W / 2 : PAD_L + (i * (W - PAD_L - PAD_R)) / (weeks.length - 1);
    });
    var ys = weeks.map(function (w) { return BASE - (w.done / maxQ) * (BASE - TOP); });
    var points = xs.map(function (x, i) { return x.toFixed(1) + ',' + ys[i].toFixed(1); }).join(' ');
    box.innerHTML = '<svg class="perf-chart" viewBox="0 0 ' + W + ' ' + H + '" role="img" aria-label="Evolução de questões por semana">'
      + '<line x1="' + PAD_L + '" y1="' + BASE + '" x2="' + (W - PAD_R) + '" y2="' + BASE + '" stroke="var(--border)" stroke-width="1" />'
      + '<polyline points="' + points + '" fill="none" stroke="var(--navy)" stroke-width="3" stroke-linejoin="round" stroke-linecap="round" />'
      + xs.map(function (x, i) {
        return '<circle cx="' + x.toFixed(1) + '" cy="' + ys[i].toFixed(1) + '" r="5" fill="var(--accent)" stroke="var(--navy)" stroke-width="2" />'
          + '<text x="' + x.toFixed(1) + '" y="' + (ys[i] - 12).toFixed(1) + '" text-anchor="middle" font-size="13" font-weight="700" fill="var(--text)">' + weeks[i].done + '</text>'
          + '<text x="' + x.toFixed(1) + '" y="' + (BASE + 18) + '" text-anchor="middle" font-size="11" fill="var(--muted)">' + weeks[i].label + '</text>'
          + '<text x="' + x.toFixed(1) + '" y="' + (BASE + 34) + '" text-anchor="middle" font-size="11" fill="var(--muted)">' + (weeks[i].pct === null ? '—' : weeks[i].pct + '% de acerto') + '</text>';
      }).join('')
      + '</svg>';
  }

  function renderRing(total, totalCorrect) {
    var errors = total - totalCorrect;
    var pct = total > 0 ? Math.round((totalCorrect / total) * 100) : 0;
    var correctLen = total > 0 ? (RING_C * totalCorrect) / total : 0;
    var errLen = total > 0 ? RING_C - correctLen : 0;
    $('ring-correct').setAttribute('stroke-dasharray', correctLen.toFixed(1) + ' ' + (RING_C - correctLen).toFixed(1));
    $('ring-errors').setAttribute('stroke-dasharray', errLen.toFixed(1) + ' ' + (RING_C - errLen).toFixed(1));
    $('ring-errors').setAttribute('stroke-dashoffset', (-correctLen).toFixed(1));
    $('ring-total').textContent = String(total);
    $('legend-correct').textContent = totalCorrect + (totalCorrect === 1 ? ' acerto' : ' acertos');
    $('legend-errors').textContent = errors + (errors === 1 ? ' erro' : ' erros');
    $('ring-pct').textContent = total === 0 ? '— de desempenho' : pct + '% de desempenho';
    $('ring-sub').textContent = total === 0
      ? 'Responda questões para ver seu desempenho.'
      : '';
  }

  function renderTable(qStats, subjects) {
    var body = $('perf-table-body');
    if (!qStats) {
      body.innerHTML = '<tr><td colspan="5" class="muted">Carregando…</td></tr>';
      return;
    }
    var bySubject = {};
    (qStats.bySubject || []).forEach(function (s) { bySubject[s.subject] = s; });
    body.innerHTML = subjects.map(function (subject) {
      var s = bySubject[subject];
      var answered = s ? s.answered : 0;
      var correct = s ? s.correct : 0;
      var errors = answered - correct;
      var pct = s && answered > 0 ? s.pct : null;
      // "Reforçar": menos de 50% de acerto com pelo menos 5 questões feitas.
      var badge = (answered >= 5 && pct !== null && pct < 50)
        ? ' <span class="badge red">Reforçar</span>' : '';
      var pctCell = pct === null
        ? '<span class="muted">ainda sem questões</span>'
        : '<span class="perf-table-bar"><span style="width:' + pct + '%"></span></span> <strong>' + pct + '%</strong>';
      return '<tr>'
        + '<td><strong>' + escapeHtml(subject) + '</strong>' + badge + '</td>'
        + '<td>' + (answered > 0 ? answered : '—') + '</td>'
        + '<td>' + (answered > 0 ? correct : '—') + '</td>'
        + '<td>' + (answered > 0 ? errors : '—') + '</td>'
        + '<td>' + pctCell + '</td>'
        + '</tr>';
    }).join('');
  }

  async function load() {
    var meRes = await fetch('/api/me');
    if (meRes.status === 401) {
      $('login-needed').style.display = '';
      return;
    }
    if (!meRes.ok) {
      $('login-needed').style.display = '';
      return;
    }
    var me = await meRes.json();
    var routine = (me.user && me.user.routine) || {};
    var studyDays = Array.isArray(routine.studyDays) && routine.studyDays.length
      ? routine.studyDays : DEFAULT_DAYS;

    var hRes = await fetch('/api/history');
    var history = hRes.ok ? (await hRes.json()).history || [] : [];
    var sRes = await fetch('/api/questions/stats');
    var qStats = sRes.ok ? await sRes.json() : null;
    var mRes = await fetch('/api/questions/meta');
    var qMeta = mRes.ok ? await mRes.json() : [];
    var subjects = qMeta.length > 0
      ? qMeta.map(function (m) { return m.subject; })
      : ['Português', 'Atualidades', 'Constitucional', 'Direitos Humanos', 'Raciocínio Lógico', 'Informática', 'Administrativo', 'Conhecimentos sobre Fortaleza', 'Penal', 'Processo Penal', 'Legislação Específica'];

    // Anel: soma o registro do dia com a aba Questões (igual ao resumo antigo).
    var logDone = history.reduce(function (s, h) { return s + (Number(h.done) || 0); }, 0);
    var logCorrect = history.reduce(function (s, h) { return s + (Number(h.correct) || 0); }, 0);
    var total = logDone + (qStats ? qStats.answered : 0);
    var totalCorrect = logCorrect + (qStats ? qStats.correct : 0);
    renderRing(total, totalCorrect);

    var todayStr = fmtYMD(new Date());
    var streak = computeStreak(history.map(function (h) { return h.date; }), studyDays, todayStr);
    $('streak-badge').textContent = streak === 1 ? '1 dia seguido' : streak + ' dias seguidos';
    var defaultDays = studyDays.slice().sort(function (a, b) { return a - b; }).join() === '1,2,3,4,5,6';
    $('streak-note').textContent = streak > 0
      ? (defaultDays ? 'Sem falhar de segunda a sábado.' : 'Sem falhar nos seus dias de estudo.')
      : 'Registre hoje para começar a sequência.';

    renderTable(qStats, subjects);
    renderWeekly(history);
    $('perf-page').style.display = '';
  }

  load().catch(function () {
    $('login-needed').style.display = '';
  });
})();
