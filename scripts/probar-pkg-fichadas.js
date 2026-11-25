// Pruebas de PKG_FICHADAS y del repositorio Oracle de fichadas contra una base REAL
// (feature 044, T021, contracts/packages-plsql.md). Cubre: alta, dedupe por raw_hex
// (entre llamadas y dentro de un mismo lote), fichadas sin rawHex, no imputables,
// orden y filtros de lectura, lote grande (CLOB), integridad (índice único) y shape guard.
// Usa períodos de prueba (209911/209912) y deja la tabla como la encontró: borra lo que crea.
// Uso: npm run db:probar   (o)   node --env-file=.env --import ./scripts/_conexion.js scripts/probar-pkg-fichadas.js
import { readDbEmpleadosConfig } from '../src/db/config-empleados.js';
import { crearPool } from '../src/db/pool.js';
import { createOracleFichadasRepository } from '../src/db/oracle-fichadas-repository.js';
import { llamarPackage } from '../src/db/llamar-package.js';
import { FormaInvalidaError, IntegridadError } from '../src/db/errores.js';

const PERIODO = '209912';
const OTRO_PERIODO = '209911';

let pasados = 0;
let fallidos = 0;
function check(nombre, condicion, detalle = '') {
  if (condicion) { pasados += 1; console.log(`  ✓ ${nombre}`); }
  else { fallidos += 1; console.log(`  ✗ ${nombre}${detalle ? ` — ${detalle}` : ''}`); }
}

const pool = crearPool({ config: readDbEmpleadosConfig(process.env) });
const repo = createOracleFichadasRepository({ pool });

const f = (rawHex, extra = {}) => ({ legajo: 7, fecha: '2099-12-01', hora: '07:00:00', metodo: 'rostro', rawHex, ...extra });

async function limpiar() {
  await pool.ejecutar(async (conn) => {
    await conn.execute('DELETE FROM tm_fichadas WHERE periodo IN (:a, :b)', { a: PERIODO, b: OTRO_PERIODO });
  });
}

async function rechaza(fn, Clase) {
  try { await fn(); return null; } catch (err) { return err instanceof Clase ? err : new Error(`otro error: ${err.message}`); }
}

try {
  await limpiar();

  console.log('\n— alta y dedupe');
  let r = await repo.registrarPeriodo({ periodo: PERIODO, fichadas: [f('AA01'), f('AA02', { legajo: 8 }), f('AA03', { hora: '16:00:00' })] });
  check('3 fichadas nuevas: agregadas=3, duplicadas=0, total=3', r.agregadas === 3 && r.duplicadas === 0 && r.total === 3, JSON.stringify(r));

  r = await repo.registrarPeriodo({ periodo: PERIODO, fichadas: [f('AA01'), f('AA02', { legajo: 8 }), f('AA03', { hora: '16:00:00' })] });
  check('el mismo lote otra vez: agregadas=0, duplicadas=3, total=3 (idempotente)', r.agregadas === 0 && r.duplicadas === 3 && r.total === 3, JSON.stringify(r));

  r = await repo.registrarPeriodo({ periodo: PERIODO, fichadas: [f('AA04'), f('AA04')] });
  check('rawHex repetido dentro de un mismo lote: agregadas=1, duplicadas=1', r.agregadas === 1 && r.duplicadas === 1 && r.total === 4, JSON.stringify(r));

  r = await repo.registrarPeriodo({ periodo: PERIODO, fichadas: [] });
  check('lote vacío: agregadas=0, duplicadas=0, total=4', r.agregadas === 0 && r.duplicadas === 0 && r.total === 4, JSON.stringify(r));

  console.log('\n— fichadas sin rawHex y no imputables');
  r = await repo.registrarPeriodo({ periodo: PERIODO, fichadas: [{ legajo: 9, fecha: '2099-12-02', hora: '08:00:00', metodo: 'huella' }, { legajo: 9, fecha: '2099-12-02', hora: '08:00:00', metodo: 'huella' }] });
  check('sin rawHex se insertan siempre (las importadas no se deduplican)', r.agregadas === 2 && r.total === 6, JSON.stringify(r));
  r = await repo.registrarPeriodo({ periodo: PERIODO, fichadas: [f('AA05', { legajo: 10, fecha: null, hora: null, metodo: null })] });
  check('fichada sin fecha/hora/método se guarda', r.agregadas === 1, JSON.stringify(r));

  console.log('\n— lectura');
  const todas = await repo.listarPeriodo(PERIODO);
  check('listarPeriodo devuelve todas (7) con rawHex', todas.length === 7 && todas.filter((x) => x.rawHex).length === 5, `n=${todas.length}`);
  const claves = todas.filter((x) => x.fecha).map((x) => `${x.fecha} ${x.hora} ${x.legajo}`);
  check('orden estable por fecha, hora, legajo', JSON.stringify(claves) === JSON.stringify([...claves].sort()), claves.join(' | '));
  const solo7 = await repo.listarPeriodo(PERIODO, 7);
  check('filtro por legajo', solo7.length === 3 && solo7.every((x) => x.legajo === 7), `n=${solo7.length}`);
  const dominio = await repo.obtenerFichadasDelMes(7, PERIODO);
  check('obtenerFichadasDelMes: forma de dominio, hora en minutos, sin rawHex', dominio.length === 3 && dominio.every((x) => !('rawHex' in x)) && dominio.some((x) => x.hora === 420) && dominio.some((x) => x.hora === 960), JSON.stringify(dominio[0]));
  check('un período no ve las fichadas de otro', (await repo.listarPeriodo(OTRO_PERIODO)).length === 0);

  console.log('\n— lote grande (CLOB > 32 KB)');
  const grande = Array.from({ length: 600 }, (_, i) => f(`BB${String(i).padStart(4, '0')}`, { legajo: 100 + (i % 50) }));
  r = await repo.registrarPeriodo({ periodo: OTRO_PERIODO, fichadas: grande });
  check('600 fichadas en una sola llamada', r.agregadas === 600 && r.total === 600, JSON.stringify(r));
  r = await repo.registrarPeriodo({ periodo: OTRO_PERIODO, fichadas: grande });
  check('el mismo lote grande: 0 agregadas, 600 duplicadas', r.agregadas === 0 && r.duplicadas === 600, JSON.stringify(r));

  console.log('\n— regresión (US2): repetido dentro del lote + fichada sin rawHex en el MISMO lote');
  r = await repo.registrarPeriodo({
    periodo: OTRO_PERIODO,
    fichadas: [f('DD01'), f('DD01'), { legajo: 11, fecha: '2099-11-03', hora: '16:00:00', metodo: 'importada' }, f('DD02', { legajo: 12 })],
  });
  check('la fichada sin rawHex NO se descarta por el repetido del lote', r.agregadas === 3 && r.duplicadas === 1, JSON.stringify(r));
  check('queda guardada con raw_hex NULL', (await repo.listarPeriodo(OTRO_PERIODO, 11)).length === 1);

  console.log('\n— integridad y forma');
  const errUnico = await rechaza(
    () => pool.ejecutar((conn) => conn.execute("INSERT INTO tm_fichadas (periodo, raw_hex) VALUES (:p, 'AA01')", { p: PERIODO })),
    IntegridadError,
  );
  check('INSERT directo con raw_hex repetido → IntegridadError (ux_fichadas_raw)', errUnico instanceof IntegridadError, errUnico?.message);
  const errPeriodoCk = await rechaza(
    () => pool.ejecutar((conn) => conn.execute("INSERT INTO tm_fichadas (periodo, raw_hex) VALUES ('2099-1', 'ZZ99')")),
    Error,
  );
  check('período con formato inválido viola ck_fichadas_periodo', errPeriodoCk instanceof Error && /ORA-02290/.test(errPeriodoCk.message), errPeriodoCk?.message);
  const registrarCrudo = (json) => pool.ejecutar((conn, driver) => llamarPackage(conn, driver, {
    procedimiento: 'PKG_FICHADAS.registrar',
    entradas: { p_fichadas: { clob: json }, p_periodo: null },
    salidas: { p_resultado: 'clob' },
  }));
  const errPeriodo = await rechaza(() => registrarCrudo('[{"periodo":"no-es","rawHex":"CC01"}]'), FormaInvalidaError);
  check('un período inválido dentro del lote → -20111 (FormaInvalidaError)', errPeriodo instanceof FormaInvalidaError, errPeriodo?.message);
  const errJson = await rechaza(() => registrarCrudo('esto no es json'), FormaInvalidaError);
  check('cuerpo que no es JSON → -20111', errJson instanceof FormaInvalidaError, errJson?.message);
  const errNoArray = await rechaza(() => registrarCrudo('{"periodo":"209912"}'), FormaInvalidaError);
  check('JSON que no es un array → -20111', errNoArray instanceof FormaInvalidaError, errNoArray?.message);
  check('nada se insertó tras el error de forma', (await repo.listarPeriodo(PERIODO)).length === 7);
  const total = await pool.ejecutar(async (conn, driver) => {
    const salida = await conn.execute('BEGIN PKG_FICHADAS.contar(:p, :t); END;', { p: PERIODO, t: { dir: driver.BIND_OUT, type: driver.DB_TYPE_NUMBER } });
    return salida.outBinds.t;
  });
  check('PKG_FICHADAS.contar(período) = 7', total === 7, String(total));
} finally {
  await limpiar();
  await pool.cerrar();
}

console.log(`\n${pasados} OK, ${fallidos} con fallas`);
process.exit(fallidos === 0 ? 0 : 1);
