import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readDbEmpleadosConfig, ConfiguracionDbEmpleadosInvalidaError } from '../../src/db/config-empleados.js';

// feature 044 (T008) — Lectura y validación fail-fast de DB_EMPLEADOS_* desde el
// entorno (contracts/env.md). El error enumera las variables por NOMBRE y nunca
// expone ningún valor (Principio V).

const OK = {
  DB_EMPLEADOS_USER: 'db_empleados',
  DB_EMPLEADOS_PASSWORD: 'secreto-xyz-123',
  DB_EMPLEADOS_CONNECT_STRING: 'oracle.local:1522/FREEPDB1',
};

test('config válida con los defaults de pool y timeout', () => {
  const c = readDbEmpleadosConfig(OK);
  assert.equal(c.user, 'db_empleados');
  assert.equal(c.password, 'secreto-xyz-123');
  assert.equal(c.connectString, 'oracle.local:1522/FREEPDB1');
  assert.equal(c.poolMin, 1);
  assert.equal(c.poolMax, 4);
  assert.equal(c.callTimeoutMs, 10000);
});

test('acepta pool y timeout explícitos', () => {
  const c = readDbEmpleadosConfig({
    ...OK,
    DB_EMPLEADOS_POOL_MIN: '2',
    DB_EMPLEADOS_POOL_MAX: '8',
    DB_EMPLEADOS_CALL_TIMEOUT_MS: '2500',
  });
  assert.deepEqual([c.poolMin, c.poolMax, c.callTimeoutMs], [2, 8, 2500]);
});

test('variables vacías de pool/timeout caen al default', () => {
  const c = readDbEmpleadosConfig({ ...OK, DB_EMPLEADOS_POOL_MIN: '', DB_EMPLEADOS_POOL_MAX: '  ', DB_EMPLEADOS_CALL_TIMEOUT_MS: '' });
  assert.deepEqual([c.poolMin, c.poolMax, c.callTimeoutMs], [1, 4, 10000]);
});

test('faltantes: el error nombra TODAS las variables y no expone valores', () => {
  assert.throws(
    () => readDbEmpleadosConfig({ DB_EMPLEADOS_USER: 'db_empleados' }),
    (err) => {
      assert.ok(err instanceof ConfiguracionDbEmpleadosInvalidaError);
      assert.match(err.message, /DB_EMPLEADOS_PASSWORD/);
      assert.match(err.message, /DB_EMPLEADOS_CONNECT_STRING/);
      // El usuario ('db_empleados', en minúsculas) sí estaba definido: no debe aparecer su valor.
      assert.ok(!err.message.includes('db_empleados'));
      return true;
    },
  );
});

test('inválidas: pool/timeout no numéricos, no positivos o poolMax < poolMin', () => {
  const casos = [
    [{ DB_EMPLEADOS_POOL_MIN: 'abc' }, /DB_EMPLEADOS_POOL_MIN/],
    [{ DB_EMPLEADOS_POOL_MAX: '0' }, /DB_EMPLEADOS_POOL_MAX/],
    [{ DB_EMPLEADOS_CALL_TIMEOUT_MS: '0' }, /DB_EMPLEADOS_CALL_TIMEOUT_MS/],
    [{ DB_EMPLEADOS_CALL_TIMEOUT_MS: '-5' }, /DB_EMPLEADOS_CALL_TIMEOUT_MS/],
    [{ DB_EMPLEADOS_POOL_MIN: '5', DB_EMPLEADOS_POOL_MAX: '2' }, /DB_EMPLEADOS_POOL_MAX/],
  ];
  for (const [extra, patron] of casos) {
    assert.throws(() => readDbEmpleadosConfig({ ...OK, ...extra }), (err) => {
      assert.ok(err instanceof ConfiguracionDbEmpleadosInvalidaError);
      assert.match(err.message, patron);
      return true;
    });
  }
});

test('el mensaje de error jamás contiene la contraseña ni la cadena de conexión', () => {
  assert.throws(
    () => readDbEmpleadosConfig({ ...OK, DB_EMPLEADOS_POOL_MAX: 'x' }),
    (err) => {
      assert.ok(!err.message.includes(OK.DB_EMPLEADOS_PASSWORD));
      assert.ok(!err.message.includes(OK.DB_EMPLEADOS_CONNECT_STRING));
      assert.ok(!err.message.includes(OK.DB_EMPLEADOS_USER));
      return true;
    },
  );
});
