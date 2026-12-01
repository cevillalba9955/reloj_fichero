import { test } from 'node:test';
import assert from 'node:assert/strict';
import { crearSincronizadorPadron } from '../../src/web/padron-sync.js';
import { ConfiguracionPadronInvalidaError } from '../../src/db/oracle-roster-config.js';

// fix vacaciones — sincronizador de padrón reusado por calendario-handlers.js
// (auto al iniciar el período actual) y padron-handlers.js (botón manual).
// Fábrica de conexión FAKE (mismo patrón que oracle-employee-category-provider.test.js):
// sin base real.
function fakeConnectionFactory(rows) {
  return async () => ({
    async execute(sql) {
      return { rows };
    },
    async close() {},
  });
}

const envOracle = {
  RRHH_ORACLE_USER: 'ro',
  RRHH_ORACLE_PASSWORD: 'x',
  RRHH_ORACLE_CONNECT_STRING: 'host/svc',
  RRHH_ORACLE_VISTA_PADRON: 'RRHH.V_PADRON',
  RRHH_ORACLE_COLUMNA_CATEGORIA: 'CATEGORIA',
  RRHH_ORACLE_COLUMNA_NOMBRE: 'NOMBRE',
  RRHH_ORACLE_COLUMNA_FECHA_INGRESO: 'FECHA_INGRESO',
};

// feature 044 (US6): el destino es el padrón de la persistencia (TM_PADRON*); acá, uno en memoria.
function padronEnMemoria() {
  const snapshots = new Map();
  return {
    snapshots,
    async guardarSnapshot({ periodo, empleados, vista = null }) {
      const datos = { generadoEn: '2026-08-03T00:00:00.000Z', vista, empleados };
      snapshots.set(periodo, datos);
      return datos;
    },
  };
}
function conRepoTemporal(fn) {
  return Promise.resolve(fn(padronEnMemoria()));
}

test('sincronizarPadronOracle escribe el snapshot del período actual con fechaIngreso', () =>
  conRepoTemporal(async (padron) => {
    const sincronizar = crearSincronizadorPadron({
      padron,
      env: envOracle,
      connectionFactory: fakeConnectionFactory([
        { LEGAJO: 1, CATEGORIA: 'ADMIN', NOMBRE: 'Ana Pérez', FECHA_INGRESO: '2020-01-15' },
      ]),
      now: () => new Date('2026-08-03T00:00:00Z'),
    });

    const resultado = await sincronizar();
    assert.equal(resultado.periodo, '202608');
    assert.equal(resultado.empleados.length, 1);
    assert.equal(resultado.empleados[0].fechaIngreso, '2020-01-15');
    assert.equal(resultado.vista, 'RRHH.V_PADRON');

    const guardado = padron.snapshots.get('202608');
    assert.equal(guardado.empleados[0].fechaIngreso, '2020-01-15');
    assert.equal(guardado.vista, 'RRHH.V_PADRON');
  }));

test('sincronizarPadronOracle rechaza si Oracle no devuelve legajos', () =>
  conRepoTemporal(async (padron) => {
    const sincronizar = crearSincronizadorPadron({
      padron,
      env: envOracle,
      connectionFactory: fakeConnectionFactory([]),
      now: () => new Date('2026-08-03T00:00:00Z'),
    });
    await assert.rejects(sincronizar(), /no devolvió legajos activos/);
  }));

test('sincronizarPadronOracle rechaza si falta configuración Oracle', () =>
  conRepoTemporal(async (padron) => {
    const sincronizar = crearSincronizadorPadron({ padron, env: {} });
    await assert.rejects(sincronizar(), ConfiguracionPadronInvalidaError);
  }));
