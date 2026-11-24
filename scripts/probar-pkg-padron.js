// Pruebas de PKG_PADRON y del repositorio Oracle del padrón contra una base REAL (feature 044, US3,
// T038). Cubre: alta y lectura del snapshot, reemplazo TOTAL (no fusiona), todo o nada con SAVEPOINT
// (un legajo duplicado no deja el snapshot a medias), aislamiento entre períodos, volumen (500
// empleados), acentos, cascada de la cabecera y shape guard. Usa períodos de prueba (209911/209912).
// Uso: node --env-file=.env.db-dev --import ./scripts/_conexion.js scripts/probar-pkg-padron.js
import { readDbEmpleadosConfig } from '../src/db/config-empleados.js';
import { crearPool } from '../src/db/pool.js';
import { llamarPackage } from '../src/db/llamar-package.js';
import { createOraclePadronRepository } from '../src/db/oracle-padron-repository.js';
import { IntegridadError, FormaInvalidaError } from '../src/db/errores.js';
import { RosterNoDisponibleError } from '../src/roster/active-employees-provider.js';
import { crearRunner } from './_prueba.js';

const P = '209912';
const P2 = '209911';
const SIN_SNAPSHOT = '209910';
const { check, seccion, rechaza, resumen } = crearRunner();

const pool = crearPool({ config: readDbEmpleadosConfig(process.env) });
// TTL 0: cada lectura va a la base (la caché se prueba en los tests unitarios).
const repo = createOraclePadronRepository({ pool, now: () => new Date(2099, 11, 15), ttlMs: 0 });
const llamar = (llamada) => pool.ejecutar((conn, driver) => llamarPackage(conn, driver, llamada));
const reemplazarCrudo = (periodo, lista) => llamar({
  procedimiento: 'PKG_PADRON.reemplazar_snapshot',
  entradas: { p_periodo: periodo, p_vista: 'prueba', p_empleados: { clob: typeof lista === 'string' ? lista : JSON.stringify(lista) } },
  salidas: { p_resultado: 'clob' },
});
const filas = (texto, binds = {}) => pool.ejecutar(async (conn) => (await conn.execute(texto, binds)).rows);

async function limpiar() {
  await pool.ejecutar(async (conn) => {
    for (const periodo of [P, P2, SIN_SNAPSHOT]) {
      await conn.execute('DELETE FROM tm_padron_periodo WHERE periodo = :p', { p: periodo }); // cascada a tm_padron
    }
  });
}

const emp = (legajo, extra = {}) => ({ legajo, codigoCategoria: 'PROD', nombre: `Empleado ${legajo}`, fechaIngreso: '2015-03-02', ...extra });

try {
  await limpiar();

  seccion('alta y lectura');
  check('un período sin snapshot: leerSnapshot → [] y existeSnapshot → false', (await repo.leerSnapshot(SIN_SNAPSHOT)).length === 0 && (await repo.existeSnapshot(SIN_SNAPSHOT)) === false);
  const datos = await repo.guardarSnapshot({
    periodo: P,
    empleados: [emp(20, { nombre: 'Ñandú Pérez', codigoCategoria: 'ADMIN' }), emp(10, { fechaIngreso: null }), emp(30, { codigoCategoria: null, nombre: null })],
    vista: 'RRHH.V_PADRON',
  });
  check('guardarSnapshot devuelve vista, generadoEn ISO y los empleados normalizados', datos.vista === 'RRHH.V_PADRON' && /^\d{4}-\d{2}-\d{2}T[\d:.]+Z$/.test(datos.generadoEn) && datos.empleados.length === 3, JSON.stringify(datos).slice(0, 160));
  const leido = await repo.leerSnapshot(P);
  check('leerSnapshot: ordenado por legajo y con la forma de dominio', JSON.stringify(leido.map((e) => e.legajo)) === '[10,20,30]' && leido[1].codigoCategoria === 'ADMIN');
  check('acentos y ñ se conservan', leido[1].nombre === 'Ñandú Pérez', leido[1].nombre);
  check('los nulos se conservan (fecha de ingreso, categoría, nombre)', leido[0].fechaIngreso === null && leido[2].codigoCategoria === null && leido[2].nombre === null);
  check('existeSnapshot → true', (await repo.existeSnapshot(P)) === true);
  check('el provider del mes en curso usa el snapshot (obtenerCategoria)', (await repo.obtenerCategoria(20)).codigoCategoria === 'ADMIN');
  check('getActiveEmployees: forma de empleado activo', JSON.stringify(await repo.getActiveEmployees()) === JSON.stringify([
    { legajo: 10, activo: true, fechaIngreso: null }, { legajo: 20, activo: true, fechaIngreso: '2015-03-02' }, { legajo: 30, activo: true, fechaIngreso: '2015-03-02' },
  ]));

  seccion('reemplazo total y todo o nada');
  await repo.guardarSnapshot({ periodo: P, empleados: [emp(99)], vista: 'otra' });
  const reemplazado = await repo.leerSnapshot(P);
  check('reemplazar NO fusiona: queda solo el nuevo snapshot', reemplazado.length === 1 && reemplazado[0].legajo === 99, JSON.stringify(reemplazado.map((e) => e.legajo)));
  check('la cabecera se actualiza (vista)', (await filas('SELECT vista FROM tm_padron_periodo WHERE periodo = :p', { p: P }))[0][0] === 'otra');

  const errDup = await rechaza(() => reemplazarCrudo(P, [{ legajo: 1, categoria: 'A' }, { legajo: 1, categoria: 'B' }]), IntegridadError);
  check('un legajo duplicado → IntegridadError', errDup instanceof IntegridadError, errDup?.message);
  const trasError = await repo.leerSnapshot(P);
  check('TODO O NADA: el snapshot anterior sigue intacto tras el error (ROLLBACK al SAVEPOINT)', trasError.length === 1 && trasError[0].legajo === 99, JSON.stringify(trasError.map((e) => e.legajo)));

  seccion('aislamiento y volumen');
  await repo.guardarSnapshot({ periodo: P2, empleados: [emp(5), emp(6)] });
  check('un período no ve ni modifica el snapshot de otro', (await repo.leerSnapshot(P2)).length === 2 && (await repo.leerSnapshot(P)).length === 1);
  const muchos = Array.from({ length: 500 }, (_, i) => emp(i + 1, { nombre: `Empleado número ${i + 1} Ñandú` }));
  await repo.guardarSnapshot({ periodo: P, empleados: muchos, vista: 'volumen' });
  const grande = await repo.leerSnapshot(P);
  check('500 empleados: round-trip íntegro y ordenado', grande.length === 500 && grande[0].legajo === 1 && grande[499].nombre === 'Empleado número 500 Ñandú');
  const t0 = performance.now();
  await repo.leerSnapshot(P);
  const ms = performance.now() - t0;
  check(`lectura de 500 empleados en una llamada: ${Math.round(ms)} ms`, ms < 1000);

  seccion('integridad');
  await filas('DELETE FROM tm_padron_periodo WHERE periodo = :p', { p: P2 });
  check('borrar la cabecera borra sus empleados (ON DELETE CASCADE)', Number((await filas('SELECT COUNT(*) FROM tm_padron WHERE periodo = :p', { p: P2 }))[0][0]) === 0);
  const errSnapshotVacio = await rechaza(() => repo.getActiveEmployees(), RosterNoDisponibleError);
  void errSnapshotVacio;
  await repo.guardarSnapshot({ periodo: P, empleados: [], vista: 'vacio' });
  check('un snapshot vacío es válido en la base; getActiveEmployees lo informa como RosterNoDisponibleError', (await rechaza(() => repo.getActiveEmployees(), RosterNoDisponibleError)) instanceof RosterNoDisponibleError);

  seccion('shape guard');
  const forma = (fn) => rechaza(fn, FormaInvalidaError);
  check('período inválido', (await forma(() => reemplazarCrudo('2099-1', []))) instanceof FormaInvalidaError);
  check('empleados que no es JSON', (await forma(() => reemplazarCrudo(P, 'esto no es json'))) instanceof FormaInvalidaError);
  check('empleados que es un objeto, no un array', (await forma(() => reemplazarCrudo(P, '{"legajo":1}'))) instanceof FormaInvalidaError);
  check('un empleado sin legajo', (await forma(() => reemplazarCrudo(P, [{ categoria: 'X' }]))) instanceof FormaInvalidaError);
  check('los errores de forma NO se enmascaran con ORA-01086 (savepoint inexistente)', (await forma(() => reemplazarCrudo(P, [{ categoria: 'X' }])))?.message.includes('legajo'));
} finally {
  await limpiar();
  await pool.cerrar();
}

process.exit(resumen());
