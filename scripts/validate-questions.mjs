#!/usr/bin/env node
/**
 * Rumo à Farda — validador do banco de questões.
 *
 * Uso: node scripts/validate-questions.mjs [arquivo]
 * Padrão: data/questions.json (caminho relativo ao repo).
 *
 * Confere:
 *  - JSON válido, sendo um array de questões;
 *  - ids únicos;
 *  - type "multipla" com exatamente 5 opções, ou "certo_errado" com
 *    exatamente ["Certo", "Errado"];
 *  - answer dentro do intervalo (índice válido de options);
 *  - sem enunciados duplicados (após normalizar espaços e caixa);
 *  - subject e topic não vazios;
 *  - options não vazias e explanation/source como texto (podem ser vazios).
 *
 * Imprime a contagem por matéria e por tópico. Sai com código 1 se algo
 * falhar (para travar o deploy/merge com conteúdo inválido).
 */
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const fileArg = process.argv[2] || 'data/questions.json';
const filePath = path.isAbsolute(fileArg)
  ? fileArg
  : path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', fileArg);

const errors = [];
const fail = (msg) => errors.push(msg);

function normalizeStatement(s) {
  return String(s).replace(/\s+/g, ' ').trim().toLowerCase();
}

let raw;
try {
  raw = readFileSync(filePath, 'utf8');
} catch (err) {
  console.error(`✗ Não consegui ler o arquivo: ${filePath} (${err.code || err.message})`);
  process.exit(1);
}

let questions;
try {
  questions = JSON.parse(raw);
} catch (err) {
  console.error(`✗ JSON inválido em ${filePath}: ${err.message}`);
  process.exit(1);
}

if (!Array.isArray(questions)) {
  console.error('✗ O arquivo precisa conter um array de questões.');
  process.exit(1);
}

const seenIds = new Set();
const seenStatements = new Map(); // enunciado normalizado -> id da primeira questão
const bySubject = new Map(); // subject -> { total, topics: Map }

questions.forEach((q, i) => {
  const where = `questão #${i + 1} (id=${q && q.id ? q.id : '?'})`;

  if (!q || typeof q !== 'object' || Array.isArray(q)) {
    fail(`${where}: não é um objeto válido.`);
    return;
  }

  // id único e não vazio
  if (typeof q.id !== 'string' || !q.id.trim()) {
    fail(`${where}: id vazio ou ausente.`);
  } else if (seenIds.has(q.id)) {
    fail(`${where}: id duplicado "${q.id}".`);
  } else {
    seenIds.add(q.id);
  }

  // subject e topic não vazios
  if (typeof q.subject !== 'string' || !q.subject.trim()) {
    fail(`${where}: subject vazio ou ausente.`);
  }
  if (typeof q.topic !== 'string' || !q.topic.trim()) {
    fail(`${where}: topic vazio ou ausente.`);
  }

  // type + options
  if (q.type === 'multipla') {
    if (!Array.isArray(q.options) || q.options.length !== 5) {
      fail(`${where}: type "multipla" precisa de exatamente 5 opções.`);
    }
  } else if (q.type === 'certo_errado') {
    if (!Array.isArray(q.options) || q.options.length !== 2 || q.options[0] !== 'Certo' || q.options[1] !== 'Errado') {
      fail(`${where}: type "certo_errado" precisa de options ["Certo", "Errado"].`);
    }
  } else {
    fail(`${where}: type inválido "${q.type}" (use "multipla" ou "certo_errado").`);
  }

  // opções não vazias
  if (Array.isArray(q.options)) {
    q.options.forEach((opt, j) => {
      if (typeof opt !== 'string' || !opt.trim()) {
        fail(`${where}: opção ${j + 1} vazia.`);
      }
    });
  }

  // answer dentro do intervalo
  if (!Number.isInteger(q.answer)) {
    fail(`${where}: answer precisa ser um número inteiro.`);
  } else if (Array.isArray(q.options) && (q.answer < 0 || q.answer >= q.options.length)) {
    fail(`${where}: answer ${q.answer} fora do intervalo (0 a ${q.options.length - 1}).`);
  }

  // enunciado duplicado (após normalizar espaços e caixa)
  if (typeof q.statement !== 'string' || !q.statement.trim()) {
    fail(`${where}: statement vazio ou ausente.`);
  } else {
    const key = normalizeStatement(q.statement);
    if (seenStatements.has(key)) {
      fail(`${where}: enunciado duplicado (igual ao da questão ${seenStatements.get(key)}).`);
    } else {
      seenStatements.set(key, q.id);
    }
  }

  // explanation e source, se presentes, precisam ser texto
  for (const field of ['explanation', 'source']) {
    if (q[field] !== undefined && typeof q[field] !== 'string') {
      fail(`${where}: ${field} precisa ser texto.`);
    }
  }

  // contagem (só conta questões com subject/topic válidos)
  if (typeof q.subject === 'string' && q.subject.trim() && typeof q.topic === 'string' && q.topic.trim()) {
    if (!bySubject.has(q.subject)) bySubject.set(q.subject, { total: 0, topics: new Map() });
    const entry = bySubject.get(q.subject);
    entry.total += 1;
    entry.topics.set(q.topic, (entry.topics.get(q.topic) || 0) + 1);
  }
});

console.log(`\nArquivo: ${filePath}`);
console.log(`Total de questões: ${questions.length}`);
console.log('\nPor matéria:');
if (bySubject.size === 0) {
  console.log('  (nenhuma questão com matéria válida)');
} else {
  for (const [subject, entry] of [...bySubject.entries()].sort((a, b) => a[0].localeCompare(b[0], 'pt-BR'))) {
    console.log(`  ${subject}: ${entry.total}`);
    for (const [topic, count] of [...entry.topics.entries()].sort((a, b) => a[0].localeCompare(b[0], 'pt-BR'))) {
      console.log(`    - ${topic}: ${count}`);
    }
  }
}

if (errors.length > 0) {
  console.error(`\n✗ ${errors.length} problema(s) encontrado(s):`);
  errors.forEach((e) => console.error(`  - ${e}`));
  process.exit(1);
}

console.log('\n✓ Validação OK — nenhuma questão com problema.');
process.exit(0);
