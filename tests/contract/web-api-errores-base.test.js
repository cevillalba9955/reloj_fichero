import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { createRouter, ApiError } from '../../src/web/api/router.js';
import { crearPool } from '../../src/db/pool.js';
import { ConflictoConcurrenciaError, TokenRequeridoError, IntegridadError } from '../../src/db/errores.js';

// feature 044 (US3, T040, FR-008/FR-009) — El router traduce los errores de la base a HTTP:
// 503 BASE_NO_DISPONIBLE (mensaje claro, sin credenciales), 409 CONFLICTO_CONCURRENCIA,
// 412 TOKEN_REQUERIDO, 409 INTEGRIDAD. Y lo hace AUNQUE un handler haya envuelto el error en otro
// (p. ej. 400 CORRECCION_INVALIDA): el pool registra el error en el contexto del request.

const MENSAJE_503 = 'No se puede conectar con la base de datos. Reintentá en unos minutos.';
const ora = (num, msg) => Object.assign(new Error(`ORA-${String(num).padStart(5, '0')}: ${msg}`), { errorNum: num });

function poolQueFalla(error) {
  const driver = { createPool: async () => ({ getConnection: async () => { throw error; }, close: async () => {} }) };
  return crearPool({
    config: { user: 'db_empleados', password: 'secreto-xyz', connectString: 'oracle.local:1522/FREEPDB1', poolMin: 1, poolMax: 2, callTimeoutMs: 1000 },
    cargarDriver: async () => driver,
  });
}

const router = createRouter();
const poolCaido = poolQueFalla(ora(1017, 'invalid credential db_empleados/secreto-xyz@oracle.local:1522/FREEPDB1'));

router.add('GET', '/api/directo-503', async () => { await poolCaido.ejecutar(async () => 1); return { body: {} }; });
router.add('GET', '/api/envuelto', async () => {
  try {
    await poolCaido.ejecutar(async () => 1);
  } catch (err) {
    throw new ApiError(400, 'CORRECCION_INVALIDA', err.message); // como hacen los handlers reales
  }
  return { body: {} };
});
router.add('GET', '/api/tragado', async () => {
  try {
    await poolCaido.ejecutar(async () => 1);
  } catch {
    // mejor esfuerzo: el handler sigue sin la base (p. ej. nombres de empleados)
  }
  return { body: { ok: true } };
});
router.add('GET', '/api/conflicto', async () => { throw new ConflictoConcurrenciaError('El calendario fue modificado por otro usuario'); });
router.add('GET', '/api/token', async () => { throw new TokenRequeridoError('Falta el token de concurrencia'); });
router.add('GET', '/api/integridad', async () => { throw new IntegridadError('Ya existe un registro vigente'); });
router.add('GET', '/api/api-error', async () => { throw new ApiError(404, 'NO_EXISTE', 'no existe'); });
router.add('GET', '/api/generico', async () => { throw new Error('algo inesperado'); });
router.add('GET', '/api/ok', async () => ({ body: { ok: true } }));

const servidor = createServer((req, res) => { router.handle(req, res); });
await new Promise((resolve) => servidor.listen(0, '127.0.0.1', resolve));
const base = `http://127.0.0.1:${servidor.address().port}`;
after(() => servidor.close());

const pedir = async (ruta) => {
  const res = await fetch(`${base}${ruta}`);
  return [res.status, await res.json()];
};

test('la base caída → 503 BASE_NO_DISPONIBLE con mensaje claro y sin credenciales', async () => {
  const [status, body] = await pedir('/api/directo-503');
  assert.equal(status, 503);
  assert.deepEqual(body, { error: { codigo: 'BASE_NO_DISPONIBLE', mensaje: MENSAJE_503 } });
  const texto = JSON.stringify(body);
  for (const prohibido of ['secreto-xyz', 'db_empleados', 'oracle.local', 'FREEPDB1']) {
    assert.ok(!texto.includes(prohibido), `no debe filtrar "${prohibido}"`);
  }
});

test('un handler que envuelve el error de base en un 400 igual responde 503', async () => {
  const [status, body] = await pedir('/api/envuelto');
  assert.equal(status, 503);
  assert.equal(body.error.codigo, 'BASE_NO_DISPONIBLE');
});

test('si el handler traga el error de base y termina bien, la respuesta sigue siendo 200', async () => {
  const [status, body] = await pedir('/api/tragado');
  assert.equal(status, 200);
  assert.deepEqual(body, { ok: true });
});

test('conflicto de concurrencia → 409 CONFLICTO_CONCURRENCIA (conserva el mensaje)', async () => {
  const [status, body] = await pedir('/api/conflicto');
  assert.equal(status, 409);
  assert.deepEqual(body, { error: { codigo: 'CONFLICTO_CONCURRENCIA', mensaje: 'El calendario fue modificado por otro usuario' } });
});

test('falta de token → 412 TOKEN_REQUERIDO', async () => {
  const [status, body] = await pedir('/api/token');
  assert.equal(status, 412);
  assert.equal(body.error.codigo, 'TOKEN_REQUERIDO');
});

test('violación de integridad → 409 INTEGRIDAD', async () => {
  const [status, body] = await pedir('/api/integridad');
  assert.equal(status, 409);
  assert.equal(body.error.codigo, 'INTEGRIDAD');
});

test('los errores propios del handler no cambian: ApiError y errores genéricos', async () => {
  assert.deepEqual(await pedir('/api/api-error'), [404, { error: { codigo: 'NO_EXISTE', mensaje: 'no existe' } }]);
  const [status, body] = await pedir('/api/generico');
  assert.equal(status, 500);
  assert.equal(body.error.codigo, 'ERROR_INTERNO');
});

test('requests concurrentes: el error de base de uno no contamina al otro', async () => {
  const resultados = await Promise.all([pedir('/api/directo-503'), pedir('/api/ok'), pedir('/api/envuelto'), pedir('/api/ok')]);
  assert.deepEqual(resultados.map(([status]) => status), [503, 200, 503, 200]);
});
