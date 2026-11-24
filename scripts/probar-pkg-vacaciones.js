// Pruebas de PKG_VACACIONES y del repositorio Oracle de vacaciones contra una base REAL (feature 044,
// US3, T039). Cubre: valores por defecto, alta y lectura del legajo, token optimista por legajo
// (actualización, conflicto, token faltante, DOS escritores simultáneos con barrera), movimientos con
// acentos, asignaciones (upsert, orden, filtro, reversión solo si estaba vigente) y shape guard.
// Usa legajos de prueba 9000001..9000003 y limpia lo que crea.
// Uso: node --env-file=.env.db-dev --import ./scripts/_conexion.js scripts/probar-pkg-vacaciones.js
import { readDbEmpleadosConfig } from '../src/db/config-empleados.js';
import { crearPool } from '../src/db/pool.js';
import { llamarPackage } from '../src/db/llamar-package.js';
import { createOracleVacacionesRepository } from '../src/db/oracle-vacaciones-repository.js';
import { ejecutarEnContexto } from '../src/db/contexto-solicitud.js';
import { ConflictoConcurrenciaError, TokenRequeridoError, FormaInvalidaError } from '../src/db/errores.js';
import { crearRunner } from './_prueba.js';

const L1 = 9000001;
const L2 = 9000002;
const L3 = 9000003;
const { check, seccion, rechaza, resumen } = crearRunner();

const pool = crearPool({ config: readDbEmpleadosConfig(process.env) });
const repo = createOracleVacacionesRepository({ pool });
const llamar = (llamada) => pool.ejecutar((conn, driver) => llamarPackage(conn, driver, llamada));

async function limpiar() {
  await pool.ejecutar(async (conn) => {
    await conn.execute('DELETE FROM tm_vacaciones_asignaciones WHERE legajo IN (:a, :b, :c)', { a: L1, b: L2, c: L3 });
    await conn.execute('DELETE FROM tm_vacaciones_legajo WHERE legajo IN (:a, :b, :c)', { a: L1, b: L2, c: L3 });
  });
}

const movimiento = (dias, saldoResultante, extra = {}) => ({ tipo: 'incremento', fecha: '2099-11-01', dias, saldoResultante, ...extra });

try {
  await limpiar();

  seccion('legajo: valores por defecto, alta y lectura');
  check('un legajo sin fila → saldo 0, sin incremento aplicado, sin movimientos', JSON.stringify(await repo.cargarLegajo(L1)) === JSON.stringify({ saldo: 0, ultimoIncrementoAplicado: null, movimientos: [] }));
  await repo.guardarLegajo(L1, { saldo: 14, ultimoIncrementoAplicado: '2099-11-01', movimientos: [movimiento(14, 14, { motivo: 'Antigüedad ñandú' })] });
  const cargado = await repo.cargarLegajo(L1);
  check('alta sin token y lectura idéntica', cargado.saldo === 14 && cargado.ultimoIncrementoAplicado === '2099-11-01' && cargado.movimientos.length === 1, JSON.stringify(cargado));
  check('acentos y ñ de los movimientos se conservan', cargado.movimientos[0].motivo === 'Antigüedad ñandú');
  check('el token NO forma parte de los datos del legajo', !('token' in cargado));
  await repo.guardarLegajo(L2, { saldo: 3.5, ultimoIncrementoAplicado: null, movimientos: [] });
  check('el saldo admite decimales', (await repo.cargarLegajo(L2)).saldo === 3.5);

  seccion('legajo: concurrencia optimista');
  await ejecutarEnContexto(async () => {
    const d = await repo.cargarLegajo(L1);
    await repo.guardarLegajo(L1, { ...d, saldo: 10, movimientos: [...d.movimientos, movimiento(-4, 10, { tipo: 'asignacion' })] });
    check('actualizar con el token de la carga funciona', (await repo.cargarLegajo(L1)).saldo === 10);
    await repo.guardarLegajo(L1, { ...(await repo.cargarLegajo(L1)), saldo: 9 });
    check('un segundo guardado del mismo request no se auto-conflictúa', (await repo.cargarLegajo(L1)).saldo === 9);
  });

  let errConflicto = null;
  await ejecutarEnContexto(async () => {
    const mio = await repo.cargarLegajo(L1); // mi token queda anotado
    await ejecutarEnContexto(async () => { // otro request guarda mientras tengo el legajo abierto
      const otro = await repo.cargarLegajo(L1);
      await repo.guardarLegajo(L1, { ...otro, saldo: 100 });
    });
    errConflicto = await rechaza(() => repo.guardarLegajo(L1, { ...mio, saldo: 1 }), ConflictoConcurrenciaError);
  });
  check('guardar con un token vencido → ConflictoConcurrenciaError', errConflicto instanceof ConflictoConcurrenciaError, errConflicto?.message);
  check('el saldo del otro usuario sigue en la base (no se pisó)', (await repo.cargarLegajo(L1)).saldo === 100);

  const errSinToken = await rechaza(() => llamar({
    procedimiento: 'PKG_VACACIONES.guardar_legajo',
    entradas: { p_legajo: L1, p_datos: { clob: JSON.stringify({ saldo: 1, movimientos: [] }) }, p_esperado_token: null },
    salidas: { p_resultado: 'clob', p_conflicto: 'boolean' },
  }), TokenRequeridoError);
  check('guardar un legajo existente SIN token → TokenRequeridoError (-20133)', errSinToken instanceof TokenRequeridoError, errSinToken?.message);

  const ESCRITORES = 4;
  let cargaron = 0;
  let liberar;
  const todosCargaron = new Promise((resolve) => { liberar = resolve; });
  const resultados = await Promise.allSettled(Array.from({ length: ESCRITORES }, (_, i) => ejecutarEnContexto(async () => {
    const d = await repo.cargarLegajo(L1);
    cargaron += 1;
    if (cargaron === ESCRITORES) liberar();
    await todosCargaron; // barrera: todos tienen el MISMO token antes de que alguien guarde
    await repo.guardarLegajo(L1, { ...d, saldo: 200 + i });
  })));
  const ok = resultados.filter((r) => r.status === 'fulfilled').length;
  const conflictos = resultados.filter((r) => r.status === 'rejected' && r.reason instanceof ConflictoConcurrenciaError).length;
  check('4 escritores simultáneos del mismo legajo: exactamente 1 gana y 3 reciben conflicto', ok === 1 && conflictos === ESCRITORES - 1, `ok=${ok} conflictos=${conflictos}`);
  const saldoFinal = (await repo.cargarLegajo(L1)).saldo;
  check('el saldo final es el del único ganador (200..203), nunca una mezcla', saldoFinal >= 200 && saldoFinal <= 203, String(saldoFinal));

  seccion('asignaciones');
  const A = (id, legajo, extra = {}) => ({ id, legajo, vigente: true, fechaInicio: '2099-12-01', cantidadDias: 5, autor: 'a', ...extra });
  await repo.guardarAsignacion(A('prueba-asig-1', L1));
  await repo.guardarAsignacion(A('prueba-asig-2', L1, { fechaInicio: '2099-12-10' }));
  await repo.guardarAsignacion(A('prueba-asig-3', L3));
  check('cargarAsignacion por id', (await repo.cargarAsignacion('prueba-asig-1')).fechaInicio === '2099-12-01');
  check('una asignación inexistente → null', (await repo.cargarAsignacion('no-existe')) === null);
  const delLegajo = await repo.listarAsignaciones(L1);
  check('listar por legajo: solo las suyas y en orden de alta', delLegajo.length === 2 && delLegajo[0].id === 'prueba-asig-1' && delLegajo[1].id === 'prueba-asig-2');
  check('listar sin legajo incluye las de todos', (await repo.listarAsignaciones()).filter((a) => a.id.startsWith('prueba-asig-')).length === 3);
  await repo.guardarAsignacion(A('prueba-asig-1', L1, { cantidadDias: 9 }));
  const trasUpsert = await repo.listarAsignaciones(L1);
  check('guardar con el mismo id REEMPLAZA (upsert), sin duplicar', trasUpsert.length === 2 && trasUpsert.find((a) => a.id === 'prueba-asig-1').cantidadDias === 9);

  const revertida = await repo.revertirAsignacion('prueba-asig-1', { autor: 'b', fechaHora: '2099-12-02T00:00:00.000Z' });
  check('revertir devuelve la asignación con vigente:false y la reversión', revertida?.vigente === false && revertida.reversion?.autor === 'b' && revertida.reversion?.fechaHora === '2099-12-02T00:00:00.000Z', JSON.stringify(revertida));
  check('revertir por segunda vez → null (ya no estaba vigente)', (await repo.revertirAsignacion('prueba-asig-1', { autor: 'c', fechaHora: 'x' })) === null);
  check('revertir una inexistente → null', (await repo.revertirAsignacion('no-existe', { autor: 'c', fechaHora: 'x' })) === null);
  check('la reversión queda en el listado (la asignación no se borra)', (await repo.listarAsignaciones(L1)).find((a) => a.id === 'prueba-asig-1').vigente === false);

  seccion('shape guard');
  const forma = (llamada) => rechaza(() => llamar(llamada), FormaInvalidaError);
  check('legajo nulo', (await forma({ procedimiento: 'PKG_VACACIONES.cargar_legajo', entradas: { p_legajo: null }, salidas: { p_resultado: 'clob', p_encontrado: 'boolean' } })) instanceof FormaInvalidaError);
  check('datos que no son JSON', (await forma({ procedimiento: 'PKG_VACACIONES.guardar_legajo', entradas: { p_legajo: L3, p_datos: { clob: 'no json' }, p_esperado_token: null }, salidas: { p_resultado: 'clob', p_conflicto: 'boolean' } })) instanceof FormaInvalidaError);
  check('datos sin saldo', (await forma({ procedimiento: 'PKG_VACACIONES.guardar_legajo', entradas: { p_legajo: L3, p_datos: { clob: '{"movimientos":[]}' }, p_esperado_token: null }, salidas: { p_resultado: 'clob', p_conflicto: 'boolean' } })) instanceof FormaInvalidaError);
  check('asignación sin id', (await forma({ procedimiento: 'PKG_VACACIONES.guardar_asignacion', entradas: { p_asignacion: { clob: '{"legajo":1}' } } })) instanceof FormaInvalidaError);
  check('asignación sin legajo', (await forma({ procedimiento: 'PKG_VACACIONES.guardar_asignacion', entradas: { p_asignacion: { clob: '{"id":"x"}' } } })) instanceof FormaInvalidaError);
} finally {
  await limpiar();
  await pool.cerrar();
}

process.exit(resumen());
