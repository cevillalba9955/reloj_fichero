import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { leerOrigen, migrar } from '../../src/db/migracion-archivos.js';
import { BaseNoDisponibleError } from '../../src/db/errores.js';
import { crearBaseFalsa } from '../helpers/base-migracion-falsa.js';

// feature 044 (US2, T083) — Idempotencia de la migración con una base falsa: la segunda corrida no
// agrega nada; un período existente se salta entero; si se corta la base a mitad de camino, lo
// confirmado queda y la siguiente corrida completa sin duplicar; los archivos nunca cambian.

const FIX = join(import.meta.dirname, '..', 'fixtures', 'migracion');
const leer = () => leerOrigen({ dataDir: join(FIX, 'data'), configDir: join(FIX, 'config'), envFile: join(FIX, 'env-de-prueba') });

function hashArbol(dir) {
  const h = createHash('sha256');
  const recorrer = (d) => {
    for (const n of readdirSync(d).sort()) {
      const r = join(d, n);
      if (statSync(r).isDirectory()) recorrer(r);
      else h.update(r).update(readFileSync(r));
    }
  };
  recorrer(dir);
  return h.digest('hex');
}

test('primera corrida --aplicar: importa todo lo legible; el período corrupto se omite y se informa', async () => {
  const base = crearBaseFalsa();
  const informe = await migrar({ pool: base.pool, origen: leer(), aplicar: true });
  const t = informe.tipos;
  assert.equal(t.periodos.importados, 2);
  assert.equal(t.correcciones.importados, 3, 'incluye la corrección reemplazada (historia)');
  assert.equal(t.pausas.importados, 2);
  assert.equal(t.justificaciones.importados, 2);
  assert.equal(t.informes.importados, 2);
  assert.equal(t.padrones.importados, 2);
  assert.equal(t.padrones.omitidos, 1, 'el padrón del período corrupto no se importa (nada a medias)');
  assert.equal(t.fichadas.importados, 5);
  assert.equal(t.fichadas.yaExistian, 1, 'el rawHex repetido dentro del archivo');
  assert.equal(t.vacacionesLegajos.importados, 2);
  assert.equal(t.vacacionesAsignaciones.importados, 1);
  assert.equal(t.configuracion.importados, 5);
  assert.equal(informe.errores.length, 1);
  assert.equal(base.estado.periodos.size, 2);
  assert.ok(!base.estado.padrones.has('199903'));
  assert.equal(base.estado.correcciones.filter((c) => c.vigente).length, 2, 'vigente se conserva tal cual');
  assert.equal(base.estado.corridas.length, 1);
  assert.equal(base.estado.corridas[0].modo, 'aplicar');
});

test('segunda corrida: 0 importados y "ya existían" = lo de la primera', async () => {
  const base = crearBaseFalsa();
  await migrar({ pool: base.pool, origen: leer(), aplicar: true });
  const antes = JSON.stringify([...base.estado.periodos.keys(), base.estado.fichadas.length, base.estado.correcciones.length]);
  const informe = await migrar({ pool: base.pool, origen: leer(), aplicar: true });
  for (const [tipo, f] of Object.entries(informe.tipos)) assert.equal(f.importados, 0, `${tipo}: nada nuevo`);
  assert.equal(informe.tipos.periodos.yaExistian, 2);
  assert.equal(informe.tipos.configuracion.yaExistian, 5);
  assert.equal(informe.tipos.vacacionesLegajos.yaExistian, 2);
  assert.equal(JSON.stringify([...base.estado.periodos.keys(), base.estado.fichadas.length, base.estado.correcciones.length]), antes);
});

test('un período que ya existe en la base (p. ej. creado después del corte) se salta ENTERO', async () => {
  const base = crearBaseFalsa();
  await base.pool.ejecutar(async (conn) => conn.execute('BEGIN PKG_MIGRACION.importar_periodo(:p) END;', {
    p_periodo: '199901',
    p_estado: { val: JSON.stringify({ calendario: { periodo: '199901', propio: true }, correcciones: [], pausas: [], justificaciones: [], fichadas: [] }) },
  }));
  const informe = await migrar({ pool: base.pool, origen: leer(), aplicar: true });
  assert.equal(base.estado.periodos.get('199901').propio, true, 'no se pisa el calendario de la base');
  assert.equal(base.estado.correcciones.filter((c) => c.periodo === '199901').length, 0, 'ni se agregan sus ajustes');
  assert.equal(informe.tipos.correcciones.yaExistian, 3);
  assert.equal(informe.tipos.fichadas.importados, 4, 'las fichadas con rawHex del período existente sí se completan (deduplicadas)');
});

test('se corta la base a mitad de camino: lo confirmado queda y la siguiente corrida completa sin duplicar', async () => {
  const base = crearBaseFalsa();
  base.cortarEn('PKG_MIGRACION.importar_periodo', 2); // el segundo período no llega
  await assert.rejects(() => migrar({ pool: base.pool, origen: leer(), aplicar: true }), BaseNoDisponibleError);
  assert.deepEqual([...base.estado.periodos.keys()], ['199901'], 'el primer período quedó confirmado');
  assert.equal(base.estado.informes.length, 0, 'del segundo no quedó nada a medias');

  base.sinCortes();
  const informe = await migrar({ pool: base.pool, origen: leer(), aplicar: true });
  assert.equal(informe.tipos.periodos.importados, 1);
  assert.equal(informe.tipos.periodos.yaExistian, 1);
  assert.deepEqual([...base.estado.periodos.keys()].sort(), ['199901', '199902']);
  assert.equal(base.estado.fichadas.length, 5, 'sin duplicados');
  assert.equal(base.estado.correcciones.length, 3);
});

test('--ensayo (default): informa qué haría y no escribe datos (solo la constancia de la corrida)', async () => {
  const base = crearBaseFalsa();
  const informe = await migrar({ pool: base.pool, origen: leer() });
  assert.equal(informe.modo, 'ensayo');
  assert.equal(informe.tipos.periodos.importados, 2);
  assert.equal(base.estado.periodos.size, 0);
  assert.equal(base.estado.configuracion.size, 0);
  assert.equal(base.estado.vacLegajos.size, 0);
  assert.equal(base.estado.corridas[0].modo, 'ensayo');
  assert.ok(!base.llamadas.some((l) => /importar_periodo|guardar|registrar$/.test(l)), 'ninguna escritura de datos');
});

test('la migración NUNCA modifica los archivos de origen (hash antes/después)', async () => {
  const antes = hashArbol(FIX);
  const base = crearBaseFalsa();
  await migrar({ pool: base.pool, origen: leer(), aplicar: true });
  await migrar({ pool: base.pool, origen: leer(), aplicar: true });
  assert.equal(hashArbol(FIX), antes);
});
