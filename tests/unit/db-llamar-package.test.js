import { test } from 'node:test';
import assert from 'node:assert/strict';
import { llamarPackage } from '../../src/db/llamar-package.js';

// feature 044 — `llamarPackage` arma el bloque PL/SQL de una llamada a un procedimiento de
// un package (entradas CLOB/valores, salidas CLOB/string/number/boolean) y devuelve las
// salidas ya convertidas. Es el único lugar que conoce el formato de binds del driver.

const driver = {
  BIND_OUT: 'OUT', DB_TYPE_CLOB: 'CLOB', DB_TYPE_VARCHAR: 'VARCHAR', DB_TYPE_NUMBER: 'NUMBER',
};

function conexionFalsa(outBinds) {
  const llamadas = [];
  return {
    llamadas,
    async execute(sql, binds) {
      llamadas.push({ sql, binds });
      return { outBinds };
    },
  };
}

test('IN clob + OUT clob: bloque BEGIN con notación nombrada y binds CLOB', async () => {
  const conn = conexionFalsa({ p_resultado: '{"agregadas":1}' });
  const salida = await llamarPackage(conn, driver, {
    procedimiento: 'PKG_FICHADAS.registrar',
    entradas: { p_fichadas: { clob: '[]' } },
    salidas: { p_resultado: 'clob' },
  });
  assert.deepEqual(salida, { p_resultado: '{"agregadas":1}' });
  const [{ sql, binds }] = conn.llamadas;
  assert.equal(sql, 'BEGIN PKG_FICHADAS.registrar(p_fichadas => :p_fichadas, p_resultado => :p_resultado); END;');
  assert.deepEqual(binds.p_fichadas, { val: '[]', type: 'CLOB' });
  assert.deepEqual(binds.p_resultado, { dir: 'OUT', type: 'CLOB' });
});

test('entradas escalares (string, número, null) se bindean tal cual', async () => {
  const conn = conexionFalsa({});
  await llamarPackage(conn, driver, {
    procedimiento: 'PKG_X.y',
    entradas: { p_periodo: '202607', p_legajo: 12, p_otro: null },
    salidas: {},
  });
  const { binds } = conn.llamadas[0];
  assert.equal(binds.p_periodo, '202607');
  assert.equal(binds.p_legajo, 12);
  assert.equal(binds.p_otro, null);
});

test('salida boolean: usa una variable local y devuelve true/false', async () => {
  const conn = conexionFalsa({ p_resultado: '{}', p_encontrado: 1 });
  const salida = await llamarPackage(conn, driver, {
    procedimiento: 'PKG_PRESENTISMO.cargar_calendario',
    entradas: { p_periodo: '202607' },
    salidas: { p_resultado: 'clob', p_encontrado: 'boolean' },
  });
  assert.equal(salida.p_encontrado, true);
  const { sql, binds } = conn.llamadas[0];
  assert.match(sql, /^DECLARE\s+l_p_encontrado BOOLEAN;\s+BEGIN/);
  assert.match(sql, /p_encontrado => l_p_encontrado/);
  assert.match(sql, /:p_encontrado := CASE WHEN l_p_encontrado THEN 1 ELSE 0 END;/);
  assert.deepEqual(binds.p_encontrado, { dir: 'OUT', type: 'NUMBER' });

  const falso = await llamarPackage(conexionFalsa({ p_encontrado: 0 }), driver, {
    procedimiento: 'PKG_X.y', salidas: { p_encontrado: 'boolean' },
  });
  assert.equal(falso.p_encontrado, false);
});

test('una salida LOB se lee con getData() y se libera', async () => {
  let destruido = false;
  const lob = { getData: async () => '{"x":1}', destroy: () => { destruido = true; } };
  const salida = await llamarPackage(conexionFalsa({ p_resultado: lob }), driver, {
    procedimiento: 'PKG_X.y', salidas: { p_resultado: 'clob' },
  });
  assert.equal(salida.p_resultado, '{"x":1}');
  assert.equal(destruido, true);
});

test('salidas nulas y numéricas', async () => {
  const salida = await llamarPackage(conexionFalsa({ p_resultado: null, p_total: 7, p_id: 'pausa-1' }), driver, {
    procedimiento: 'PKG_X.y', salidas: { p_resultado: 'clob', p_total: 'number', p_id: 'string' },
  });
  assert.deepEqual(salida, { p_resultado: null, p_total: 7, p_id: 'pausa-1' });
});

test('rechaza nombres de procedimiento o de parámetro que no sean identificadores SQL', async () => {
  const conn = conexionFalsa({});
  await assert.rejects(() => llamarPackage(conn, driver, { procedimiento: 'PKG_X.y; DROP TABLE t' }), /procedimiento/);
  await assert.rejects(() => llamarPackage(conn, driver, { procedimiento: 'sin_package' }), /procedimiento/);
  await assert.rejects(() => llamarPackage(conn, driver, { procedimiento: 'PKG_X.y', entradas: { 'p_a)': 1 } }), /parámetro/);
  assert.equal(conn.llamadas.length, 0);
});
