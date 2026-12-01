// Migración ÚNICA de los archivos JSON (data/ y config/) a DB_EMPLEADOS (feature 044, US2, T088).
//
//   npm run db:migrar-archivos                       ensayo: lee archivos y base, NO escribe datos
//   npm run db:migrar-archivos -- --aplicar          importa (idempotente: se puede repetir)
//
// Opciones: --data-dir <dir> (default ./data), --config-dir <dir> (default ./config),
//           --env-file <archivo> (parámetros del servicio a migrar; default ./.env si existe).
// Nunca modifica ni borra los archivos de origen (FR-012). Cada corrida queda registrada en
// TM_MIGRACION_ARCHIVOS. Termina con código 1 si hubo errores o si faltan datos en la base.
// Con --aplicar contra una base no local pide --confirmar-base (scripts/_conexion.js).
import { existsSync } from 'node:fs';
import { resolve } from 'node:path';
import { parseArgs } from 'node:util';
import { readDbEmpleadosConfig } from '../src/db/config-empleados.js';
import { crearPool } from '../src/db/pool.js';
import { leerOrigen, migrar, formatearInforme } from '../src/db/migracion-archivos.js';

const { values } = parseArgs({
  options: {
    aplicar: { type: 'boolean', default: false },
    ensayo: { type: 'boolean', default: false },
    'data-dir': { type: 'string', default: './data' },
    'config-dir': { type: 'string', default: './config' },
    'env-file': { type: 'string' },
  },
  strict: true,
});
if (values.aplicar && values.ensayo) {
  console.error('Elegí --ensayo o --aplicar, no los dos.');
  process.exit(2);
}

const envFile = values['env-file'] ?? (existsSync('./.env') ? './.env' : null);
const origen = leerOrigen({
  dataDir: resolve(values['data-dir']),
  configDir: resolve(values['config-dir']),
  envFile: envFile ? resolve(envFile) : null,
});

const pool = crearPool({ config: readDbEmpleadosConfig(process.env) });
try {
  const informe = await migrar({ pool, origen, aplicar: values.aplicar });
  console.log(`\n${formatearInforme(informe)}`);
  const faltan = informe.modo === 'aplicar' && informe.diferencias.some((d) => d.estado === 'faltan');
  if (informe.modo === 'ensayo') {
    console.log('\nEnsayo terminado. Para importar: npm run db:migrar-archivos -- --aplicar');
  } else if (!faltan && informe.errores.length === 0) {
    console.log('\n✓ Migración completa: la base tiene todo lo de los archivos. Verificar con npm run db:verificar-migracion');
  }
  if (informe.errores.length > 0 || faltan) process.exitCode = 1;
} catch (err) {
  console.error(`\n✗ La migración se interrumpió: ${err.message}\n  Lo ya importado quedó guardado; volver a correrla completa lo que falta.`);
  process.exitCode = 1;
} finally {
  await pool.cerrar();
}
