import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  BaseNoDisponibleError,
  FormaInvalidaError,
  ConflictoConcurrenciaError,
  TokenRequeridoError,
  IntegridadError,
  traducirErrorOracle,
} from '../../src/db/errores.js';

// feature 044 (T010) — traducirErrorOracle: códigos -20x01..-20x04 de los packages
// y errores de conexión/driver → errores tipados (contracts/repositorios-js.md).
// Los mensajes de conexión NUNCA incluyen usuario, contraseña ni cadena de conexión.

const ora = (num, msg, extra = {}) => Object.assign(new Error(`ORA-${String(num).padStart(5, '0')}: ${msg}`), { errorNum: num, ...extra });
const json = (o) => JSON.stringify(o);

test('-20x01 (forma) → FormaInvalidaError con campo y mensaje del JSON', () => {
  for (const num of [20101, 20111, 20121, 20131, 20141]) {
    const err = traducirErrorOracle(ora(num, json({ error: 'forma', campo: 'periodo', mensaje: 'periodo inválido' })));
    assert.ok(err instanceof FormaInvalidaError, `ORA-${num}`);
    assert.equal(err.campo, 'periodo');
    assert.equal(err.message, 'periodo inválido');
    assert.equal(err.status, 400);
  }
});

test('-20x02 (conflicto de token) → ConflictoConcurrenciaError (409)', () => {
  for (const num of [20102, 20132, 20142]) {
    const err = traducirErrorOracle(ora(num, json({ error: 'conflicto', mensaje: 'modificado' })));
    assert.ok(err instanceof ConflictoConcurrenciaError, `ORA-${num}`);
    assert.equal(err.status, 409);
    assert.equal(err.codigo, 'CONFLICTO_CONCURRENCIA');
  }
});

test('-20x03 (falta token) → TokenRequeridoError (412)', () => {
  for (const num of [20103, 20133, 20143]) {
    const err = traducirErrorOracle(ora(num, json({ error: 'token', mensaje: 'falta token' })));
    assert.ok(err instanceof TokenRequeridoError, `ORA-${num}`);
    assert.equal(err.status, 412);
    assert.equal(err.codigo, 'TOKEN_REQUERIDO');
  }
});

test('-20x04 y ORA-00001/02291/02292 → IntegridadError (409)', () => {
  for (const num of [20104, 20114, 20124, 20134, 1, 2291, 2292]) {
    const err = traducirErrorOracle(ora(num, json({ error: 'integridad', mensaje: 'viola integridad' })));
    assert.ok(err instanceof IntegridadError, `ORA-${num}`);
    assert.equal(err.status, 409);
  }
});

test('el JSON de SQLERRM malformado no rompe: usa el texto sin el prefijo ORA-', () => {
  const err = traducirErrorOracle(ora(20101, 'no es json {'));
  assert.ok(err instanceof FormaInvalidaError);
  assert.equal(err.message, 'no es json {');
});

test('errores de conexión → BaseNoDisponibleError categoría "conexion" (503)', () => {
  const casos = [
    ora(12541, 'TNS:no listener'),
    ora(12514, 'TNS:listener does not currently know of service'),
    ora(3113, 'end-of-file on communication channel'),
    ora(12170, 'TNS:Connect timeout occurred'),
    Object.assign(new Error('NJS-503: connection to host failed'), { code: 'NJS-503' }),
    Object.assign(new Error('connect ECONNREFUSED 127.0.0.1:1522'), { code: 'ECONNREFUSED' }),
  ];
  for (const e of casos) {
    const err = traducirErrorOracle(e);
    assert.ok(err instanceof BaseNoDisponibleError, e.message);
    assert.equal(err.categoria, 'conexion');
    assert.equal(err.status, 503);
    assert.equal(err.codigo, 'BASE_NO_DISPONIBLE');
  }
});

test('credenciales rechazadas → categoría "autenticacion"', () => {
  const err = traducirErrorOracle(ora(1017, 'invalid credential or not authorized; logon denied'));
  assert.ok(err instanceof BaseNoDisponibleError);
  assert.equal(err.categoria, 'autenticacion');
});

test('call timeout del driver → categoría "timeout"', () => {
  const err = traducirErrorOracle(Object.assign(new Error('DPI-1067: call timeout of 10000 ms exceeded with ORA-03156'), { code: 'DPI-1067' }));
  assert.ok(err instanceof BaseNoDisponibleError);
  assert.equal(err.categoria, 'timeout');
});

test('el mensaje de BaseNoDisponibleError nunca incluye usuario, contraseña ni cadena de conexión', () => {
  const sucio = ora(1017, 'invalid credential for user db_empleados/secreto-xyz@oracle.local:1522/FREEPDB1');
  const err = traducirErrorOracle(sucio);
  for (const prohibido of ['db_empleados', 'secreto-xyz', 'oracle.local', '1522', 'FREEPDB1']) {
    assert.ok(!err.message.includes(prohibido), `no debe contener "${prohibido}": ${err.message}`);
  }
  assert.match(err.message, /autenticacion/);
});

test('un error desconocido se devuelve tal cual (misma instancia)', () => {
  const original = new TypeError('otra cosa');
  assert.equal(traducirErrorOracle(original), original);
});

test('un error ya tipado se devuelve sin tocarlo', () => {
  const ya = new ConflictoConcurrenciaError('x');
  assert.equal(traducirErrorOracle(ya), ya);
});
