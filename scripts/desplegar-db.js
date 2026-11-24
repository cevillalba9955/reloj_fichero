// Despliegue de la base DB_EMPLEADOS (feature 044) contra una base de DESARROLLO/PRUEBA.
// Uso:  node --env-file=.env --import ./scripts/_conexion.js scripts/desplegar-db.js [opción]
//
//   (sin opción)     DDL de db/ddl/*.sql y packages de db/plsql/ — DESTRUCTIVO: los DDL
//                    empiezan con DROP TABLE (equivale a `npm run db:desplegar` de vickyart).
//   --crear-esquema  Como DBA (DB_ADMIN_USER/DB_ADMIN_PASSWORD): crea/asegura el usuario
//                    DB_EMPLEADOS y sus grants (deploy/db/00_crear_esquema.sql).
//   --instalar       Instalación inicial: igual que sin opción, pero ABORTA si el esquema ya
//                    tiene tablas (no borra datos). Para actualizar usar --solo-codigo o una
//                    migración de deploy/db/migraciones/ con scripts/aplicar-sql.js.
//   --solo-codigo    Solo los packages (CREATE OR REPLACE, no destructivo): lo que hace
//                    02_actualizar_codigo.sql.
//
// Las bases de producción las despliega el DBA con sqlcl y los scripts de deploy/db/
// (docs/despliegue-bd.md). scripts/_conexion.js exige --confirmar-base si el destino no
// es local.
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import oracledb from 'oracledb';
import { correrArchivo, partirSql } from './_sqlrun.js';
import { listarDdl, listarPackages, prepararCrearEsquema } from './_despliegue.js';

const RAIZ = join(import.meta.dirname, '..');
const args = new Set(process.argv.slice(2));
const modo = ['--crear-esquema', '--instalar', '--solo-codigo'].find((o) => args.has(o)) ?? 'completo';

const connectString = process.env.DB_EMPLEADOS_CONNECT_STRING;
const faltantes = ['DB_EMPLEADOS_CONNECT_STRING', 'DB_EMPLEADOS_USER', 'DB_EMPLEADOS_PASSWORD']
  .concat(modo === '--crear-esquema' ? ['DB_ADMIN_USER', 'DB_ADMIN_PASSWORD'] : [])
  .filter((n) => !process.env[n]);
if (faltantes.length > 0) {
  console.error(`Faltan variables de entorno: ${faltantes.join(', ')}`);
  process.exit(2);
}

async function crearEsquema() {
  console.log('### Esquema DB_EMPLEADOS (como DBA)\n');
  const admin = await oracledb.getConnection({
    user: process.env.DB_ADMIN_USER,
    password: process.env.DB_ADMIN_PASSWORD,
    connectString,
  });
  try {
    const sql = prepararCrearEsquema(readFileSync(join(RAIZ, 'deploy', 'db', '00_crear_esquema.sql'), 'utf8'), process.env.DB_EMPLEADOS_PASSWORD);
    for (const sentencia of partirSql(sql)) {
      await admin.execute(sentencia);
      console.log(`  ✓ ${sentencia.replace(/\s+/g, ' ').slice(0, 90)}`);
    }
  } finally {
    await admin.close();
  }
}

async function conectarComoEsquema() {
  return oracledb.getConnection({
    user: process.env.DB_EMPLEADOS_USER,
    password: process.env.DB_EMPLEADOS_PASSWORD,
    connectString,
  });
}

async function guardaEsquemaVacio(conexion) {
  const r = await conexion.execute("SELECT COUNT(*) AS n FROM user_tables WHERE table_name LIKE 'TM\\_%' ESCAPE '\\'", [], { outFormat: oracledb.OUT_FORMAT_OBJECT });
  if (r.rows[0].N > 0) {
    console.error(
      `ABORTADO: ${process.env.DB_EMPLEADOS_USER} ya tiene ${r.rows[0].N} tablas TM_*; la instalación inicial las BORRARÍA.\n` +
      'Para actualizar usá --solo-codigo (packages) o una migración numerada (docs/despliegue-bd.md).',
    );
    process.exit(3);
  }
}

async function desplegarDdl(conexion) {
  const archivos = listarDdl(RAIZ);
  if (archivos.length === 0) console.log('  (sin DDL en db/ddl/ todavía)');
  for (const archivo of archivos) {
    console.log(`  -- ${archivo.slice(RAIZ.length + 1)}`);
    await correrArchivo(conexion, archivo);
  }
}

async function desplegarPackages(conexion) {
  const archivos = listarPackages(RAIZ);
  if (archivos.length === 0) console.log('  (sin packages en db/plsql/ todavía)');
  for (const archivo of archivos) {
    console.log(`  -- ${archivo.slice(RAIZ.length + 1)}`);
    await correrArchivo(conexion, archivo, { continuarConError: true });
  }
}

async function mostrarErroresDeCompilacion(conexion) {
  const err = await conexion.execute(
    'SELECT name, type, line, text FROM user_errors ORDER BY name, sequence',
    [],
    { outFormat: oracledb.OUT_FORMAT_OBJECT },
  );
  if (err.rows.length === 0) {
    console.log('\n  ✓ sin errores de compilación');
    return;
  }
  console.log('\n  ✗ user_errors:');
  for (const e of err.rows) console.log(`    ${e.NAME} ${e.TYPE} L${e.LINE}: ${e.TEXT}`);
  process.exitCode = 1;
}

if (modo === '--crear-esquema') {
  await crearEsquema();
} else {
  console.log(`### Despliegue de DB_EMPLEADOS (${modo})\n`);
  const conexion = await conectarComoEsquema();
  try {
    if (modo === '--instalar') await guardaEsquemaVacio(conexion);
    if (modo !== '--solo-codigo') await desplegarDdl(conexion);
    await desplegarPackages(conexion);
    await mostrarErroresDeCompilacion(conexion);
  } finally {
    await conexion.close();
  }
}
