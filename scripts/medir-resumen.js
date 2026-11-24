// Mide GET /api/resumen-periodo (la pantalla más pesada) con N legajos (500 por defecto) en modo
// archivo vs modo Oracle, con la MISMA carga de datos. Feature 044, T103: sirve para medir antes y
// después de optimizar el patrón N+1 del cálculo. Tooling, no es parte del dominio.
//
// SEGURIDAD: siembra y luego BORRA el padrón, las fichadas y el estado del mes en curso en la base.
// Por eso exige DB_EMPLEADOS_PRUEBAS=1 y se niega a correr si la base ya tiene ese período.
// Uso: node --env-file=.env.db-dev scripts/medir-resumen.js   (N_LEGAJOS=500 por defecto)
if (process.env.DB_EMPLEADOS_PRUEBAS !== '1') {
  console.error('Exige DB_EMPLEADOS_PRUEBAS=1 (siembra y borra datos del mes en curso en la base).');
  process.exit(2);
}
import { createServer } from 'node:http';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const R = new URL('../', import.meta.url).href;
const { crearApp } = await import(`${R}src/web/server.js`);
const { crearPersistencia } = await import(`${R}src/db/fabrica-persistencia.js`);
const { crearPool } = await import(`${R}src/db/pool.js`);
const { readDbEmpleadosConfig } = await import(`${R}src/db/config-empleados.js`);
const { generarCalendario, mesActualPeriodo } = await import(`${R}src/presentismo/domain/calendario-mes.js`);
const { rolesPermisivoPath } = await import(`${R}tests/helpers/acl-entorno.js`);

const PERIODO = mesActualPeriodo();
const N = Number(process.env.N_LEGAJOS ?? 500);
const HOY = `${PERIODO.slice(0, 4)}-${PERIODO.slice(4)}-24`;
const dirArchivo = mkdtempSync(join(tmpdir(), 'bench-archivo-'));
const logDir = mkdtempSync(join(tmpdir(), 'bench-log-'));

const envBase = (modo, extra = {}) => ({
  ...process.env,
  PRESENTISMO_PERSISTENCIA: modo,
  PRESENTISMO_REPO_DIR: dirArchivo,
  PRESENTISMO_LOG_DIR: logDir,
  PRESENTISMO_CATEGORIAS_CONFIG: './config/categorias.json',
  ACL_ROLES_CONFIG: rolesPermisivoPath(),
  PRESENTISMO_HOY: HOY,
  PRESENTISMO_RESUMEN_PERIODO: 'MENSUAL',
  ...extra,
});

// --- carga de datos idéntica en ambos modos --------------------------------------------------
async function sembrar(persistencia) {
  await persistencia.repo.guardarCalendario(generarCalendario(PERIODO, new Set([1, 2, 3, 4, 5])));
  await persistencia.padron.guardarSnapshot({
    periodo: PERIODO,
    empleados: Array.from({ length: N }, (_, i) => ({ legajo: 100000 + i, codigoCategoria: i % 2 ? 'PROD' : 'ADMIN', nombre: `Empleado ${i}`, fechaIngreso: '2015-03-02' })),
    vista: 'bench',
  });
  const fichadas = [];
  for (let i = 0; i < N; i++) {
    for (let d = 1; d <= 23; d++) {
      const fecha = `${PERIODO.slice(0, 4)}-${PERIODO.slice(4)}-${String(d).padStart(2, '0')}`;
      fichadas.push({ legajo: 100000 + i, fecha, hora: '07:02:10', metodo: 'rostro', rawHex: `B${i}-${d}-E` });
      fichadas.push({ legajo: 100000 + i, fecha, hora: '16:03:40', metodo: 'rostro', rawHex: `B${i}-${d}-S` });
    }
  }
  for (let i = 0; i < fichadas.length; i += 1000) {
    await persistencia.fichadasWriter.registrarPeriodo({ periodo: PERIODO, fichadas: fichadas.slice(i, i + 1000) });
  }
  // algunas correcciones y justificaciones para que el cálculo las consulte
  for (let i = 0; i < 50; i++) {
    await persistencia.repo.guardarCorreccion({ periodo: PERIODO, legajo: 100000 + i, fecha: `${PERIODO.slice(0, 4)}-${PERIODO.slice(4)}-05`, entrada: '08:00', salida: '16:00', motivo: 'bench' });
  }
  return fichadas.length;
}

async function medir(modo) {
  const app = crearApp({ env: envBase(modo) });
  const srv = createServer((req, res) => app(req, res).catch((e) => { res.writeHead(500); res.end(String(e)); }));
  await new Promise((r) => srv.listen(0, '127.0.0.1', r));
  const base = `http://127.0.0.1:${srv.address().port}`;
  const tiempos = [];
  let filas = null;
  let status = null;
  for (let i = 0; i < 3; i++) {
    const t0 = performance.now();
    const res = await fetch(`${base}/api/resumen-periodo?periodo=${PERIODO}`);
    const cuerpo = await res.json();
    tiempos.push(Math.round(performance.now() - t0));
    status = res.status;
    filas = cuerpo.filas?.length ?? cuerpo.legajos?.length ?? cuerpo.error?.mensaje ?? Object.keys(cuerpo).join(',');
  }
  srv.close();
  await app.cerrar();
  return { modo, status, filas, tiempos };
}

const pool = crearPool({ config: readDbEmpleadosConfig(process.env) });
const limpiarOracle = () => pool.ejecutar(async (conn) => {
  for (const t of ['TM_CORRECCIONES', 'TM_PAUSAS', 'TM_JUSTIFICACIONES', 'TM_INFORMES_CIERRE', 'TM_PERIODOS', 'TM_FICHADAS']) {
    await conn.execute(`DELETE FROM ${t} WHERE periodo = :p`, { p: PERIODO });
  }
  await conn.execute('DELETE FROM tm_padron_periodo WHERE periodo = :p', { p: PERIODO });
});
try {
  const previo = await pool.ejecutar(async (conn) => (await conn.execute('SELECT COUNT(*) FROM tm_periodos WHERE periodo = :p', { p: PERIODO })).rows[0][0]);
  if (previo > 0) throw new Error(`la base ya tiene el período ${PERIODO}: no se mide para no borrar datos reales`);

  const resultados = [];
  for (const modo of ['archivo', 'oracle']) {
    const env = envBase(modo);
    const p = crearPersistencia({ env });
    const t0 = performance.now();
    const n = await sembrar(p);
    console.log(`[${modo}] carga: ${n} fichadas + padrón de ${N} en ${Math.round(performance.now() - t0)} ms`);
    await p.cerrar();
    resultados.push(await medir(modo));
  }
  console.log(`\nGET /api/resumen-periodo — ${N} legajos, ~${N * 46} fichadas, período ${PERIODO}`);
  for (const r of resultados) console.log(`  ${r.modo.padEnd(8)} HTTP ${r.status}  filas=${r.filas}  tiempos(ms)=${r.tiempos.join(' / ')}`);
} finally {
  await limpiarOracle();
  await pool.cerrar();
  rmSync(dirArchivo, { recursive: true, force: true });
  rmSync(logDir, { recursive: true, force: true });
}
