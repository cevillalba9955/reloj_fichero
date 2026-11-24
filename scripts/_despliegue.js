// Lógica pura (sin base de datos) del despliegue de DB_EMPLEADOS, separada de
// scripts/desplegar-db.js para poder probarla (tests/unit/despliegue-db.test.js).
// feature 044. No es parte del dominio.
import { readdirSync, existsSync } from 'node:fs';
import { join } from 'node:path';

/** Archivos `db/ddl/*.sql` en orden numérico (01_, 02_, …): el orden del nombre es el de despliegue. */
export function listarDdl(raiz) {
  const dir = join(raiz, 'db', 'ddl');
  if (!existsSync(dir)) return [];
  return readdirSync(dir).filter((n) => n.endsWith('.sql')).sort().map((n) => join(dir, n));
}

/**
 * Packages de `db/plsql/`: TODAS las especificaciones (`.pks`) primero y después los cuerpos
 * (`.pkb`), cada grupo ordenado por nombre. Así ningún cuerpo falla por depender de la
 * especificación de otro package que todavía no se creó.
 */
export function listarPackages(raiz) {
  const dir = join(raiz, 'db', 'plsql');
  if (!existsSync(dir)) return [];
  const nombres = readdirSync(dir);
  const por = (ext) => nombres.filter((n) => n.endsWith(ext)).sort().map((n) => join(dir, n));
  return [...por('.pks'), ...por('.pkb')];
}

/**
 * Prepara `deploy/db/00_crear_esquema.sql` para correrlo por oracledb (que no entiende
 * SQL*Plus): quita los `DEFINE` y sustituye `&pwd_db_empleados` por la contraseña.
 * Rechaza contraseñas con `"` o `&`, que romperían el `IDENTIFIED BY "…"`.
 */
export function prepararCrearEsquema(sql, password) {
  if (typeof password !== 'string' || password === '') {
    throw new Error('DB_EMPLEADOS_PASSWORD es obligatoria para crear el esquema');
  }
  if (/["&]/.test(password)) {
    throw new Error('DB_EMPLEADOS_PASSWORD no puede contener " ni & (se interpolaría en el CREATE USER)');
  }
  return sql
    .split(/\r?\n/)
    .filter((linea) => !/^\s*DEFINE\b/i.test(linea))
    .join('\n')
    .replaceAll('&pwd_db_empleados', password);
}
