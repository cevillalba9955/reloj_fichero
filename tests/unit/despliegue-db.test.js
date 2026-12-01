import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, readdirSync, existsSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, basename } from 'node:path';
import { listarDdl, listarPackages, prepararCrearEsquema } from '../../scripts/_despliegue.js';
import { partirSql, expandirIncludes } from '../../scripts/_sqlrun.js';

// feature 044 (T015; se amplía en T073) — Lógica pura del despliegue de DB_EMPLEADOS:
// orden de los DDL y de los packages, y preparación de 00_crear_esquema.sql.
// T073 (US5): 01/02 incluyen TODOS los DDL y packages en orden, la guarda de 01 va antes de
// cualquier DROP, y la expansión de `@@` del runner.

function raizTemporal(archivos) {
  const raiz = mkdtempSync(join(tmpdir(), 'despliegue-db-'));
  for (const [ruta, contenido] of Object.entries(archivos)) {
    const completa = join(raiz, ruta);
    mkdirSync(join(completa, '..'), { recursive: true });
    writeFileSync(completa, contenido);
  }
  return raiz;
}

test('listarDdl: solo .sql de db/ddl en orden numérico', () => {
  const raiz = raizTemporal({
    'db/ddl/02_fichadas.sql': '', 'db/ddl/01_periodos.sql': '', 'db/ddl/10_x.sql': '', 'db/ddl/.gitkeep': '', 'db/ddl/notas.md': '',
  });
  try {
    assert.deepEqual(listarDdl(raiz).map((r) => basename(r)), ['01_periodos.sql', '02_fichadas.sql', '10_x.sql']);
  } finally {
    rmSync(raiz, { recursive: true, force: true });
  }
});

test('listarDdl / listarPackages: sin carpeta devuelven []', () => {
  const raiz = raizTemporal({});
  try {
    assert.deepEqual(listarDdl(raiz), []);
    assert.deepEqual(listarPackages(raiz), []);
  } finally {
    rmSync(raiz, { recursive: true, force: true });
  }
});

test('listarPackages: TODAS las especificaciones antes que los cuerpos', () => {
  const raiz = raizTemporal({
    'db/plsql/pkg_b.pkb': '', 'db/plsql/pkg_a.pks': '', 'db/plsql/pkg_b.pks': '', 'db/plsql/pkg_a.pkb': '', 'db/plsql/.gitkeep': '',
  });
  try {
    assert.deepEqual(
      listarPackages(raiz).map((r) => basename(r)),
      ['pkg_a.pks', 'pkg_b.pks', 'pkg_a.pkb', 'pkg_b.pkb'],
    );
  } finally {
    rmSync(raiz, { recursive: true, force: true });
  }
});

test('prepararCrearEsquema: sin DEFINE ni "&", con la contraseña sustituida', () => {
  const sql = readFileSync(join(import.meta.dirname, '..', '..', 'deploy', 'db', '00_crear_esquema.sql'), 'utf8');
  const listo = prepararCrearEsquema(sql, 'Clave-segura_1');
  assert.doesNotMatch(listo, /^\s*DEFINE\b/im);
  assert.doesNotMatch(listo, /&pwd_db_empleados/);
  assert.match(listo, /IDENTIFIED BY "Clave-segura_1"/);
});

test('prepararCrearEsquema + partirSql: el script de esquema queda en sentencias ejecutables', () => {
  const sql = readFileSync(join(import.meta.dirname, '..', '..', 'deploy', 'db', '00_crear_esquema.sql'), 'utf8');
  const sentencias = partirSql(prepararCrearEsquema(sql, 'Clave-segura_1'));
  assert.ok(sentencias.some((s) => /^DECLARE/i.test(s) && /CREATE USER DB_EMPLEADOS/.test(s)), 'bloque de creación del usuario');
  assert.ok(sentencias.some((s) => /^GRANT CREATE SESSION/i.test(s)), 'grants de sistema');
  assert.ok(sentencias.some((s) => /^GRANT UNLIMITED TABLESPACE TO DB_EMPLEADOS/i.test(s)), 'cuota');
  assert.ok(sentencias.every((s) => !s.includes('&')), 'ninguna variable de sustitución pendiente');
});

test('prepararCrearEsquema rechaza contraseñas vacías o con " / &', () => {
  assert.throws(() => prepararCrearEsquema('x', ''), /obligatoria/);
  assert.throws(() => prepararCrearEsquema('x', 'ab"cd'), /no puede contener/);
  assert.throws(() => prepararCrearEsquema('x', 'ab&cd'), /no puede contener/);
});

test('los DROP TABLE solo existen en db/ddl/ (nunca en deploy/db/ ni en db/plsql/)', () => {
  const raiz = join(import.meta.dirname, '..', '..');
  const infractores = [];
  for (const sub of ['deploy/db', 'deploy/db/migraciones', 'db/plsql']) {
    const dir = join(raiz, sub);
    if (!existsSync(dir)) continue;
    for (const nombre of readdirSync(dir)) {
      if (!/\.(sql|pks|pkb)$/.test(nombre)) continue;
      const texto = readFileSync(join(dir, nombre), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '').replace(/--[^\n]*/g, '');
      if (/\bDROP\s+TABLE\b/i.test(texto)) infractores.push(`${sub}/${nombre}`);
    }
  }
  assert.deepEqual(infractores, [], 'DROP TABLE fuera de db/ddl/: pierde datos en una base ya instalada');
});

// --- T073 (US5): 01_instalacion_inicial.sql y 02_actualizar_codigo.sql ---------------------

const RAIZ = join(import.meta.dirname, '..', '..');
const DEPLOY = join(RAIZ, 'deploy', 'db');

// Rutas (relativas a la raíz, con "/") de las líneas `@@` de un script, en orden.
function includes(archivo) {
  return readFileSync(join(DEPLOY, archivo), 'utf8')
    .split(/\r?\n/)
    .map((l) => /^\s*@@\s*(\S+)/.exec(l)?.[1])
    .filter(Boolean)
    .map((r) => join(DEPLOY, r).slice(RAIZ.length + 1).replace(/\\/g, '/'));
}
const relativas = (rutas) => rutas.map((r) => r.slice(RAIZ.length + 1).replace(/\\/g, '/'));

test('01_instalacion_inicial.sql incluye TODOS los db/ddl/*.sql en orden y después delega en 02', () => {
  const inc = includes('01_instalacion_inicial.sql');
  assert.deepEqual(inc.filter((r) => r.startsWith('db/ddl/')), relativas(listarDdl(RAIZ)));
  assert.equal(inc.at(-1), 'deploy/db/02_actualizar_codigo.sql');
});

test('02_actualizar_codigo.sql incluye TODOS los packages (especificaciones antes que cuerpos) y verifica', () => {
  const inc = includes('02_actualizar_codigo.sql');
  assert.deepEqual(inc.filter((r) => r.startsWith('db/plsql/')), relativas(listarPackages(RAIZ)));
  assert.equal(inc.at(-1), 'deploy/db/verificar.sql');
  assert.doesNotMatch(readFileSync(join(DEPLOY, '02_actualizar_codigo.sql'), 'utf8'), /db\/ddl\//, '02 no toca tablas');
});

test('01: la guarda (aborta si hay tablas TM_*) es la PRIMERA sentencia, antes de cualquier DROP', () => {
  const sentencias = partirSql(expandirIncludes(join(DEPLOY, '01_instalacion_inicial.sql')));
  const guarda = sentencias[0];
  assert.match(guarda, /^DECLARE/);
  assert.match(guarda, /user_tables/i);
  assert.match(guarda, /TM\\_%/);
  assert.match(guarda, /-20901/);
  const primerDrop = sentencias.findIndex((s) => /DROP TABLE/i.test(s));
  assert.ok(primerDrop > 0, 'los DROP (de db/ddl) vienen después de la guarda');
  assert.ok(sentencias.some((s) => /CREATE OR REPLACE PACKAGE BODY PKG_CONFIGURACION/i.test(s)), 'incluye los packages vía 02');
  assert.match(sentencias.at(-1), /^DECLARE[\s\S]*-20912/, 'termina con la verificación');
});

test('verificar.sql enumera todas las tablas TM_* de db/ddl', () => {
  const ddl = listarDdl(RAIZ).map((r) => readFileSync(r, 'utf8')).join('\n');
  const tablas = [...ddl.matchAll(/CREATE TABLE (tm_[a-z_]+)/gi)].map((m) => m[1].toUpperCase());
  const verificar = readFileSync(join(DEPLOY, 'verificar.sql'), 'utf8');
  const faltan = tablas.filter((t) => !verificar.includes(`'${t}'`));
  assert.deepEqual(faltan, [], 'tablas sin verificar');
  assert.match(verificar, new RegExp(`exigir\\(n, ${tablas.length},`), 'el mínimo exigido coincide con la cantidad de tablas');
});

test('expandirIncludes: @@ relativo al archivo que incluye, anidado, y detecta ciclos', () => {
  const raiz = raizTemporal({
    'a/principal.sql': 'SELECT 1 FROM dual;\n@@sub/uno.sql\n@@../b/dos.sql',
    'a/sub/uno.sql': 'SELECT 2 FROM dual;',
    'b/dos.sql': '@@tres.sql',
    'b/tres.sql': 'SELECT 3 FROM dual;',
    'c/x.sql': '@@y.sql',
    'c/y.sql': '@@x.sql',
  });
  try {
    assert.deepEqual(partirSql(expandirIncludes(join(raiz, 'a', 'principal.sql'))), ['SELECT 1 FROM dual', 'SELECT 2 FROM dual', 'SELECT 3 FROM dual']);
    assert.throws(() => expandirIncludes(join(raiz, 'c', 'x.sql')), /include circular: x\.sql -> y\.sql -> x\.sql/);
  } finally {
    rmSync(raiz, { recursive: true, force: true });
  }
});

test('partirSql ignora COLUMN y DEFINE (comandos de SQL*Plus de verificar.sql / 01)', () => {
  assert.deepEqual(partirSql('COLUMN name FORMAT A28\nSET DEFINE OFF\nDEFINE x = 1\nSELECT 1 FROM dual;'), ['SELECT 1 FROM dual']);
});
