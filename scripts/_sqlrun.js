// Mini-runner de scripts .sql para oracledb (modo thin). Tooling de despliegue de la
// feature 044 (copiado de vickyart/scripts/_sqlrun.js) — no es parte del dominio.
//
// Reglas de partición:
//   - una línea que contiene sólo "/"  => cierra SIEMPRE la sentencia acumulada
//     (cubre todos los bloques PL/SQL y CREATE ... que terminan en "/").
//   - fuera de "modo bloque", ";" al final de línea cierra la sentencia.
//   - "modo bloque" se activa si lo acumulado empieza con BEGIN/DECLARE o con
//     CREATE [OR REPLACE] PACKAGE|PACKAGE BODY|PROCEDURE|FUNCTION|TRIGGER|TYPE.
//   - se ignoran: comentarios "--", líneas en blanco, SHOW ERRORS, SET ...,
//     SPOOL, PROMPT, WHENEVER, COLUMN, DEFINE, "/" al inicio sin nada acumulado.
//   - feature 044 (US5): `@@archivo.sql` (include de SQL*Plus/sqlcl, relativo al
//     archivo que lo contiene) se expande ANTES de partir, en `correrArchivo`. Así
//     deploy/db/01_instalacion_inicial.sql y 02_actualizar_codigo.sql corren igual por
//     oracledb (npm run db:instalar) que con sqlcl (el DBA en producción).
import fs from 'node:fs';
import path from 'node:path';

const INICIO_BLOQUE = /^\s*(BEGIN|DECLARE|CREATE\s+(OR\s+REPLACE\s+)?(PACKAGE(\s+BODY)?|PROCEDURE|FUNCTION|TRIGGER|TYPE(\s+BODY)?))\b/i;
const IGNORAR_LINEA = /^\s*(SHOW\s+ERR|SET\s+|SPOOL\b|PROMPT\b|WHENEVER\b|CONNECT\b|COLUMN\b|DEFINE\b|ALTER\s+SESSION\s+SET\s+CURRENT_SCHEMA)/i;
const INCLUDE = /^\s*@@\s*(\S+?)\s*;?\s*$/;

/**
 * Texto de `ruta` con cada línea `@@otro.sql` reemplazada por el contenido de ese archivo
 * (relativo a la carpeta del que lo incluye), recursivamente. Detecta ciclos.
 */
export function expandirIncludes(ruta, { leer = (r) => fs.readFileSync(r, 'utf8'), pila = [] } = {}) {
  const absoluta = path.resolve(ruta);
  if (pila.includes(absoluta)) {
    throw new Error(`include circular: ${[...pila, absoluta].map((p) => path.basename(p)).join(' -> ')}`);
  }
  const dir = path.dirname(absoluta);
  return leer(absoluta)
    .split(/\r?\n/)
    .map((linea) => {
      const m = INCLUDE.exec(linea);
      if (!m) return linea;
      const incluido = path.resolve(dir, m[1]);
      return `${expandirIncludes(incluido, { leer, pila: [...pila, absoluta] })}\n`;
    })
    .join('\n');
}

export function partirSql(texto) {
  const lineas = texto.split(/\r?\n/);
  const sentencias = [];
  let buf = [];
  let enBloque = false;

  const cerrar = () => {
    let s = buf.join('\n').trim();
    // Los bloques PL/SQL CONSERVAN su ";" de cierre (END;); el SQL simple no
    // lo lleva cuando se ejecuta por oracledb, y se le quita un comentario de
    // línea final ("...;  -- nota").
    if (!INICIO_BLOQUE.test(s)) s = s.replace(/;\s*(--[^\n]*)?\s*$/, '').trim();
    if (s) sentencias.push(s);
    buf = [];
    enBloque = false;
  };

  // "termina la sentencia": ";" al final, tolerando un comentario de línea
  // ("-- …") y/o espacios después. No se aplica dentro de un bloque PL/SQL.
  const terminaSentencia = (t) => /;\s*(--.*)?$/.test(t);

  for (const linea of lineas) {
    const t = linea.trim();
    if (t === '/') { if (buf.length) cerrar(); continue; }
    if (buf.length === 0 && (t === '' || t.startsWith('--') || IGNORAR_LINEA.test(t))) continue;
    if (buf.length === 0) {
      // primera línea real de una sentencia
      buf.push(linea);
      enBloque = INICIO_BLOQUE.test(buf.join('\n'));
      if (!enBloque && terminaSentencia(t)) cerrar();
      continue;
    }
    buf.push(linea);
    if (!enBloque) {
      enBloque = INICIO_BLOQUE.test(buf.join('\n'));
    }
    if (!enBloque && terminaSentencia(t)) cerrar();
  }
  if (buf.length) cerrar();
  return sentencias;
}

export async function correrArchivo(connection, ruta, { continuarConError = false } = {}) {
  const sentencias = partirSql(expandirIncludes(ruta));
  let ok = 0;
  const errores = [];
  for (const s of sentencias) {
    const etiqueta = s.replace(/\s+/g, ' ').slice(0, 90);
    try {
      await connection.execute(s);
      ok += 1;
      console.log(`  ✓ ${etiqueta}`);
    } catch (err) {
      const msg = err.message.split('\n')[0];
      errores.push({ etiqueta, msg });
      console.log(`  ✗ ${etiqueta}\n      ${msg}`);
      if (!continuarConError) throw err;
    }
  }
  return { ok, errores, total: sentencias.length };
}
