import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createOracleVacacionesRepository } from '../../src/db/oracle-vacaciones-repository.js';
import { ejecutarEnContexto } from '../../src/db/contexto-solicitud.js';
import { ConflictoConcurrenciaError, BaseNoDisponibleError } from '../../src/db/errores.js';
import { assertCumplePuerto } from '../../src/presentismo/ports/index.js';

// feature 044 (US3, T036) — VacacionesRepository sobre Oracle con conexión falsa: valores por
// defecto sin fila, token optimista por legajo (transportado por el contexto del request),
// asignaciones y reversión solo si estaban vigentes.

const driver = { BIND_OUT: 'OUT', DB_TYPE_CLOB: 'CLOB', DB_TYPE_VARCHAR: 'VARCHAR', DB_TYPE_NUMBER: 'NUMBER' };

function poolFalso(respuestas = {}) {
  const llamadas = [];
  return {
    llamadas,
    ultima: (proc) => [...llamadas].reverse().find((l) => l.proc === proc),
    ejecutar: async (fn) => fn({
      execute: async (sql, binds) => {
        const proc = /(PKG_[A-Z_]+\.[a-z_]+)\(/.exec(sql)[1];
        llamadas.push({ proc, binds });
        const responder = respuestas[proc];
        return { outBinds: responder ? responder(binds) : {} };
      },
    }, driver),
  };
}

const crear = (respuestas) => {
  const pool = poolFalso(respuestas);
  return { pool, repo: createOracleVacacionesRepository({ pool }) };
};

const LEGAJO = { saldo: 14, ultimoIncrementoAplicado: '2025-11-01', movimientos: [{ tipo: 'incremento', dias: 14 }] };

test('cumple el puerto VacacionesRepository', () => {
  assert.ok(assertCumplePuerto('VacacionesRepository', crear().repo));
});

test('cargarLegajo: datos del legajo; sin fila devuelve el valor por defecto', async () => {
  const { repo } = crear({
    'PKG_VACACIONES.cargar_legajo': (b) => (b.p_legajo === 7
      ? { p_resultado: JSON.stringify({ ...LEGAJO, token: 'V1' }), p_encontrado: 1 }
      : { p_resultado: null, p_encontrado: 0 }),
  });
  assert.deepEqual(await repo.cargarLegajo(7), LEGAJO, 'el token no forma parte de los datos del legajo');
  assert.deepEqual(await repo.cargarLegajo(8), { saldo: 0, ultimoIncrementoAplicado: null, movimientos: [] });
});

test('guardarLegajo envía el token de la carga del mismo request (aunque el objeto sea nuevo) y anota el nuevo', async () => {
  const { repo, pool } = crear({
    'PKG_VACACIONES.cargar_legajo': () => ({ p_resultado: JSON.stringify({ ...LEGAJO, token: 'V1' }), p_encontrado: 1 }),
    'PKG_VACACIONES.guardar_legajo': () => ({ p_resultado: JSON.stringify({ token: 'V2' }), p_conflicto: 0 }),
  });
  await ejecutarEnContexto(async () => {
    const datos = await repo.cargarLegajo(7);
    await repo.guardarLegajo(7, { saldo: 10, ultimoIncrementoAplicado: '2025-11-01', movimientos: datos.movimientos });
    const g1 = pool.ultima('PKG_VACACIONES.guardar_legajo').binds;
    assert.equal(g1.p_esperado_token, 'V1');
    assert.equal(g1.p_legajo, 7);
    assert.deepEqual(JSON.parse(g1.p_datos.val), { saldo: 10, ultimoIncrementoAplicado: '2025-11-01', movimientos: LEGAJO.movimientos });
    await repo.guardarLegajo(7, { ...datos, saldo: 5 });
    assert.equal(pool.ultima('PKG_VACACIONES.guardar_legajo').binds.p_esperado_token, 'V2');
  });
});

test('legajo sin fila previa: se guarda sin token (alta)', async () => {
  const { repo, pool } = crear({
    'PKG_VACACIONES.cargar_legajo': () => ({ p_resultado: null, p_encontrado: 0 }),
    'PKG_VACACIONES.guardar_legajo': () => ({ p_resultado: JSON.stringify({ token: 'A1' }), p_conflicto: 0 }),
  });
  await ejecutarEnContexto(async () => {
    await repo.cargarLegajo(9);
    await repo.guardarLegajo(9, { saldo: 14, ultimoIncrementoAplicado: null, movimientos: [] });
    assert.equal(pool.ultima('PKG_VACACIONES.guardar_legajo').binds.p_esperado_token, null);
  });
});

test('conflicto del package → ConflictoConcurrenciaError', async () => {
  const { repo } = crear({
    'PKG_VACACIONES.cargar_legajo': () => ({ p_resultado: JSON.stringify({ ...LEGAJO, token: 'VIEJO' }), p_encontrado: 1 }),
    'PKG_VACACIONES.guardar_legajo': () => ({ p_resultado: null, p_conflicto: 1 }),
  });
  await ejecutarEnContexto(async () => {
    const datos = await repo.cargarLegajo(7);
    await assert.rejects(() => repo.guardarLegajo(7, datos), (e) => e instanceof ConflictoConcurrenciaError);
  });
});

test('asignaciones: guardar (upsert), cargar, listar con y sin legajo', async () => {
  const A = { id: 'a-1', legajo: 7, vigente: true, fechaInicio: '2026-07-01' };
  const { repo, pool } = crear({
    'PKG_VACACIONES.cargar_asignacion': (b) => (b.p_id === 'a-1' ? { p_resultado: JSON.stringify(A), p_encontrado: 1 } : { p_resultado: null, p_encontrado: 0 }),
    'PKG_VACACIONES.listar_asignaciones': () => ({ p_resultado: JSON.stringify([A]) }),
  });
  await repo.guardarAsignacion(A);
  assert.deepEqual(JSON.parse(pool.ultima('PKG_VACACIONES.guardar_asignacion').binds.p_asignacion.val), A);
  assert.deepEqual(await repo.cargarAsignacion('a-1'), A);
  assert.equal(await repo.cargarAsignacion('no-existe'), null);
  assert.deepEqual(await repo.listarAsignaciones(), [A]);
  assert.equal(pool.ultima('PKG_VACACIONES.listar_asignaciones').binds.p_legajo, null);
  await repo.listarAsignaciones(7);
  assert.equal(pool.ultima('PKG_VACACIONES.listar_asignaciones').binds.p_legajo, 7);
});

test('revertirAsignacion: devuelve la asignación revertida o null si no existe o ya no estaba vigente', async () => {
  const { repo, pool } = crear({
    'PKG_VACACIONES.revertir_asignacion': (b) => (b.p_id === 'a-1'
      ? { p_resultado: JSON.stringify({ id: 'a-1', vigente: false, reversion: { autor: 'b' } }) }
      : { p_resultado: null }),
  });
  const r = await repo.revertirAsignacion('a-1', { autor: 'b', fechaHora: '2026-07-02T00:00:00.000Z' });
  assert.equal(r.vigente, false);
  assert.deepEqual(JSON.parse(pool.ultima('PKG_VACACIONES.revertir_asignacion').binds.p_reversion.val), { autor: 'b', fechaHora: '2026-07-02T00:00:00.000Z' });
  assert.equal(await repo.revertirAsignacion('a-2', { autor: null, fechaHora: 'x' }), null);
});

test('un error de la base se propaga', async () => {
  const caida = new BaseNoDisponibleError('conexion');
  const repo = createOracleVacacionesRepository({ pool: { ejecutar: async () => { throw caida; } } });
  await assert.rejects(() => repo.cargarLegajo(1), (e) => e === caida);
});
