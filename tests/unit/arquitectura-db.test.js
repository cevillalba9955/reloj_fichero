import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readdirSync, readFileSync, statSync, existsSync } from 'node:fs';
import { join, relative, sep } from 'node:path';

// feature 044 (T019) — Guardas de arquitectura (Principio II y VI):
//  1. Ningún archivo de `src/` ni de `frontend/src/` fuera de `src/db/` importa `oracledb`
//     (todo SQL y toda llamada a un package vive en `src/db/`; `scripts/` es tooling).
//  2. Los packages PL/SQL de `db/plsql/` son solo persistencia: sin COMMIT ni ROLLBACK
//     (salvo `ROLLBACK TO SAVEPOINT`) y sin términos de reglas de dominio.

const RAIZ = join(import.meta.dirname, '..', '..');

function archivos(dir, extensiones, acc = []) {
  if (!existsSync(dir)) return acc;
  for (const nombre of readdirSync(dir)) {
    if (nombre === 'node_modules' || nombre === 'dist') continue;
    const ruta = join(dir, nombre);
    if (statSync(ruta).isDirectory()) archivos(ruta, extensiones, acc);
    else if (extensiones.some((e) => nombre.endsWith(e))) acc.push(ruta);
  }
  return acc;
}

const IMPORTA_ORACLEDB = /\bfrom\s+['"]oracledb['"]|\bimport\(\s*['"]oracledb['"]\s*\)|\brequire\(\s*['"]oracledb['"]\s*\)|\bimport\s+['"]oracledb['"]/;

test('ningún archivo fuera de src/db/ (ni el frontend) importa oracledb', () => {
  const candidatos = [
    ...archivos(join(RAIZ, 'src'), ['.js', '.mjs']),
    ...archivos(join(RAIZ, 'frontend', 'src'), ['.js', '.jsx']),
  ].filter((f) => !relative(RAIZ, f).startsWith(`src${sep}db${sep}`));
  const infractores = candidatos.filter((f) => IMPORTA_ORACLEDB.test(readFileSync(f, 'utf8'))).map((f) => relative(RAIZ, f));
  assert.deepEqual(infractores, [], `importan oracledb fuera de src/db/: ${infractores.join(', ')}`);
});

function sinComentarios(plsql) {
  return plsql.replace(/\/\*[\s\S]*?\*\//g, '').replace(/--[^\n]*/g, '');
}

const PROHIBIDO_TRANSACCION = /\bCOMMIT\b|\bROLLBACK\b(?!\s+TO\b)/i;
const TERMINOS_DE_DOMINIO = /esquemaSemanal|resolverModalidad|aperturaOficial|cierreOficial|margenAperturaMin|margenCierreMin|tipoPago/i;

test('los packages PL/SQL no hacen COMMIT/ROLLBACK ni contienen reglas de dominio', () => {
  const pkb = archivos(join(RAIZ, 'db', 'plsql'), ['.pkb', '.pks']);
  const infracciones = [];
  for (const f of pkb) {
    const texto = sinComentarios(readFileSync(f, 'utf8'));
    if (PROHIBIDO_TRANSACCION.test(texto)) infracciones.push(`${relative(RAIZ, f)}: COMMIT/ROLLBACK (la transacción es del llamador)`);
    if (TERMINOS_DE_DOMINIO.test(texto)) infracciones.push(`${relative(RAIZ, f)}: término de regla de dominio`);
  }
  assert.deepEqual(infracciones, []);
});
