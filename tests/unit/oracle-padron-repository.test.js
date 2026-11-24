import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createOraclePadronRepository } from '../../src/db/oracle-padron-repository.js';
import { RosterNoDisponibleError } from '../../src/roster/active-employees-provider.js';
import { assertCumplePuerto } from '../../src/presentismo/ports/index.js';
import { BaseNoDisponibleError } from '../../src/db/errores.js';

// feature 044 (US3, T035) — Padrón (snapshot por período) sobre Oracle con conexión falsa:
// EmployeeCategoryProvider, listado, empleados activos, snapshot de un período, reemplazo y
// caché con TTL (evita una consulta por legajo: ~500 por pantalla).

const driver = { BIND_OUT: 'OUT', DB_TYPE_CLOB: 'CLOB', DB_TYPE_VARCHAR: 'VARCHAR', DB_TYPE_NUMBER: 'NUMBER' };

function poolFalso(snapshots = {}) {
  const llamadas = [];
  return {
    llamadas,
    cantidad: (proc) => llamadas.filter((l) => l.proc === proc).length,
    ejecutar: async (fn) => fn({
      execute: async (sql, binds) => {
        const proc = /(PKG_[A-Z_]+\.[a-z_]+)\(/.exec(sql)[1];
        llamadas.push({ proc, binds });
        if (proc === 'PKG_PADRON.obtener_snapshot') {
          const s = snapshots[binds.p_periodo];
          return { outBinds: s ? { p_resultado: JSON.stringify(s), p_encontrado: 1 } : { p_resultado: null, p_encontrado: 0 } };
        }
        if (proc === 'PKG_PADRON.reemplazar_snapshot') {
          const lista = JSON.parse(binds.p_empleados.val);
          return { outBinds: { p_resultado: JSON.stringify({ generadoEn: '2026-07-01T10:00:00.000Z', cantidad: lista.length }) } };
        }
        return { outBinds: {} };
      },
    }, driver),
  };
}

const SNAP = {
  generadoEn: '2026-07-01T10:00:00.000Z',
  vista: 'RRHH.V_PADRON',
  empleados: [
    { legajo: 20, categoria: 'PROD', nombre: 'Grace Hopper', fechaIngreso: '2015-03-02' },
    { legajo: 10, categoria: 'ADMIN', nombre: 'Ada Lovelace', fechaIngreso: null },
    { legajo: 30, categoria: null, nombre: null, fechaIngreso: 'no-es-fecha' },
  ],
};

const AHORA_JULIO = () => new Date(2026, 6, 15, 9, 0, 0);

test('cumple los puertos EmployeeCategoryProvider y expone getActiveEmployees', () => {
  const repo = createOraclePadronRepository({ pool: poolFalso(), now: AHORA_JULIO });
  assert.ok(assertCumplePuerto('EmployeeCategoryProvider', repo));
  assert.equal(typeof repo.getActiveEmployees, 'function');
});

test('obtenerCategoria y listar usan el snapshot del MES EN CURSO, ordenados por legajo y normalizados', async () => {
  const repo = createOraclePadronRepository({ pool: poolFalso({ 202607: SNAP }), now: AHORA_JULIO });
  assert.deepEqual(await repo.obtenerCategoria(20), { legajo: 20, codigoCategoria: 'PROD' });
  assert.deepEqual(await repo.obtenerCategoria(999), { legajo: 999, codigoCategoria: null });
  assert.deepEqual(await repo.listar(), [
    { legajo: 10, codigoCategoria: 'ADMIN', nombre: 'Ada Lovelace', fechaIngreso: null },
    { legajo: 20, codigoCategoria: 'PROD', nombre: 'Grace Hopper', fechaIngreso: '2015-03-02' },
    { legajo: 30, codigoCategoria: null, nombre: null, fechaIngreso: null }, // fecha inválida → null, sin descartar el legajo
  ]);
});

test('un provider pinchado a un período usa ese, no el mes en curso', async () => {
  const pool = poolFalso({ 202606: { ...SNAP, empleados: [{ legajo: 5, categoria: 'X', nombre: null, fechaIngreso: null }] }, 202607: SNAP });
  const pinchado = createOraclePadronRepository({ pool, now: AHORA_JULIO, periodo: '202606' });
  assert.deepEqual((await pinchado.listar()).map((e) => e.legajo), [5]);
});

test('el período del mes en curso se evalúa en CADA llamada (no queda fijo al arrancar)', async () => {
  let ahora = new Date(2026, 6, 31, 23, 0, 0);
  const pool = poolFalso({ 202607: SNAP, 202608: { ...SNAP, empleados: [{ legajo: 77, categoria: 'N', nombre: null, fechaIngreso: null }] } });
  const repo = createOraclePadronRepository({ pool, now: () => ahora, ttlMs: 0 });
  assert.equal((await repo.listar()).length, 3);
  ahora = new Date(2026, 7, 1, 8, 0, 0);
  assert.deepEqual((await repo.listar()).map((e) => e.legajo), [77]);
});

test('sin snapshot: obtenerCategoria/listar lanzan un error accionable; getActiveEmployees lanza RosterNoDisponibleError', async () => {
  const repo = createOraclePadronRepository({ pool: poolFalso(), now: AHORA_JULIO });
  await assert.rejects(() => repo.listar(), /snapshot del padrón.*202607.*sincronizar-padron/);
  await assert.rejects(() => repo.getActiveEmployees(), (e) => e instanceof RosterNoDisponibleError);
});

test('getActiveEmployees: forma de empleado activo con fecha de ingreso válida o null', async () => {
  const repo = createOraclePadronRepository({ pool: poolFalso({ 202607: SNAP }), now: AHORA_JULIO });
  assert.deepEqual(await repo.getActiveEmployees(), [
    { legajo: 10, activo: true, fechaIngreso: null },
    { legajo: 20, activo: true, fechaIngreso: '2015-03-02' },
    { legajo: 30, activo: true, fechaIngreso: null },
  ]);
});

test('getActiveEmployees: un snapshot sin empleados es RosterNoDisponibleError', async () => {
  const repo = createOraclePadronRepository({ pool: poolFalso({ 202607: { ...SNAP, empleados: [] } }), now: AHORA_JULIO });
  await assert.rejects(() => repo.getActiveEmployees(), (e) => e instanceof RosterNoDisponibleError);
});

test('leerSnapshot(periodo): lista normalizada, o [] si el período no tiene snapshot', async () => {
  const repo = createOraclePadronRepository({ pool: poolFalso({ 202606: SNAP }), now: AHORA_JULIO });
  assert.deepEqual((await repo.leerSnapshot('202606')).map((e) => e.legajo), [10, 20, 30]);
  assert.deepEqual(await repo.leerSnapshot('209901'), []);
  assert.equal(await repo.existeSnapshot('202606'), true);
  assert.equal(await repo.existeSnapshot('209901'), false);
});

test('caché con TTL: 500 consultas por legajo hacen UNA sola llamada a la base', async () => {
  const pool = poolFalso({ 202607: SNAP });
  const repo = createOraclePadronRepository({ pool, now: AHORA_JULIO, ttlMs: 60_000 });
  for (let i = 0; i < 500; i++) await repo.obtenerCategoria(20);
  assert.equal(pool.cantidad('PKG_PADRON.obtener_snapshot'), 1);
});

test('reemplazarSnapshot invalida la caché y devuelve la misma forma que el archivo', async () => {
  const pool = poolFalso({ 202607: SNAP });
  const repo = createOraclePadronRepository({ pool, now: AHORA_JULIO, ttlMs: 60_000 });
  await repo.listar();
  const datos = await repo.guardarSnapshot({
    periodo: '202607',
    empleados: [{ legajo: 1, codigoCategoria: 'A', nombre: ' Ana ', fechaIngreso: '2020-01-01' }, { legajo: 1, codigoCategoria: 'B' }, { legajo: 'x' }],
    vista: 'RRHH.V_PADRON',
  });
  const enviado = JSON.parse(pool.llamadas.find((l) => l.proc === 'PKG_PADRON.reemplazar_snapshot').binds.p_empleados.val);
  assert.deepEqual(enviado, [{ legajo: 1, categoria: 'B', nombre: null, fechaIngreso: null }], 'dedupe por legajo (gana el último) y descarta legajos inválidos');
  assert.equal(datos.vista, 'RRHH.V_PADRON');
  assert.equal(datos.generadoEn, '2026-07-01T10:00:00.000Z');
  assert.deepEqual(datos.empleados, enviado);
  await repo.listar();
  assert.equal(pool.cantidad('PKG_PADRON.obtener_snapshot'), 2, 'tras reemplazar se vuelve a leer de la base');
});

test('un error de la base se propaga', async () => {
  const caida = new BaseNoDisponibleError('conexion');
  const repo = createOraclePadronRepository({ pool: { ejecutar: async () => { throw caida; } }, now: AHORA_JULIO });
  await assert.rejects(() => repo.listar(), (e) => e === caida);
});
