import { test } from 'node:test';
import assert from 'node:assert/strict';
import { join } from 'node:path';
import { leerOrigen, migrar, compararConteos, contarArchivos, contarBase, formatearInforme, TIPOS } from '../../src/db/migracion-archivos.js';
import { formatearVerificacion, codigoDeSalida } from '../../scripts/verificar-migracion.js';
import { crearBaseFalsa } from '../helpers/base-migracion-falsa.js';

// feature 044 (US2, T084) — Informe de la migración y verificar-migracion: conteos por tipo,
// marca de diferencias y código de salida ≠ 0 si a la base le falta algo.

const FIX = join(import.meta.dirname, '..', 'fixtures', 'migracion');
const leer = () => leerOrigen({ dataDir: join(FIX, 'data'), configDir: join(FIX, 'config'), envFile: join(FIX, 'env-de-prueba') });

test('compararConteos: ok / faltan / sobran por tipo', () => {
  const filas = compararConteos({ periodos: 2, fichadas: 10, pausas: 1 }, { periodos: 2, fichadas: 8, pausas: 3 });
  const por = Object.fromEntries(filas.map((f) => [f.tipo, f.estado]));
  assert.equal(por.periodos, 'ok');
  assert.equal(por.fichadas, 'faltan');
  assert.equal(por.pausas, 'sobran', 'más en la base (datos posteriores al corte) es aviso, no error');
  assert.equal(filas.length, TIPOS.length, 'todos los tipos, aunque estén en 0');
});

test('codigoDeSalida: 1 solo si falta algo en la base', () => {
  assert.equal(codigoDeSalida(compararConteos({ fichadas: 1 }, { fichadas: 0 })), 1);
  assert.equal(codigoDeSalida(compararConteos({ fichadas: 1 }, { fichadas: 2 })), 0);
  assert.equal(codigoDeSalida(compararConteos({}, {})), 0);
});

test('después de migrar, la verificación marca SOLO lo del período corrupto', async () => {
  const base = crearBaseFalsa();
  const origen = leer();
  await migrar({ pool: base.pool, origen, aplicar: true });
  const filas = compararConteos(contarArchivos(origen), await contarBase(base.pool));
  const faltan = filas.filter((f) => f.estado === 'faltan').map((f) => f.tipo).sort();
  assert.deepEqual(faltan, ['empleadosPadron', 'padrones'], 'el padrón de P199903 (calendario corrupto) no se importó');
  assert.equal(codigoDeSalida(filas), 1);
  const texto = formatearVerificacion(filas, origen.errores);
  assert.match(texto, /padrones\s+3\s+2\s+✗ faltan 1/);
  assert.match(texto, /P199903/);
});

test('el informe de la migración trae archivos | importados | ya existían | omitidos | base y marca faltantes', async () => {
  const base = crearBaseFalsa();
  const informe = await migrar({ pool: base.pool, origen: leer(), aplicar: true });
  assert.deepEqual(Object.keys(informe.tipos.fichadas), ['archivos', 'importados', 'yaExistian', 'omitidos', 'base']);
  assert.deepEqual(informe.tipos.fichadas, { archivos: 5, importados: 5, yaExistian: 1, omitidos: 0, base: 5 });
  assert.deepEqual(informe.diferencias.map((d) => d.tipo).sort(), ['empleadosPadron', 'padrones']);
  const texto = formatearInforme(informe);
  assert.match(texto, /modo APLICAR/);
  assert.match(texto, /padrones\s+3\s+2\s+0\s+1\s+2\s+← faltan en la base/);
  assert.match(texto, /Errores \(1\)/);
  assert.match(texto, /Ignorados \(3\)/);
  assert.equal(base.estado.corridas[0].informe.errores, 1, 'la corrida queda registrada con su resumen');
});

test('el informe del ensayo lo dice y no marca faltantes', async () => {
  const informe = await migrar({ pool: crearBaseFalsa().pool, origen: leer() });
  const texto = formatearInforme(informe);
  assert.match(texto, /ENSAYO \(no se escribió nada\)/);
  assert.doesNotMatch(texto, /faltan en la base/);
});
