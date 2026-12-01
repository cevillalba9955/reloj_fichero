// Aplica uno o más .sql como DB_EMPLEADOS, en orden, imprime el resultado de los SELECT y
// muestra user_errors. Adaptado de vickyart/scripts/aplicar-sql.js (feature 044).
// Uso:  node --env-file=.env scripts/aplicar-sql.js <archivo.sql> [...]
//
// Para aplicar una migración de deploy/db/migraciones/ (o los packages que cambiaron) sin
// recrear las tablas: `db:desplegar` corre los DDL de db/ddl/, que empiezan con DROP TABLE.
// También sirve para `npm run db:verificar` (deploy/db/verificar.sql): los SELECT se imprimen.
import oracledb from 'oracledb';
import { correrArchivo } from './_sqlrun.js';

const archivos = process.argv.slice(2);
if (archivos.length === 0) {
  console.error('uso: node --env-file=.env scripts/aplicar-sql.js <archivo.sql> [...]');
  process.exit(2);
}

const conexion = await oracledb.getConnection({
  user: process.env.DB_EMPLEADOS_USER,
  password: process.env.DB_EMPLEADOS_PASSWORD,
  connectString: process.env.DB_EMPLEADOS_CONNECT_STRING,
});

// Los SELECT imprimen sus filas (para verificar.sql); el resto se ejecuta tal cual.
const ejecutor = {
  async execute(sentencia) {
    if (/^\s*SELECT\b/i.test(sentencia)) {
      const r = await conexion.execute(sentencia, [], { outFormat: oracledb.OUT_FORMAT_OBJECT });
      if (r.rows.length === 0) console.log('      (sin filas)');
      for (const fila of r.rows) console.log(`      ${Object.values(fila).join('  |  ')}`);
      return r;
    }
    return conexion.execute(sentencia);
  },
};

try {
  for (const a of archivos) {
    console.log(`  -- ${a}`);
    await correrArchivo(ejecutor, a);
  }
  const err = await conexion.execute(
    'SELECT name, type, line, text FROM user_errors ORDER BY name, sequence',
    [],
    { outFormat: oracledb.OUT_FORMAT_OBJECT },
  );
  if (err.rows.length) {
    console.log('\n  ✗ user_errors:');
    for (const e of err.rows) console.log(`    ${e.NAME} ${e.TYPE} L${e.LINE}: ${e.TEXT}`);
    process.exitCode = 1;
  } else {
    console.log('\n  ✓ sin errores de compilación');
  }
} finally {
  await conexion.close();
}
