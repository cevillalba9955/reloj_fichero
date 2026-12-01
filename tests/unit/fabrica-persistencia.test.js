import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { crearPersistencia } from '../../src/db/fabrica-persistencia.js';
import { ConfiguracionDbEmpleadosInvalidaError } from '../../src/db/config-empleados.js';
import { assertCumplePuerto } from '../../src/presentismo/ports/index.js';

// feature 044 (T016) — Fábrica de persistencia: PRESENTISMO_PERSISTENCIA=archivo|oracle
// (TRANSITORIA, se elimina en US6). Por defecto `archivo`.

function conDirTemporal(fn) {
  const dir = mkdtempSync(join(tmpdir(), 'fabrica-persistencia-'));
  return Promise.resolve(fn(dir)).finally(() => rmSync(dir, { recursive: true, force: true }));
}

test('sin la variable → archivo, con todos los puertos del dominio', () =>
  conDirTemporal((dir) => {
    const p = crearPersistencia({ env: { PRESENTISMO_REPO_DIR: dir } });
    assert.ok(assertCumplePuerto('PresentismoRepository', p.repo));
    assert.ok(assertCumplePuerto('VacacionesRepository', p.vacacionesRepo));
    assert.ok(assertCumplePuerto('FichadasProvider', p.fichadasProvider));
    assert.ok(assertCumplePuerto('EmployeeCategoryProvider', p.categoryProvider));
    assert.equal(typeof p.fichadasWriter.registrarPeriodo, 'function');
    assert.equal(typeof p.activeEmployeesProvider.getActiveEmployees, 'function');
  }));

test('"archivo" explícito equivale al default', () =>
  conDirTemporal((dir) => {
    const p = crearPersistencia({ env: { PRESENTISMO_PERSISTENCIA: 'archivo', PRESENTISMO_REPO_DIR: dir } });
    assert.ok(assertCumplePuerto('PresentismoRepository', p.repo));
  }));

test('variable vacía cae al default (archivo)', () =>
  conDirTemporal((dir) => {
    const p = crearPersistencia({ env: { PRESENTISMO_PERSISTENCIA: '  ', PRESENTISMO_REPO_DIR: dir } });
    assert.ok(assertCumplePuerto('PresentismoRepository', p.repo));
  }));

test('fichadasWriter y fichadasProvider operan sobre PRESENTISMO_REPO_DIR (dedupe por rawHex, sin exponer rawHex)', () =>
  conDirTemporal(async (dir) => {
    const p = crearPersistencia({ env: { PRESENTISMO_REPO_DIR: dir } });
    const fichada = { legajo: 7, fecha: '2026-01-05', hora: '07:00:00', metodo: 'huella', rawHex: 'aabbcc' };
    assert.deepEqual(await p.fichadasWriter.registrarPeriodo({ periodo: '202601', fichadas: [fichada] }), { agregadas: 1, duplicadas: 0, total: 1 });
    assert.deepEqual(await p.fichadasWriter.registrarPeriodo({ periodo: '202601', fichadas: [fichada] }), { agregadas: 0, duplicadas: 1, total: 1 });
    const delMes = await p.fichadasProvider.obtenerFichadasDelMes(7, '202601');
    assert.equal(delMes.length, 1);
    assert.equal(delMes[0].hora, 420);
    assert.ok(!('rawHex' in delMes[0]));
  }));

test('valor desconocido → error que nombra la variable y los valores válidos', () => {
  assert.throws(
    () => crearPersistencia({ env: { PRESENTISMO_PERSISTENCIA: 'mongo' } }),
    (err) => /PRESENTISMO_PERSISTENCIA/.test(err.message) && /archivo/.test(err.message) && /oracle/.test(err.message),
  );
});

test('"oracle" exige DB_EMPLEADOS_* (fail-fast, nombra las faltantes sin valores)', () => {
  assert.throws(
    () => crearPersistencia({ env: { PRESENTISMO_PERSISTENCIA: 'oracle' } }),
    (err) => {
      assert.ok(err instanceof ConfiguracionDbEmpleadosInvalidaError);
      assert.match(err.message, /DB_EMPLEADOS_USER/);
      return true;
    },
  );
});

// feature 044 (US1) — en modo oracle las fichadas van a Oracle; el resto sigue en archivo hasta US3.
const ENV_ORACLE = {
  PRESENTISMO_PERSISTENCIA: 'oracle',
  DB_EMPLEADOS_USER: 'db_empleados',
  DB_EMPLEADOS_PASSWORD: 'secreto-xyz',
  DB_EMPLEADOS_CONNECT_STRING: 'localhost:1522/FREEPDB1',
};

test('"oracle" con config completa: TODO el estado sale de Oracle (sin conectar al crear) y cierre ordenado', () =>
  conDirTemporal(async (dir) => {
    const p = crearPersistencia({ env: { ...ENV_ORACLE, PRESENTISMO_REPO_DIR: dir } });
    assert.equal(typeof p.fichadasWriter.listarPeriodo, 'function', 'el writer es el repositorio Oracle de fichadas');
    assert.ok(assertCumplePuerto('FichadasProvider', p.fichadasProvider));
    assert.ok(assertCumplePuerto('PresentismoRepository', p.repo));
    assert.ok(assertCumplePuerto('VacacionesRepository', p.vacacionesRepo));
    assert.ok(assertCumplePuerto('EmployeeCategoryProvider', p.categoryProvider));
    assert.equal(typeof p.activeEmployeesProvider.getActiveEmployees, 'function');
    assert.equal(p.categoryProvider, p.activeEmployeesProvider, 'el padrón de Oracle sirve de provider de categorías y de empleados activos');
    // Nada se escribió en el directorio de archivos: en modo oracle no es fuente de verdad.
    assert.deepEqual(readdirSync(dir), []);
    await p.cerrar(); // el pool es perezoso: cerrar sin haberlo usado no falla ni conecta
  }));

test('"oracle": el objeto `padron` expone el mismo contrato que en archivo', () => {
  const p = crearPersistencia({ env: ENV_ORACLE });
  for (const metodo of ['existeSnapshot', 'leerSnapshot', 'guardarSnapshot', 'categoryProviderDePeriodo']) {
    assert.equal(typeof p.padron[metodo], 'function', metodo);
  }
  const fijado = p.padron.categoryProviderDePeriodo('202606');
  assert.ok(assertCumplePuerto('EmployeeCategoryProvider', fijado));
  return p.cerrar();
});

test('"archivo": `padron` guarda, lee y detecta el snapshot de un período (P<periodo>/padron.json)', () =>
  conDirTemporal(async (dir) => {
    const { padron } = crearPersistencia({ env: { PRESENTISMO_REPO_DIR: dir } });
    assert.equal(await padron.existeSnapshot('202606'), false);
    assert.deepEqual(await padron.leerSnapshot('202606'), []);
    const datos = await padron.guardarSnapshot({
      periodo: '202606',
      empleados: [{ legajo: 7, codigoCategoria: 'PROD', nombre: 'Ada', fechaIngreso: '2015-03-02' }],
      vista: 'RRHH.V_PADRON',
    });
    assert.equal(datos.vista, 'RRHH.V_PADRON');
    assert.equal(datos.empleados[0].categoria, 'PROD');
    assert.equal(await padron.existeSnapshot('202606'), true);
    assert.deepEqual(await padron.leerSnapshot('202606'), [{ legajo: 7, codigoCategoria: 'PROD', nombre: 'Ada', fechaIngreso: '2015-03-02' }]);
    const fijado = padron.categoryProviderDePeriodo('202606');
    assert.deepEqual(await fijado.obtenerCategoria(7), { legajo: 7, codigoCategoria: 'PROD' });
  }));

test('"archivo" también expone cerrar() (no-op)', () =>
  conDirTemporal(async (dir) => {
    const p = crearPersistencia({ env: { PRESENTISMO_REPO_DIR: dir } });
    await p.cerrar();
  }));
