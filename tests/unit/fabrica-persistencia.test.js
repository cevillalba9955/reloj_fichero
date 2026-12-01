import { test } from 'node:test';
import assert from 'node:assert/strict';
import { crearPersistencia } from '../../src/db/fabrica-persistencia.js';
import { ConfiguracionDbEmpleadosInvalidaError } from '../../src/db/config-empleados.js';
import { assertCumplePuerto } from '../../src/presentismo/ports/index.js';

// feature 044 (T016; US6) — Fábrica de persistencia: arma los adaptadores de DB_EMPLEADOS. Desde la
// US6 el almacenamiento es SOLO Oracle (el selector transitorio PRESENTISMO_PERSISTENCIA y los
// adaptadores de archivo se retiraron). Sin base: crear la persistencia no conecta.

const ENV = {
  DB_EMPLEADOS_USER: 'db_empleados',
  DB_EMPLEADOS_PASSWORD: 'secreto-xyz',
  DB_EMPLEADOS_CONNECT_STRING: 'localhost:1522/FREEPDB1',
};

test('exige DB_EMPLEADOS_* (fail-fast, nombra las faltantes sin valores)', () => {
  assert.throws(
    () => crearPersistencia({ env: {} }),
    (err) => {
      assert.ok(err instanceof ConfiguracionDbEmpleadosInvalidaError);
      assert.match(err.message, /DB_EMPLEADOS_USER/);
      return true;
    },
  );
  assert.throws(
    () => crearPersistencia({ env: { ...ENV, DB_EMPLEADOS_PASSWORD: '' } }),
    (err) => /DB_EMPLEADOS_PASSWORD/.test(err.message) && !/secreto-xyz/.test(err.message),
  );
});

test('con config completa: todos los puertos del dominio salen de Oracle (sin conectar al crear) y cierre ordenado', async () => {
  const p = crearPersistencia({ env: ENV });
  assert.ok(assertCumplePuerto('PresentismoRepository', p.repo));
  assert.ok(assertCumplePuerto('VacacionesRepository', p.vacacionesRepo));
  assert.ok(assertCumplePuerto('FichadasProvider', p.fichadasProvider));
  assert.ok(assertCumplePuerto('EmployeeCategoryProvider', p.categoryProvider));
  assert.equal(typeof p.fichadasWriter.registrarPeriodo, 'function');
  assert.equal(typeof p.fichadasWriter.listarPeriodo, 'function', 'el writer es el repositorio Oracle de fichadas');
  assert.equal(typeof p.activeEmployeesProvider.getActiveEmployees, 'function');
  assert.equal(p.categoryProvider, p.activeEmployeesProvider, 'el padrón sirve de provider de categorías y de empleados activos');
  assert.equal(typeof p.crearConfigStore, 'function');
  await p.cerrar(); // el pool es perezoso: cerrar sin haberlo usado no falla ni conecta
});

test('`padron` expone el contrato del snapshot por período', () => {
  const p = crearPersistencia({ env: ENV });
  for (const metodo of ['existeSnapshot', 'leerSnapshot', 'guardarSnapshot', 'categoryProviderDePeriodo']) {
    assert.equal(typeof p.padron[metodo], 'function', metodo);
  }
  const fijado = p.padron.categoryProviderDePeriodo('202606');
  assert.ok(assertCumplePuerto('EmployeeCategoryProvider', fijado));
  return p.cerrar();
});

test('crearConfigStore devuelve el ConfigStore de la base con los objetos síncronos del dominio', () => {
  const p = crearPersistencia({ env: ENV });
  const store = p.crearConfigStore();
  for (const k of ['categoriasConfig', 'motivosAusenciaConfig', 'vacacionesConfig', 'rolesConfig']) assert.ok(store[k], k);
  for (const m of ['refrescar', 'obtener', 'guardar']) assert.equal(typeof store[m], 'function', m);
  return p.cerrar();
});

test('PRESENTISMO_PERSISTENCIA ya no existe: se ignora (no hay modo archivo)', () => {
  const p = crearPersistencia({ env: { ...ENV, PRESENTISMO_PERSISTENCIA: 'archivo' } });
  assert.equal(typeof p.fichadasWriter.listarPeriodo, 'function', 'sigue siendo Oracle');
  return p.cerrar();
});
