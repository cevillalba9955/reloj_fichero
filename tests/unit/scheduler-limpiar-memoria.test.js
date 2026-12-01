import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createScheduler } from '../../src/scheduling/scheduler.js';
import { createDefaultCheckpoints } from '../../src/scheduling/checkpoint.js';
import { createFichadasMemoryStore } from '../../src/store/fichadas-memory-store.js';
import { construirRegistroFichada } from '../helpers/registro-fichada.js';

// feature 044 (T023, R10, FR-006/FR-007) — `tick({ limpiarMemoria })` solo borra la memoria del
// reloj si las fichadas descargadas quedaron TODAS guardadas. Nunca borra si el guardado falló,
// si hubo fichadas omitidas (período cerrado), si no hay persistencia o si hay un ciclo en curso.

const registros = (n = 2) => Array.from({ length: n }, (_, i) => construirRegistroFichada({ legajo: 10 + i, dia: 1 + i }));

function armar({ persistirFichadas, rawRecords = registros(), limpiar } = {}) {
  const llamadas = { limpiar: 0 };
  const sesiones = {
    consultar: async () => ({ session: { status: 'success', errorReason: null }, rawRecords }),
    limpiar: limpiar ?? (async () => { llamadas.limpiar += 1; return { ok: true }; }),
  };
  const scheduler = createScheduler({
    host: '127.0.0.1',
    port: 1,
    checkpoints: createDefaultCheckpoints(),
    store: createFichadasMemoryStore(),
    logDir: mkdtempSync(join(tmpdir(), 'sched-limpiar-')),
    now: () => new Date(2026, 6, 1, 12, 0, 0),
    persistirFichadas,
    sesiones,
  });
  return { scheduler, llamadas };
}

test('borra la memoria cuando todas las fichadas quedaron guardadas (omitidas = 0)', async () => {
  const { scheduler, llamadas } = armar({ persistirFichadas: async () => ({ guardadas: 2, omitidas: 0 }) });
  await scheduler.tick({ forzarConsulta: true, limpiarMemoria: true });
  assert.equal(llamadas.limpiar, 1);
  assert.deepEqual(scheduler.getUltimaLimpieza(), { ok: true, descargadas: 2, borrado: true });
  assert.equal(scheduler.getUltimoCiclo().resultado, 'success');
});

test('NO borra si hay fichadas omitidas (período cerrado) y dice cuántas', async () => {
  const { scheduler, llamadas } = armar({ persistirFichadas: async () => ({ guardadas: 1, omitidas: 1 }) });
  await scheduler.tick({ forzarConsulta: true, limpiarMemoria: true });
  assert.equal(llamadas.limpiar, 0);
  const l = scheduler.getUltimaLimpieza();
  assert.equal(l.ok, false);
  assert.equal(l.borrado, false);
  assert.equal(l.omitidas, 1);
  assert.equal(l.descargadas, 2);
  assert.match(l.motivo, /1 fichada/);
  assert.match(l.motivo, /cerrad/);
});

test('NO borra si el guardado lanza (base caída): el ciclo es error y no hay limpieza', async () => {
  const { scheduler, llamadas } = armar({ persistirFichadas: async () => { throw new Error('Base de datos no disponible (categoría: conexion)'); } });
  await scheduler.tick({ forzarConsulta: true, limpiarMemoria: true });
  assert.equal(llamadas.limpiar, 0);
  assert.equal(scheduler.getUltimoCiclo().resultado, 'error');
  assert.match(scheduler.getUltimoDetalle(), /persistencia de fichadas fallida/);
  assert.equal(scheduler.getUltimaLimpieza(), null);
});

test('NO borra si no hay persistencia configurada (las fichadas no estarían guardadas en ningún lado)', async () => {
  const { scheduler, llamadas } = armar({ persistirFichadas: null });
  await scheduler.tick({ forzarConsulta: true, limpiarMemoria: true });
  assert.equal(llamadas.limpiar, 0);
  const l = scheduler.getUltimaLimpieza();
  assert.equal(l.ok, false);
  assert.equal(l.borrado, false);
  assert.match(l.motivo, /persistencia/);
});

test('un sink legado que devuelve undefined se trata como "nada omitido"', async () => {
  const { scheduler, llamadas } = armar({ persistirFichadas: async () => undefined });
  await scheduler.tick({ forzarConsulta: true, limpiarMemoria: true });
  assert.equal(llamadas.limpiar, 1);
});

test('sin fichadas descargadas no manda el borrado', async () => {
  const { scheduler, llamadas } = armar({ persistirFichadas: async () => ({ guardadas: 0, omitidas: 0 }), rawRecords: [] });
  await scheduler.tick({ forzarConsulta: true, limpiarMemoria: true });
  assert.equal(llamadas.limpiar, 0);
  assert.deepEqual(scheduler.getUltimaLimpieza(), { ok: true, descargadas: 0, borrado: false });
});

test('si el borrado en el reloj falla, informa el motivo y no declara borrado', async () => {
  const { scheduler } = armar({
    persistirFichadas: async () => ({ guardadas: 2, omitidas: 0 }),
    limpiar: async () => ({ ok: false, motivo: 'socket cerrado' }),
  });
  await scheduler.tick({ forzarConsulta: true, limpiarMemoria: true });
  assert.deepEqual(scheduler.getUltimaLimpieza(), { ok: false, descargadas: 2, borrado: false, motivo: 'socket cerrado' });
});

test('con un ciclo en curso no borra nada (single-flight)', async () => {
  let liberar;
  const espera = new Promise((resolve) => { liberar = resolve; });
  const llamadas = { limpiar: 0 };
  const scheduler = createScheduler({
    host: '127.0.0.1',
    port: 1,
    checkpoints: createDefaultCheckpoints(),
    store: createFichadasMemoryStore(),
    logDir: mkdtempSync(join(tmpdir(), 'sched-limpiar-')),
    now: () => new Date(2026, 6, 1, 12, 0, 0),
    persistirFichadas: async () => ({ guardadas: 2, omitidas: 0 }),
    sesiones: {
      consultar: async () => { await espera; return { session: { status: 'success' }, rawRecords: registros() }; },
      limpiar: async () => { llamadas.limpiar += 1; return { ok: true }; },
    },
  });
  const primero = scheduler.tick({ forzarConsulta: true }); // ciclo normal en curso
  await scheduler.tick({ forzarConsulta: true, limpiarMemoria: true }); // pedido de limpieza: omitido
  assert.equal(scheduler.getUltimoCiclo().resultado, 'omitido');
  assert.equal(llamadas.limpiar, 0);
  liberar();
  await primero;
  assert.equal(llamadas.limpiar, 0, 'el ciclo normal no pidió limpieza');
});
