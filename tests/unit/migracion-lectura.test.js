import { test } from 'node:test';
import assert from 'node:assert/strict';
import { join, basename } from 'node:path';
import { mkdtempSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { leerOrigen, contarArchivos } from '../../src/db/migracion-archivos.js';

// feature 044 (US2, T082) — Lectura de los archivos para la migración: un archivo ilegible se lista
// y el resto sigue; `.bak-*`, temporales y directorios viejos se ignoran (y se informan).

const FIX = join(import.meta.dirname, '..', 'fixtures', 'migracion');
const leer = () => leerOrigen({ dataDir: join(FIX, 'data'), configDir: join(FIX, 'config'), envFile: join(FIX, 'env-de-prueba') });

test('lee los tres períodos, vacaciones, configuración y parámetros del servicio', () => {
  const o = leer();
  assert.deepEqual(o.periodos.map((p) => p.periodo), ['199901', '199902', '199903']);
  const p1 = o.periodos[0].estado;
  assert.equal(p1.calendario.periodo, '199901');
  assert.equal(p1.correcciones.length, 3);
  assert.equal(p1.padron.empleados[1].nombre, 'Gómez, Iñaki', 'acentos y ñ intactos');
  assert.equal(o.periodos[1].estado.calendario.cerrado, true);
  assert.deepEqual(Object.keys(o.periodos[1].estado.informe).sort(), ['Q1', 'Q2']);
  assert.equal(Object.keys(o.vacaciones.legajos).length, 2);
  assert.deepEqual(Object.keys(o.configuracion).sort(), ['categorias', 'motivos-ausencia', 'roles', 'servicio', 'vacaciones']);
});

test('los parámetros del servicio salen del .env indicado; lo que no es editable (RRHH_ORACLE_*) no se migra', () => {
  const { servicio } = leer().configuracion;
  assert.equal(servicio.host, '10.9.9.9');
  assert.equal(servicio.port, 5010);
  assert.equal(servicio.tickIntervalMs, 120000);
  assert.equal(servicio.resumenPeriodo, 'QUINCENAL');
  assert.equal(servicio.timeoutMs, 5000, 'lo que falta en el .env toma el default');
  assert.ok(!('controlPort' in servicio));
  assert.ok(!JSON.stringify(servicio).includes('no-se-migra'));
});

test('un archivo ilegible se lista como error y no aborta la lectura', () => {
  const o = leer();
  assert.equal(o.errores.length, 1);
  assert.equal(basename(o.errores[0].archivo), 'calendario.json');
  assert.match(o.errores[0].archivo, /P199903/);
  assert.match(o.errores[0].motivo, /ilegible/);
  assert.ok(o.periodos[2].estado.padron, 'el resto del período corrupto se leyó igual (se decide al importar)');
});

test('respaldos (.bak-*), temporales y directorios viejos se ignoran y se informan', () => {
  const nombres = leer().ignorados.map((i) => `${basename(i.archivo)}:${i.motivo}`).sort();
  assert.deepEqual(nombres, ['calendario.json.tmp:respaldo', 'presentismo:no reconocido', 'vacaciones.json.bak-19990101-000000:respaldo']);
});

test('sin .env no se migran parámetros del servicio', () => {
  const o = leerOrigen({ dataDir: join(FIX, 'data'), configDir: join(FIX, 'config'), envFile: null });
  assert.ok(!('servicio' in o.configuracion));
});

test('configuración inválida: se lista como error y no se migra esa clave (las demás sí)', () => {
  const dir = mkdtempSync(join(tmpdir(), 'migracion-config-'));
  try {
    writeFileSync(join(dir, 'categorias.json'), JSON.stringify({ esquemaSemanal: [], modalidades: {}, categorias: {} }));
    writeFileSync(join(dir, 'roles.json'), JSON.stringify({ rolPorDefecto: 'lector', mapeo: {} }));
    const o = leerOrigen({ dataDir: join(FIX, 'data'), configDir: dir });
    assert.deepEqual(Object.keys(o.configuracion), ['roles']);
    const err = o.errores.find((e) => e.archivo.endsWith('categorias.json'));
    assert.match(err.motivo, /configuración inválida/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('contarArchivos: las fichadas con rawHex repetido cuentan una vez (como en la base)', () => {
  const c = contarArchivos(leer());
  assert.equal(c.fichadas, 5, '6 renglones, uno repetido por rawHex');
  assert.equal(c.periodos, 2, 'el período con calendario corrupto no cuenta como período');
  assert.equal(c.padrones, 3);
  assert.equal(c.configuracion, 5);
});

test('directorio de datos inexistente → error claro', () => {
  assert.throws(() => leerOrigen({ dataDir: join(FIX, 'no-existe'), configDir: FIX }), /No existe el directorio de datos/);
});
