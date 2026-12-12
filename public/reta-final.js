// Reta final — página própria no menu ☰.
// Lê /api/reta-final: sem data da prova definida (edital ainda não saiu)
// mostra o modo de espera; com data, a contagem regressiva, a fase atual
// da preparação e o plano da fase. As fases depois da prova escrita são
// as do Edital 01/2023, com a ressalva de que o edital de 2027 pode mudar.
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
  var WEEKDAYS = ['domingo', 'segunda-feira', 'terça-feira', 'quarta-feira',
    'quinta-feira', 'sexta-feira', 'sábado'];

  // Mesmas fases do servidor (server.js RETA_FINAL_PHASES), com a faixa de
  // dias de cada uma para a lista explicativa.
  var PHASES = [
    { key: 'conteudo', range: 'Mais de 60 dias', title: 'Fase de conteúdo',
      plan: 'Termine os tópicos na Missão de hoje, um dia de cada vez, e mantenha a sua meta de questões da semana.' },
    { key: 'revisao', range: 'De 31 a 60 dias', title: 'Fase de revisão e simulados',
      plan: 'Um simulado por semana, no ritmo da prova, e reforço nas matérias mais fracas do seu Desempenho.' },
    { key: 'reta-final', range: 'De 8 a 30 dias', title: 'Reta final',
      plan: 'Questões todos os dias, caderno de erros aberto e flashcards para fixar o que mais cai.' },
    { key: 'semana', range: 'Últimos 7 dias', title: 'Semana da prova',
      plan: 'Revisão leve: só o caderno de erros e os flashcards. Durma bem e chegue descansado no dia da prova.' },
  ];

  function fmtDate(dateStr) {
    var p = dateStr.split('-').map(Number);
    var d = new Date(Date.UTC(p[0], p[1] - 1, p[2], 12));
    return WEEKDAYS[d.getUTCDay()] + ', ' + p[2] + ' de ' + MONTHS[p[1] - 1] + ' de ' + p[0];
  }

  function daysText(daysLeft) {
    if (daysLeft > 1) return 'Faltam ' + daysLeft + ' dias pra prova';
    if (daysLeft === 1) return 'Falta 1 dia pra prova';
    if (daysLeft === 0) return 'É hoje. Boa prova!';
    return 'Prova encerrada';
  }

  function renderPhases(currentKey) {
    $('reta-phases').innerHTML = PHASES.map(function (p) {
      var current = p.key === currentKey;
      return '<div class="reta-phase' + (current ? ' reta-phase-current' : '') + '">' +
        '<p class="reta-phase-head"><strong>' + escapeHtml(p.title) + '</strong> ' +
        '<span class="badge' + (current ? ' gold' : '') + '">' + escapeHtml(p.range) + '</span>' +
        (current ? ' <span class="badge gold">Você está aqui</span>' : '') + '</p>' +
        '<p class="muted" style="margin:4px 0 0;">' + escapeHtml(p.plan) + '</p>' +
        '</div>';
    }).join('');
  }

  async function load() {
    var res;
    try {
      res = await fetch('/api/reta-final');
    } catch (e) {
      $('login-needed').style.display = '';
      return;
    }
    if (res.status === 401 || res.status === 403) {
      $('login-needed').style.display = '';
      return;
    }
    if (!res.ok) {
      $('reta-page').style.display = '';
      $('reta-phases').innerHTML = '<p class="muted">Não consegui carregar a reta final agora. Tente de novo mais tarde.</p>';
      return;
    }
    var data = await res.json();
    $('reta-page').style.display = '';

    if (data.standby || !data.examDate) {
      $('reta-standby').style.display = '';
      renderPhases(null);
      return;
    }

    $('reta-countdown').style.display = '';
    $('reta-days').textContent = daysText(data.daysLeft);
    $('reta-date').textContent = 'Prova: ' + fmtDate(data.examDate) + '.';
    if (data.phase) {
      $('reta-phase-seal').textContent = data.phase.title;
      $('reta-phase-title').textContent = data.phase.title;
      $('reta-phase-plan').textContent = data.phase.plan;
      renderPhases(data.phase.key);
    } else {
      renderPhases(null);
    }
  }

  load();
})();
