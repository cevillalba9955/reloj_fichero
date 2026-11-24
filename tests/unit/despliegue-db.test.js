import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, readdirSync, existsSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, basename } from 'node:path';
import { listarDdl, listarPackages, prepararCrearEsquema } from '../../scripts/_despliegue.js';
import { partirSql } from '../../scripts/_sqlrun.js';

// feature 044 (T015; se amplía en T073) — Lógica pura del despliegue de DB_EMPLEADOS:
// orden de los DDL y de los packages, y preparación de 00_crear_esquema.sql.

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
