// Verificación de la migración (feature 044, US2, T089): cuenta por tipo de dato en los archivos y
// en la base, y marca diferencias. Solo lee.
//
//   npm run db:verificar-migracion [-- --data-dir ./data --config-dir ./config --env-file ./.env]
//
// "faltan"  = la base tiene MENOS que los archivos → diferencia real, termina con código 1.
// "sobran"  = la base tiene MÁS (datos cargados después del corte) → aviso, no es error.
import { existsSync } from 'node:fs';
import { resolve } from 'node:path';
import { parseArgs } from 'node:util';
import { pathToFileURL } from 'node:url';
import { leerOrigen, contarArchivos, contarBase, compararConteos } from '../src/db/migracion-archivos.js';

export function formatearVerificacion(filas, errores = []) {
  const lineas = [`${'tipo'.padEnd(24)}${'archivos'.padStart(10)}${'base'.padStart(10)}  estado`];
  for (const f of filas) {
    const estado = f.estado === 'ok' ? 'OK' : f.estado === 'faltan' ? `✗ faltan ${f.archivos - f.base}` : `aviso: ${f.base - f.archivos} más en la base`;
    lineas.push(`${f.tipo.padEnd(24)}${String(f.archivos).padStart(10)}${String(f.base).padStart(10)}  ${estado}`);
  }
  if (errores.length > 0) {
    lineas.push('', `Archivos ilegibles o inválidos (${errores.length}), no se cuentan:`);
    for (const e of errores) lineas.push(`  ✗ ${e.archivo}: ${e.motivo}`);
  }
  return lineas.join('\n');
}

/** Código de salida: 1 si falta algo en la base, 0 si no. */
export function codigoDeSalida(filas) {
  return filas.some((f) => f.estado === 'faltan') ? 1 : 0;
}

async function main() {
  const { values } = parseArgs({
    options: {
      'data-dir': { type: 'string', default: './data' },
      'config-dir': { type: 'string', default: './config' },
      'env-file': { type: 'string' },
    },
    strict: true,
  });
  const envFile = values['env-file'] ?? (existsSync('./.env') ? './.env' : null);
  const origen = leerOrigen({ dataDir: resolve(values['data-dir']), configDir: resolve(values['config-dir']), envFile: envFile ? resolve(envFile) : null });

  const { readDbEmpleadosConfig } = await import('../src/db/config-empleados.js');
  const { crearPool } = await import('../src/db/pool.js');
  const pool = crearPool({ config: readDbEmpleadosConfig(process.env) });
  try {
    const filas = compararConteos(contarArchivos(origen), await contarBase(pool));
    console.log(`\n${formatearVerificacion(filas, origen.errores)}`);
    process.exitCode = codigoDeSalida(filas);
    console.log(process.exitCode === 0 ? '\n✓ Sin diferencias de conteo (archivos ⊆ base).' : '\n✗ Hay datos de los archivos que no están en la base.');
  } finally {
    await pool.cerrar();
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main().catch((err) => {
    console.error(err.message);
    process.exitCode = 1;
  });
}
