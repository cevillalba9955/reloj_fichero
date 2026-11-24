import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createScheduler } from '../../src/scheduling/scheduler.js';
import { createDefaultCheckpoints } from '../../src/scheduling/checkpoint.js';
import { createFichadasMemoryStore } from '../../src/store/fichadas-memory-store.js';
import { createFichadasSink } from '../../src/cli/consulta-programada.js';
import { crearPersistencia } from '../../src/db/fabrica-persistencia.js';
import { crearPool } from '../../src/db/pool.js';
import { readDbEmpleadosConfig } from '../../src/db/config-empleados.js';
import { construirRegistroFichada } from '../helpers/registro-fichada.js';

// feature 044 (T033, US1) — El servicio contra Oracle REAL: fichadas guardadas una sola vez,
// corte real de la base (conexión rechazada) sin borrar el reloj, y reintento sin duplicar.
//
// Solo corre con DB_EMPLEADOS_PRUEBAS=1 y DB_EMPLEADOS_* (borra las fichadas del período de
// prueba 202001). Con `node --test` normal (CI, sin base) se saltea.
//   node --env-file=.env.db-dev --test tests/integration/fichadas-oracle.integration.test.js

const PERIODO = '202001';
const hayBase = process.env.DB_EMPLEADOS_PRUEBAS === '1' && Boolean(process.env.DB_EMPLEADOS_CONNECT_STRING);
const omitir = hayBase ? false : 'requiere DB_EMPLEADOS_PRUEBAS=1 y DB_EMPLEADOS_* (base de desarrollo)';

const AHORA = () => new Date(2026, 6, 1, 12, 0, 0);
const registros = () => [11, 12, 13].map((legajo) => construirRegistroFichada({ legajo, anio: 2020, mes: 1, dia: legajo - 9, hora: 7 }));

function envConConexion(connectString) {
  return {
    ...process.env,
    PRESENTISMO_PERSISTENCIA: 'oracle',
    PRESENTISMO_REPO_DIR: mkdtempSync(join(tmpdir(), 'fichadas-oracle-')),
    DB_EMPLEADOS_CONNECT_STRING: connectString,
  };
}

function relojFalso() {
  let pendientes = registros();
  const llamadas = { limpiar: 0 };
  return {
    llamadas,
    pendientes: () => pendientes.length,
    sesiones: {
      consultar: async () => ({ session: { status: 'success', errorReason: null }, rawRecords: [...pendientes] }),
      limpiar: async () => { llamadas.limpiar += 1; pendientes = []; return { ok: true }; },
    },
  };
}

function armarScheduler({ persistencia, reloj }) {
  return createScheduler({
    host: '127.0.0.1',
    port: 1,
    checkpoints: createDefaultCheckpoints(),
    store: createFichadasMemoryStore(),
    logDir: mkdtempSync(join(tmpdir(), 'fichadas-oracle-log-')),
    now: AHORA,
    persistirFichadas: createFichadasSink({ persistencia, now: AHORA }),
    sesiones: reloj.sesiones,
  });
}

async function contarEnBase(persistencia) {
  return (await persistencia.fichadasWriter.listarPeriodo(PERIODO)).length;
}

async function limpiarBase() {
  const pool = crearPool({ config: readDbEmpleadosConfig(process.env) });
  try {
    await pool.ejecutar((conn) => conn.execute('DELETE FROM tm_fichadas WHERE periodo = :p', { p: PERIODO }));
  } finally {
    await pool.cerrar();
  }
}

const abiertas = [];
after(async () => {
  await Promise.all(abiertas.map((p) => p.cerrar()));
  if (hayBase) await limpiarBase();
});

test('corte real de la base: el ciclo falla, el reloj NO se borra; al volver, guarda una sola vez', { skip: omitir }, async () => {
  await limpiarBase();
  const reloj = relojFalso();

  // Base "caída": una conexión a un puerto sin listener (rechazo real, no simulado).
  const caida = crearPersistencia({ env: envConConexion('localhost:1/SIN_BASE') });
  abiertas.push(caida);
  const schedulerCaido = armarScheduler({ persistencia: caida, reloj });
  await schedulerCaido.tick({ forzarConsulta: true, limpiarMemoria: true });
  assert.equal(schedulerCaido.getUltimoCiclo().resultado, 'error');
  assert.match(schedulerCaido.getUltimoDetalle(), /Base de datos no disponible/);
  assert.doesNotMatch(schedulerCaido.getUltimoDetalle(), new RegExp(process.env.DB_EMPLEADOS_PASSWORD ?? 'sin-password'), 'el error no filtra credenciales');
  assert.equal(reloj.llamadas.limpiar, 0, 'no se mandó el borrado');
  assert.equal(reloj.pendientes(), 3, 'la memoria del reloj sigue intacta');

  // La base vuelve: mismo reloj, conexión real.
  const viva = crearPersistencia({ env: envConConexion(process.env.DB_EMPLEADOS_CONNECT_STRING) });
  abiertas.push(viva);
  assert.equal(await contarEnBase(viva), 0, 'con la base caída no se guardó nada');
  const scheduler = armarScheduler({ persistencia: viva, reloj });
  await scheduler.tick({ forzarConsulta: true, limpiarMemoria: true });
  assert.equal(scheduler.getUltimoCiclo().resultado, 'success');
  assert.deepEqual(scheduler.getUltimaLimpieza(), { ok: true, descargadas: 3, borrado: true });
  assert.equal(await contarEnBase(viva), 3, 'las 3 fichadas quedaron en Oracle, una sola vez');
  assert.equal(reloj.pendientes(), 0, 'recién ahora se limpió el reloj');
});

test('el reloj re-reporta las mismas fichadas: Oracle no duplica', { skip: omitir }, async () => {
  await limpiarBase();
  const reloj = relojFalso();
  const viva = crearPersistencia({ env: envConConexion(process.env.DB_EMPLEADOS_CONNECT_STRING) });
  abiertas.push(viva);
  const scheduler = armarScheduler({ persistencia: viva, reloj });
  await scheduler.tick({ forzarConsulta: true });
  await scheduler.tick({ forzarConsulta: true });
  await scheduler.tick({ forzarConsulta: true });
  assert.equal(await contarEnBase(viva), 3);
  assert.equal(reloj.pendientes(), 3, 'un ciclo normal nunca borra el reloj');

  // Lo que ve el dominio: forma de dominio, sin rawHex.
  const delLegajo = await viva.fichadasProvider.obtenerFichadasDelMes(11, PERIODO);
  assert.equal(delLegajo.length, 1);
  assert.equal(delLegajo[0].fecha, '2020-01-02');
  assert.equal(delLegajo[0].hora, 420);
  assert.ok(!('rawHex' in delLegajo[0]));
});
