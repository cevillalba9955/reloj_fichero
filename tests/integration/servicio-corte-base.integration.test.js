import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { startService } from '../../src/service/consulta-programada-service.js';
import { createFichadasSink } from '../../src/cli/consulta-programada.js';
import { BaseNoDisponibleError } from '../../src/db/errores.js';
import { construirRegistroFichada } from '../helpers/registro-fichada.js';

// feature 044 (T024, US1, SC-001) — Corte de la base: con la base caída el ciclo termina en
// error y la memoria del reloj queda intacta; al volver la base el siguiente ciclo guarda las
// fichadas UNA sola vez (dedupe por rawHex), aunque el reloj las siga reportando.

function relojFalso(cantidad) {
  let pendientes = Array.from({ length: cantidad }, (_, i) => construirRegistroFichada({ legajo: 20 + i, dia: 1 + i }));
  const llamadas = { consultar: 0, limpiar: 0 };
  return {
    llamadas,
    pendientes: () => pendientes.length,
    sesiones: {
      consultar: async () => { llamadas.consultar += 1; return { session: { status: 'success', errorReason: null }, rawRecords: [...pendientes] }; },
      limpiar: async () => { llamadas.limpiar += 1; pendientes = []; return { ok: true }; },
    },
  };
}

// "Base" en memoria con la misma semántica que PKG_FICHADAS.registrar (único por rawHex) y un
// interruptor para simularla caída.
function baseFalsa() {
  const porRaw = new Map();
  const estado = { caida: false, intentos: 0 };
  const persistencia = {
    repo: { cargarCalendario: async () => null },
    fichadasWriter: {
      async registrarPeriodo({ fichadas }) {
        estado.intentos += 1;
        if (estado.caida) throw new BaseNoDisponibleError('conexion');
        let agregadas = 0;
        for (const f of fichadas) {
          if (!porRaw.has(f.rawHex)) { porRaw.set(f.rawHex, f); agregadas += 1; }
        }
        return { agregadas, duplicadas: fichadas.length - agregadas, total: porRaw.size };
      },
    },
  };
  return { estado, persistencia, total: () => porRaw.size };
}

// `startService` dispara un primer tick sin esperarlo (scheduler.start); se espera a que termine
// para que no se solape (single-flight) con el primer pedido del test.
async function levantar({ reloj, base }) {
  const servicio = startService({
    host: '127.0.0.1',
    port: 1,
    logDir: mkdtempSync(join(tmpdir(), 'corte-base-')),
    tickIntervalMs: 3_600_000,
    now: () => new Date(2026, 6, 1, 12, 0, 0), // fuera de la ventana de entrada: el timer no consulta solo
    persistirFichadas: createFichadasSink({ persistencia: base.persistencia, now: () => new Date(2026, 6, 1, 12, 0, 0) }),
    sesiones: reloj.sesiones,
  });
  await new Promise((resolve) => setTimeout(resolve, 30));
  return servicio;
}

test('base caída: el ciclo falla y NO se borra el reloj; al volver la base guarda una sola vez', async () => {
  const reloj = relojFalso(3);
  const base = baseFalsa();
  const servicio = await levantar({ reloj, base });
  try {
    base.estado.caida = true;
    const caido = await servicio.limpiarMemoriaReloj();
    assert.equal(caido.ciclo.resultado, 'error');
    assert.match(caido.ciclo.detail, /Base de datos no disponible/, 'el motivo llega a quien pidió la limpieza');
    assert.equal(caido.limpieza, null);
    assert.equal(reloj.llamadas.limpiar, 0, 'no se envió el borrado');
    assert.equal(reloj.pendientes(), 3, 'la memoria del reloj sigue intacta');
    assert.equal(base.total(), 0);

    base.estado.caida = false;
    const ok = await servicio.limpiarMemoriaReloj();
    assert.equal(ok.ciclo.resultado, 'success');
    assert.deepEqual(ok.limpieza, { ok: true, descargadas: 3, borrado: true });
    assert.equal(base.total(), 3, 'las 3 fichadas quedaron guardadas, una sola vez');
    assert.equal(reloj.pendientes(), 0, 'ahora sí se limpió el reloj');
  } finally {
    servicio.stop();
  }
});

test('reintento sin duplicar: ciclos normales con el reloj re-reportando las mismas fichadas', async () => {
  const reloj = relojFalso(3);
  const base = baseFalsa();
  const servicio = await levantar({ reloj, base });
  try {
    base.estado.caida = true;
    await servicio.tick();
    assert.equal(base.total(), 0);
    assert.equal(servicio.getState().ultimoCiclo.resultado, 'error');

    base.estado.caida = false;
    await servicio.tick();
    assert.equal(base.total(), 3);
    await servicio.tick(); // el reloj no se limpió: re-reporta las mismas 3
    assert.equal(base.total(), 3, 'sin duplicados');
    assert.equal(servicio.getState().ultimoCiclo.resultado, 'success');
    assert.equal(reloj.pendientes(), 3, 'un ciclo normal nunca borra el reloj');
  } finally {
    servicio.stop();
  }
});
