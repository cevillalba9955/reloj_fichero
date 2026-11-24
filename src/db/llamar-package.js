// feature 044 — Llamada a un procedimiento de un package de DB_EMPLEADOS vía node-oracledb.
// Es el único lugar que conoce el formato de binds del driver (CLOB de entrada, salidas
// CLOB/string/number/boolean), así los adaptadores de `src/db/` solo hablan en JSON y
// valores simples (contracts/packages-plsql.md). No abre ni cierra conexiones: recibe la
// que le da `pool.ejecutar(fn)`, que además hace el COMMIT/ROLLBACK.
//
// El nombre del procedimiento y de los parámetros se validan como identificadores SQL
// (nunca se interpolan valores de usuario en el bloque: los valores viajan como binds).

const IDENT = /^[A-Za-z][A-Za-z0-9_$#]*$/;
const PROCEDIMIENTO = /^[A-Za-z][A-Za-z0-9_$#]*\.[A-Za-z][A-Za-z0-9_$#]*$/;

const TAM_STRING_SALIDA = 4000;

function validarNombres(procedimiento, entradas, salidas) {
  if (!PROCEDIMIENTO.test(procedimiento ?? '')) {
    throw new Error(`llamarPackage: procedimiento inválido "${procedimiento}" (se espera PACKAGE.procedimiento)`);
  }
  for (const nombre of [...Object.keys(entradas), ...Object.keys(salidas)]) {
    if (!IDENT.test(nombre)) throw new Error(`llamarPackage: parámetro inválido "${nombre}"`);
  }
}

function bindEntrada(valor, driver) {
  if (valor !== null && typeof valor === 'object' && 'clob' in valor) {
    return { val: valor.clob, type: driver.DB_TYPE_CLOB };
  }
  return valor;
}

function bindSalida(tipo, driver) {
  switch (tipo) {
    case 'clob': return { dir: driver.BIND_OUT, type: driver.DB_TYPE_CLOB };
    case 'string': return { dir: driver.BIND_OUT, type: driver.DB_TYPE_VARCHAR, maxSize: TAM_STRING_SALIDA };
    case 'number':
    case 'boolean': return { dir: driver.BIND_OUT, type: driver.DB_TYPE_NUMBER };
    default: throw new Error(`llamarPackage: tipo de salida desconocido "${tipo}"`);
  }
}

// Un CLOB de salida llega como Lob (driver real) o como string (conexiones falsas de test).
async function leerSalida(valor, tipo) {
  if (valor === null || valor === undefined) return null;
  if (tipo === 'boolean') return valor === 1 || valor === true;
  if (tipo === 'clob' && typeof valor !== 'string') {
    try {
      return await valor.getData();
    } finally {
      valor.destroy?.();
    }
  }
  return valor;
}

/**
 * @param {object} conexion  conexión de `pool.ejecutar(fn)`
 * @param {object} driver    módulo `oracledb` (constantes de tipos de bind)
 * @param {{ procedimiento: string, entradas?: object, salidas?: object }} llamada
 *   - `entradas`: `{ p_nombre: valor | { clob: string } | null }`
 *   - `salidas`:  `{ p_nombre: 'clob' | 'string' | 'number' | 'boolean' }`
 * @returns {Promise<object>} `{ p_nombre: valor }` para cada salida (clob → string|null,
 *   number → number, boolean → boolean).
 */
export async function llamarPackage(conexion, driver, { procedimiento, entradas = {}, salidas = {} }) {
  validarNombres(procedimiento, entradas, salidas);

  const binds = {};
  const argumentos = [];
  const locales = [];
  const asignaciones = [];

  for (const [nombre, valor] of Object.entries(entradas)) {
    binds[nombre] = bindEntrada(valor, driver);
    argumentos.push(`${nombre} => :${nombre}`);
  }
  for (const [nombre, tipo] of Object.entries(salidas)) {
    binds[nombre] = bindSalida(tipo, driver);
    if (tipo === 'boolean') {
      // PL/SQL BOOLEAN no se puede bindear: variable local + asignación 1/0 al bind.
      locales.push(`l_${nombre} BOOLEAN;`);
      argumentos.push(`${nombre} => l_${nombre}`);
      asignaciones.push(`:${nombre} := CASE WHEN l_${nombre} THEN 1 ELSE 0 END;`);
    } else {
      argumentos.push(`${nombre} => :${nombre}`);
    }
  }

  const llamada = `${procedimiento}(${argumentos.join(', ')});`;
  const sql = locales.length > 0
    ? `DECLARE ${locales.join(' ')} BEGIN ${llamada} ${asignaciones.join(' ')} END;`
    : `BEGIN ${llamada} END;`;

  const resultado = await conexion.execute(sql, binds);

  const salida = {};
  for (const [nombre, tipo] of Object.entries(salidas)) {
    // eslint-disable-next-line no-await-in-loop
    salida[nombre] = await leerSalida(resultado.outBinds?.[nombre], tipo);
  }
  return salida;
}
