import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { generarCalendario } from '../../src/presentismo/domain/calendario-mes.js';
import { omitirSinBase, prepararBase, levantarApp, cerrarBasePruebas, persistenciaPruebas } from '../helpers/base-pruebas.js';

// feature 044 (US6): corre contra la base de pruebas (npm run test:db); sin base se saltea.

const ESQUEMA = new Set([1, 2, 3, 4, 5]);
let app;
let base;

before(async () => {
  if (omitirSinBase) return;
  const p = await prepararBase();
  await p.repo.guardarCalendario(generarCalendario('202607', ESQUEMA));
  app = await levantarApp();
  base = app.base;
});

after(async () => {
  if (omitirSinBase) return;
  await app?.cerrar();
  await cerrarBasePruebas();
});

async function post(periodo, payload) {
  return fetch(`${base}/api/calendarios/${periodo}/reclasificar`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(payload),
  });
}

test('POST reclasificar persiste y el GET refleja la nueva clasificación', { skip: omitirSinBase }, async () => {
  const res = await post('202607', { fecha: '2026-07-06', clasificacion: 'Feriado', autor: 'ui:test' });
  assert.equal(res.status, 200);
  const v = await res.json();
  const dia = v.dias.find((d) => d.fecha === '2026-07-06');
  assert.equal(dia.clasificacion, 'Feriado');
  assert.equal(dia.resaltado, 'feriado');

  // El GET posterior también lo refleja.
  const res2 = await fetch(`${base}/api/calendarios/202607`);
  const v2 = await res2.json();
  assert.equal(v2.dias.find((d) => d.fecha === '2026-07-06').clasificacion, 'Feriado');

  // Persistido en la base con reclasificadoManual: true.
  const calendario = await persistenciaPruebas().repo.cargarCalendario('202607');
  const persistido = calendario.dias.find((d) => d.fecha === '2026-07-06');
  assert.equal(persistido.clasificacion, 'Feriado');
  assert.equal(persistido.reclasificadoManual, true);
});

test('POST sobre un período sin calendario → 404', { skip: omitirSinBase }, async () => {
  const res = await post('209912', { fecha: '2099-12-01', clasificacion: 'Feriado' });
  assert.equal(res.status, 404);
  assert.equal((await res.json()).error.codigo, 'CALENDARIO_NO_GENERADO');
});

test('POST con clasificación inválida → 400', { skip: omitirSinBase }, async () => {
  const res = await post('202607', { fecha: '2026-07-07', clasificacion: 'Vacaciones' });
  assert.equal(res.status, 400);
  assert.equal((await res.json()).error.codigo, 'RECLASIFICACION_INVALIDA');
});

test('POST con fecha fuera del mes → 400', { skip: omitirSinBase }, async () => {
  const res = await post('202607', { fecha: '2026-08-01', clasificacion: 'Feriado' });
  assert.equal(res.status, 400);
  assert.equal((await res.json()).error.codigo, 'RECLASIFICACION_INVALIDA');
});
