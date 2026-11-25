import { test } from 'node:test';
import assert from 'node:assert/strict';
import { diferencias } from '../../scripts/comparar-resultados.js';

// feature 044 (US2, T090) — Comparador de resultados archivo ↔ Oracle: diferencias por ruta JSON.

test('iguales → sin diferencias (null y ausente se consideran iguales)', () => {
  assert.deepEqual(diferencias({ a: 1, b: [1, { c: 'x' }], d: null }, { a: 1, b: [1, { c: 'x' }] }), []);
});

test('marca la ruta exacta de cada diferencia', () => {
  const d = diferencias({ filas: [{ legajo: 7, dias: 10 }] }, { filas: [{ legajo: 7, dias: 9 }] });
  assert.deepEqual(d, [{ ruta: '$.filas[0].dias', archivo: 10, oracle: 9 }]);
});

test('largo distinto de un array', () => {
  const d = diferencias([1, 2, 3], [1, 2]);
  assert.deepEqual(d[0], { ruta: '$.length', archivo: 3, oracle: 2 });
});

test('corta en `max` diferencias', () => {
  const a = Array.from({ length: 20 }, (_, i) => i);
  const b = a.map((x) => x + 1);
  assert.equal(diferencias(a, b, { max: 3 }).length, 3);
});

test('un error igual en ambos lados no es diferencia; distinto sí', () => {
  assert.deepEqual(diferencias({ error: 'sin calendario' }, { error: 'sin calendario' }), []);
  assert.equal(diferencias({ error: 'x' }, { filas: [] }).length, 2);
});
