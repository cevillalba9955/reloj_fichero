import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createOracleFichadasRepository } from '../../src/db/oracle-fichadas-repository.js';
import { BaseNoDisponibleError, FormaInvalidaError } from '../../src/db/errores.js';

// feature 044 (T020) — Repositorio de fichadas sobre Oracle con una conexión falsa:
// serialización hacia PKG_FICHADAS, conversión a forma de dominio (sin rawHex) y errores.

const driver = { BIND_OUT: 'OUT', DB_TYPE_CLOB: 'CLOB', DB_TYPE_VARCHAR: 'VARCHAR', DB_TYPE_NUMBER: 'NUMBER' };

function poolFalso(responder) {
  const llamadas = [];
  return {
    llamadas,
    ejecutar: async (fn) => fn({
      execute: async (sql, binds) => {
        llamadas.push({ sql, binds });
        return { outBinds: responder(sql, binds) };
      },
    }, driver),
  };
}

const parsed = (extra = {}) => ({
  rawHex: 'AA11', recordTypeConstant: '00000001', anomaly: false, verificationMethodCode: '00000040',
  metodo: 'rostro', fecha: '2026-07-01', hora: '07:00:00', legajo: 7, ...extra,
});

test('registrarPeriodo: manda a PKG_FICHADAS.registrar solo los campos persistentes y devuelve los conteos', async () => {
  const pool = poolFalso(() => ({ p_resultado: '{"agregadas":2,"duplicadas":1,"total":9}' }));
  const repo = createOracleFichadasRepository({ pool });
  const r = await repo.registrarPeriodo({ periodo: '202607', fichadas: [parsed(), parsed({ rawHex: 'BB22', legajo: 8 })] });
  assert.deepEqual(r, { agregadas: 2, duplicadas: 1, total: 9 });

  const { sql, binds } = pool.llamadas[0];
  assert.match(sql, /PKG_FICHADAS\.registrar\(/);
  const enviado = JSON.parse(binds.p_fichadas.val);
  assert.equal(enviado.length, 2);
  assert.deepEqual(Object.keys(enviado[0]).sort(), ['fecha', 'hora', 'legajo', 'metodo', 'periodo', 'rawHex']);
  assert.equal(enviado[0].periodo, '202607');
  assert.equal(enviado[1].rawHex, 'BB22');
});

test('registrarPeriodo conserva fecha/hora nulas (fichada no imputable) y rawHex ausente', async () => {
  const pool = poolFalso(() => ({ p_resultado: '{"agregadas":1,"duplicadas":0,"total":1}' }));
  const repo = createOracleFichadasRepository({ pool });
  await repo.registrarPeriodo({ periodo: '202609', fichadas: [{ legajo: 3, fecha: null, hora: null, metodo: null }] });
  const [f] = JSON.parse(pool.llamadas[0].binds.p_fichadas.val);
  assert.equal(f.fecha, null);
  assert.equal(f.hora, null);
  assert.equal(f.rawHex, null);
});

test('registrarPeriodo con período inválido falla antes de llamar a la base', async () => {
  const pool = poolFalso(() => ({}));
  const repo = createOracleFichadasRepository({ pool });
  await assert.rejects(() => repo.registrarPeriodo({ periodo: '2026-07', fichadas: [] }), (err) => err instanceof FormaInvalidaError);
  assert.equal(pool.llamadas.length, 0);
});

test('un error de la base (BaseNoDisponibleError) se propaga sin cambios', async () => {
  const caido = new BaseNoDisponibleError('conexion');
  const repo = createOracleFichadasRepository({ pool: { ejecutar: async () => { throw caido; } } });
  await assert.rejects(() => repo.registrarPeriodo({ periodo: '202607', fichadas: [parsed()] }), (err) => err === caido);
});

const crudas = [
  { legajo: 7, fecha: '2026-07-01', hora: '07:00:00', metodo: 'rostro', rawHex: 'AA11' },
  { legajo: 7, fecha: '2026-07-01', hora: '07:00:00', metodo: 'rostro', rawHex: 'AA11' }, // duplicada por rawHex
  { legajo: 7, fecha: '2026-07-01', hora: '16:05:30', metodo: 'rostro', rawHex: 'CC33' },
  { legajo: 7, fecha: null, hora: null, metodo: null, rawHex: 'DD44' }, // no imputable
  { legajo: 7, fecha: '2026-08-01', hora: '07:00:00', metodo: 'rostro', rawHex: 'EE55' }, // otro mes (defensa)
  { legajo: 9, fecha: '2026-07-01', hora: '08:00:00', metodo: 'rostro', rawHex: 'FF66' }, // otro legajo
];

test('obtenerFichadasDelMes: convierte a dominio (hora en minutos, id estable, sin rawHex) y deduplica', async () => {
  const pool = poolFalso(() => ({ p_resultado: JSON.stringify(crudas) }));
  const repo = createOracleFichadasRepository({ pool });
  const delMes = await repo.obtenerFichadasDelMes(7, '202607');

  const { binds } = pool.llamadas[0];
  assert.equal(binds.p_periodo, '202607');
  assert.equal(binds.p_legajo, null, 'T103: se trae el período completo y se filtra por legajo en memoria');

  assert.equal(delMes.length, 3, 'dedupe por rawHex, el otro mes y el otro legajo quedan afuera; la no imputable entra');
  assert.deepEqual(delMes[0], { legajo: 7, fecha: '2026-07-01', hora: 420, id: '7-2026-07-01-07:00:00-0' });
  assert.equal(delMes[1].hora, 16 * 60 + 5);
  assert.deepEqual(delMes[2], { legajo: 7, fecha: null, hora: null, id: '7-sf-sh-2' });
  assert.ok(delMes.every((f) => !('rawHex' in f)), 'el dominio nunca recibe rawHex');
});

test('listarPeriodo devuelve las fichadas crudas (con rawHex) para importación y verificación', async () => {
  const pool = poolFalso(() => ({ p_resultado: JSON.stringify(crudas.slice(0, 1)) }));
  const repo = createOracleFichadasRepository({ pool });
  const lista = await repo.listarPeriodo('202607');
  assert.equal(lista[0].rawHex, 'AA11');
  assert.equal(pool.llamadas[0].binds.p_legajo, null);
});

test('una respuesta vacía de la base se interpreta como lista vacía', async () => {
  const pool = poolFalso(() => ({ p_resultado: null }));
  const repo = createOracleFichadasRepository({ pool });
  assert.deepEqual(await repo.obtenerFichadasDelMes(7, '202607'), []);
});
