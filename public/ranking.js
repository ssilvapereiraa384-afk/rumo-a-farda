// Ranking da semana — página própria no menu ☰.
// Lê /api/ranking: top 10 alunos por questões respondidas na semana atual
// (segunda a domingo) e a posição do aluno logado, mesmo fora do top 10.
(function () {
  'use strict';

  function $(id) { return document.getElementById(id); }
  function escapeHtml(s) {
    return String(s == null ? '' : s).replace(/[&<>"']/g, function (c) {
      return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c];
    });
  }

  var MONTHS = ['janeiro', 'fevereiro', 'março', 'abril', 'maio', 'junho',
    'julho', 'agosto', 'setembro', 'outubro', 'novembro', 'dezembro'];

  function fmtWeek(week) {
    if (!week || !week.start || !week.end) return '';
    var s = week.start.split('-').map(Number);
    var e = week.end.split('-').map(Number);
    if (s[1] === e[1]) return 'Semana de ' + s[2] + ' a ' + e[2] + ' de ' + MONTHS[e[1] - 1] + '.';
    return 'Semana de ' + s[2] + ' de ' + MONTHS[s[1] - 1] + ' a ' + e[2] + ' de ' + MONTHS[e[1] - 1] + '.';
  }

  function medal(position) {
    if (position === 1) return '🥇';
    if (position === 2) return '🥈';
    if (position === 3) return '🥉';
    return position + 'º';
  }

  function rowHtml(r) {
    var cls = 'ranking-row' + (r.position <= 3 ? ' ranking-podium' : '') + (r.isMe ? ' ranking-me-row' : '');
    var name = escapeHtml(r.name) + (r.isMe ? ' <span class="badge gold">Você</span>' : '');
    return '<div class="' + cls + '">' +
      '<span class="ranking-pos">' + medal(r.position) + '</span>' +
      '<span class="ranking-name">' + name + '</span>' +
      '<span class="ranking-nums"><strong>' + r.answered + '</strong> questões' +
      '<span class="muted"> · ' + r.correct + ' acertos (' + r.pct + '%)</span></span>' +
      '</div>';
  }

  async function load() {
    var res;
    try {
      res = await fetch('/api/ranking');
    } catch (e) {
      $('login-needed').style.display = '';
      return;
    }
    if (res.status === 401 || res.status === 403) {
      $('login-needed').style.display = '';
      return;
    }
    if (!res.ok) {
      $('ranking-page').style.display = '';
      $('ranking-list').innerHTML = '<p class="muted">Não consegui carregar o ranking agora. Tente de novo mais tarde.</p>';
      return;
    }
    var data = await res.json();
    $('ranking-week').textContent = fmtWeek(data.week);
    $('ranking-page').style.display = '';

    var top = Array.isArray(data.top) ? data.top : [];
    var me = data.me || {};

    if (top.length === 0) {
      $('ranking-list').innerHTML =
        '<p style="margin:0;">Ainda sem questões esta semana — seja o primeiro a aparecer aqui!</p>' +
        '<p class="muted" style="margin:8px 0 0;">Responda questões na aba Questões e o seu nome entra no ranking.</p>';
    } else {
      $('ranking-list').innerHTML = top.map(rowHtml).join('');
    }

    var meBox = $('ranking-me');
    var meInTop = top.some(function (r) { return r.isMe; });
    if (me.isAdmin) {
      meBox.innerHTML = '<p class="muted" style="margin:14px 0 0;">Você é o administrador — não entra no ranking dos alunos.</p>';
    } else if (meInTop) {
      meBox.innerHTML = '';
    } else if (me.position) {
      meBox.innerHTML = '<div class="ranking-sep">···</div>' + rowHtml(me);
    } else if (top.length > 0) {
      meBox.innerHTML = '<p style="margin:14px 0 0;">Você ainda não respondeu questões esta semana. ' +
        'Responda a primeira e apareça no ranking!</p>';
    } else {
      meBox.innerHTML = '';
    }
  }

  load();
})();
