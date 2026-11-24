// Pruebas de PKG_PRESENTISMO y del repositorio Oracle de presentismo contra una base REAL
// (feature 044, US3, T037; contracts/packages-plsql.md). Cubre: calendario con token optimista
// (alta, actualización, conflicto, token faltante, DOS escritores simultáneos), supersesión atómica
// de la vigente (índice único, historia, SAVEPOINT verificado con un trigger de falla), pausas con id
// generado, justificaciones con reversión, informe de cierre (incluido uno de ~3 MB), shape guard y
// round-trip de acentos. Usa períodos de prueba (209911/209912) y limpia lo que crea.
// Uso: node --env-file=.env.db-dev --import ./scripts/_conexion.js scripts/probar-pkg-presentismo.js
import { readDbEmpleadosConfig } from '../src/db/config-empleados.js';
import { crearPool } from '../src/db/pool.js';
import { llamarPackage } from '../src/db/llamar-package.js';
import { createOraclePresentismoRepository } from '../src/db/oracle-presentismo-repository.js';
import { ejecutarEnContexto } from '../src/db/contexto-solicitud.js';
import { ConflictoConcurrenciaError, TokenRequeridoError, IntegridadError, FormaInvalidaError } from '../src/db/errores.js';
import { crearRunner } from './_prueba.js';

const P = '209912';
const P2 = '209911';
const { check, seccion, rechaza, resumen } = crearRunner();

const pool = crearPool({ config: readDbEmpleadosConfig(process.env) });
const repo = createOraclePresentismoRepository({ pool });
const TABLAS = ['TM_CORRECCIONES', 'TM_PAUSAS', 'TM_JUSTIFICACIONES', 'TM_INFORMES_CIERRE', 'TM_PERIODOS'];

async function limpiar() {
  await pool.ejecutar(async (conn) => {
    for (const periodo of [P, P2]) {
      for (const tabla of TABLAS) await conn.execute(`DELETE FROM ${tabla} WHERE periodo = :p`, { p: periodo });
    }
    await conn.execute('DELETE FROM tm_correcciones WHERE legajo = 999999999');
  });
}
const sql = (texto, binds = {}) => pool.ejecutar(async (conn) => (await conn.execute(texto, binds)).rows);
const llamar = (llamada) => pool.ejecutar((conn, driver) => llamarPackage(conn, driver, llamada));
const calendario = (periodo, extra = {}) => ({ periodo, dias: [{ fecha: `${periodo.slice(0, 4)}-${periodo.slice(4)}-01`, dd: 1, clasificacion: 'Laborable' }], cerrado: false, ...extra });

try {
  await limpiar();

  seccion('calendario: alta, lectura y token');
  check('un período sin calendario → null', (await repo.cargarCalendario(P)) === null);
  await repo.guardarCalendario(calendario(P));
  const cargado = await repo.cargarCalendario(P);
  check('alta sin token y lectura idéntica', cargado?.periodo === P && cargado.dias.length === 1 && cargado.cerrado === false, JSON.stringify(cargado));
  check('listarPeriodos incluye el período (ascendente)', (await repo.listarPeriodos()).includes(P));
  await repo.guardarCalendario(calendario(P2));
  const periodos = (await repo.listarPeriodos()).filter((x) => x === P || x === P2);
  check('listarPeriodos ordena ascendente', JSON.stringify(periodos) === JSON.stringify([P2, P]), periodos.join(','));

  await ejecutarEnContexto(async () => {
    const cal = await repo.cargarCalendario(P);
    await repo.guardarCalendario({ ...cal, cerrado: true, cierre: { autor: 'ñandú', fechaHora: '2099-12-31T00:00:00.000Z' } });
    check('actualizar con el token de la carga funciona', (await repo.cargarCalendario(P)).cerrado === true);
    await repo.guardarCalendario({ ...(await repo.cargarCalendario(P)), cerrado: false });
    check('un segundo guardado del mismo request no se auto-conflictúa', (await repo.cargarCalendario(P)).cerrado === false);
  });
  const acentos = await repo.cargarCalendario(P);
  check('acentos y ñ se conservan en el round-trip', acentos.cierre?.autor === 'ñandú', JSON.stringify(acentos.cierre));

  seccion('calendario: concurrencia optimista (dos escritores)');
  const vistaA = await ejecutarEnContexto(() => repo.cargarCalendario(P)); // token anotado en un contexto ya terminado
  void vistaA;
  let errConflicto = null;
  await ejecutarEnContexto(async () => {
    await repo.cargarCalendario(P); // B carga (token t0)
    // Otro request (A) guarda mientras B tiene el calendario abierto:
    await ejecutarEnContexto(async () => {
      const a = await repo.cargarCalendario(P);
      await repo.guardarCalendario({ ...a, dias: [...a.dias, { fecha: '2099-12-02', dd: 2, clasificacion: 'Laborable' }] });
    });
    errConflicto = await rechaza(() => repo.guardarCalendario({ periodo: P, dias: [], cerrado: false }), ConflictoConcurrenciaError);
  });
  check('B guarda con un token vencido → ConflictoConcurrenciaError', errConflicto instanceof ConflictoConcurrenciaError, errConflicto?.message);
  check('el cambio de A sigue en la base (no se pisó)', (await repo.cargarCalendario(P)).dias.length === 2);

  const errSinToken = await rechaza(() => llamar({
    procedimiento: 'PKG_PRESENTISMO.guardar_calendario',
    entradas: { p_periodo: P, p_calendario: { clob: JSON.stringify(calendario(P)) }, p_esperado_token: null },
    salidas: { p_resultado: 'clob', p_conflicto: 'boolean' },
  }), TokenRequeridoError);
  check('guardar un calendario existente SIN token → TokenRequeridoError (-20103)', errSinToken instanceof TokenRequeridoError, errSinToken?.message);

  // Barrera: el pool abre conexiones nuevas bajo demanda (cientos de ms), así que sin ella algunos
  // escritores cargarían DESPUÉS de que el primero ya guardó y obtendrían el token nuevo.
  const ESCRITORES = 4;
  let cargaron = 0;
  let liberar;
  const todosCargaron = new Promise((resolve) => { liberar = resolve; });
  const resultados = await Promise.allSettled(Array.from({ length: ESCRITORES }, (_, i) => ejecutarEnContexto(async () => {
    const c = await repo.cargarCalendario(P);
    cargaron += 1;
    if (cargaron === ESCRITORES) liberar();
    await todosCargaron; // todos tienen el MISMO token antes de que alguien guarde
    await repo.guardarCalendario({ ...c, dias: [...c.dias, { fecha: `2099-12-1${i}`, dd: 10 + i, clasificacion: 'Laborable' }] });
  })));
  const ok = resultados.filter((r) => r.status === 'fulfilled').length;
  const conflictos = resultados.filter((r) => r.status === 'rejected' && r.reason instanceof ConflictoConcurrenciaError).length;
  check('4 escritores simultáneos con el mismo token: exactamente 1 gana y 3 reciben conflicto', ok === 1 && conflictos === ESCRITORES - 1, `ok=${ok} conflictos=${conflictos}`);

  seccion('correcciones: una vigente por jornada');
  const corr = (valor, extra = {}) => ({ periodo: P, legajo: 1234, fecha: '2099-12-10', valorCorregido: valor, motivo: `m${valor}`, ...extra });
  await repo.guardarCorreccion(corr(540));
  await repo.guardarCorreccion(corr(480));
  const todas = await repo.listarCorrecciones(P, 1234);
  const vigentes = todas.filter((c) => c.vigente);
  check('la nueva reemplaza a la anterior: 2 filas, 1 vigente (480)', todas.length === 2 && vigentes.length === 1 && vigentes[0].valorCorregido === 480, JSON.stringify(todas));
  check('la reemplazada conserva su historia (vigente:false en el JSON)', todas[0].vigente === false && todas[0].valorCorregido === 540);
  check('el orden es el de alta', todas[0].valorCorregido === 540 && todas[1].valorCorregido === 480);
  const errUnico = await rechaza(() => sql(
    "INSERT INTO tm_correcciones (periodo, legajo, fecha, vigente, datos) VALUES (:p, 1234, '2099-12-10', 1, '{}')", { p: P }), IntegridadError);
  check('un segundo vigente por INSERT directo → IntegridadError (ux_correcciones_vigente)', errUnico instanceof IntegridadError, errUnico?.message);
  check('otras jornadas/legajos no se afectan', (await repo.listarCorrecciones(P, 5678)).length === 0 && (await repo.listarCorrecciones(P)).length === 2);
  await repo.revertirCorreccion(P, 1234, '2099-12-10');
  check('revertir deja 0 vigentes y conserva el historial', (await repo.listarCorrecciones(P, 1234)).filter((c) => c.vigente).length === 0 && (await repo.listarCorrecciones(P, 1234)).length === 2);
  const { p_encontrada: noHay } = await llamar({
    procedimiento: 'PKG_PRESENTISMO.revertir_correccion',
    entradas: { p_periodo: P, p_legajo: 1234, p_fecha: '2099-12-10' },
    salidas: { p_encontrada: 'boolean' },
  });
  check('revertir sin vigente → p_encontrada = false', noHay === false);

  seccion('correcciones: todo o nada (SAVEPOINT)');
  await repo.guardarCorreccion(corr(100, { legajo: 999999999, fecha: '2099-12-11' }));
  await sql(`CREATE OR REPLACE TRIGGER trg_prueba_falla BEFORE INSERT ON tm_correcciones FOR EACH ROW WHEN (NEW.legajo = 999999999 AND NEW.datos LIKE '%FALLAR%')
             BEGIN RAISE_APPLICATION_ERROR(-20999, 'falla de prueba'); END;`);
  try {
    const errFalla = await rechaza(() => repo.guardarCorreccion(corr(200, { legajo: 999999999, fecha: '2099-12-11', motivo: 'FALLAR' })), Error);
    check('el INSERT falla (trigger de prueba) y el error sube', errFalla instanceof Error && /falla de prueba/.test(errFalla.message), errFalla?.message);
    const previa = await repo.listarCorrecciones(P, 999999999);
    check('la vigente anterior NO quedó marcada como reemplazada (ROLLBACK al SAVEPOINT)', previa.length === 1 && previa[0].vigente === true && previa[0].valorCorregido === 100, JSON.stringify(previa));
  } finally {
    await sql('DROP TRIGGER trg_prueba_falla');
  }

  seccion('correcciones: escritores simultáneos de la misma jornada');
  const sim = await Promise.allSettled([1, 2, 3].map((i) => repo.guardarCorreccion(corr(1000 + i, { fecha: '2099-12-20' }))));
  const vigentesSim = (await repo.listarCorrecciones(P, 1234)).filter((c) => c.fecha === '2099-12-20' && c.vigente);
  check('3 altas simultáneas: al menos 1 entra y NUNCA queda más de 1 vigente', sim.some((r) => r.status === 'fulfilled') && vigentesSim.length === 1, `fulfilled=${sim.filter((r) => r.status === 'fulfilled').length} vigentes=${vigentesSim.length}`);

  seccion('pausas');
  const idGenerado = await repo.guardarPausa({ periodo: P, legajo: 1234, fecha: '2099-12-13', desde: 720, hasta: 780, motivo: 'corte' });
  check('sin id: lo genera ("pausa-<legajo>-<fecha>-<n>")', /^pausa-1234-2099-12-13-\d+$/.test(idGenerado), idGenerado);
  const idPropio = await repo.guardarPausa({ periodo: P, legajo: 1234, fecha: '2099-12-14', desde: 600, hasta: 660, motivo: 'otro', id: 'pausa-propia-1' });
  check('con id: lo respeta', idPropio === 'pausa-propia-1');
  const errIdDup = await rechaza(() => repo.guardarPausa({ periodo: P, legajo: 1, fecha: '2099-12-14', desde: 1, hasta: 2, motivo: 'x', id: 'pausa-propia-1' }), IntegridadError);
  check('un id repetido → IntegridadError', errIdDup instanceof IntegridadError, errIdDup?.message);
  const pausas = await repo.listarPausas(P, 1234);
  check('listar: orden de alta y objeto completo con id y vigente', pausas.length === 2 && pausas[0].id === idGenerado && pausas[1].id === 'pausa-propia-1' && pausas.every((p) => p.vigente === true), JSON.stringify(pausas.map((p) => p.id)));
  await repo.revertirPausa(P, idGenerado);
  check('revertir la deja no vigente en el JSON', (await repo.listarPausas(P, 1234)).find((p) => p.id === idGenerado).vigente === false);
  check('un período no ve las pausas de otro', (await repo.listarPausas(P2, 1234)).length === 0);

  seccion('justificaciones');
  const just = (extra = {}) => ({ periodo: P, legajo: 77, fecha: '2099-12-15', motivoId: 'vacaciones', tipoPago: 'Paga', autor: 'a', ...extra });
  await repo.guardarJustificacion(just());
  await repo.guardarJustificacion(just({ motivoId: 'enfermedad' }));
  const js = await repo.listarJustificaciones(P, 77);
  check('la nueva reemplaza a la vigente anterior', js.length === 2 && js.filter((j) => j.vigente).length === 1 && js.find((j) => j.vigente).motivoId === 'enfermedad');
  check('revertir devuelve true y guarda la reversión', (await repo.revertirJustificacion(P, 77, '2099-12-15', { autor: 'b', fechaHora: '2099-12-16T00:00:00.000Z' })) === true);
  const revertida = (await repo.listarJustificaciones(P, 77)).find((j) => j.motivoId === 'enfermedad');
  check('el JSON lleva vigente:false y reversion {autor, fechaHora}', revertida.vigente === false && revertida.reversion?.autor === 'b' && revertida.reversion?.fechaHora === '2099-12-16T00:00:00.000Z', JSON.stringify(revertida));
  check('revertir por segunda vez → false (nada vigente)', (await repo.revertirJustificacion(P, 77, '2099-12-15', { autor: 'c' })) === false);

  seccion('informe de cierre');
  check('sin informe → null', (await repo.cargarInformeCierre(P)) === null);
  await repo.guardarInformeCierre(P, 'Q1', { filas: [1, 2, 3], obsoleto: false });
  await repo.guardarInformeCierre(P, 'Mes', { filas: [], obsoleto: false });
  await repo.guardarInformeCierre(P, 'Q1', { filas: [9], obsoleto: true });
  const informes = await repo.cargarInformeCierre(P);
  check('upsert por tramo: el segundo guardado de Q1 reemplaza al primero', Object.keys(informes).sort().join() === 'Mes,Q1' && informes.Q1.filas[0] === 9 && informes.Q1.obsoleto === true, JSON.stringify(informes));
  const grande = { filas: Array.from({ length: 30000 }, (_, i) => ({ legajo: i, nombre: `Empleado ${i} Ñandú`, dias: [1, 2, 3, 4, 5, 6, 7, 8, 9, 10], total: i * 3.5 })) };
  const tam = JSON.stringify(grande).length;
  await repo.guardarInformeCierre(P2, 'Mes', grande);
  const lei = await repo.cargarInformeCierre(P2);
  check(`informe grande (${(tam / 1e6).toFixed(1)} MB) round-trip íntegro`, lei.Mes.filas.length === 30000 && lei.Mes.filas[29999].nombre === 'Empleado 29999 Ñandú');
  const errTramo = await rechaza(() => llamar({ procedimiento: 'PKG_PRESENTISMO.guardar_informe_cierre', entradas: { p_periodo: P, p_tramo: 'Q3', p_entrada: { clob: '{}' } } }), FormaInvalidaError);
  check('un tramo inválido → FormaInvalidaError (-20101)', errTramo instanceof FormaInvalidaError, errTramo?.message);

  seccion('shape guard');
  const forma = async (llamada) => rechaza(() => llamar(llamada), FormaInvalidaError);
  check('período inválido', (await forma({ procedimiento: 'PKG_PRESENTISMO.cargar_calendario', entradas: { p_periodo: '2099-1' }, salidas: { p_resultado: 'clob', p_encontrado: 'boolean' } })) instanceof FormaInvalidaError);
  check('calendario que no es JSON', (await forma({ procedimiento: 'PKG_PRESENTISMO.guardar_calendario', entradas: { p_periodo: P, p_calendario: { clob: 'no json' }, p_esperado_token: null }, salidas: { p_resultado: 'clob', p_conflicto: 'boolean' } })) instanceof FormaInvalidaError);
  check('calendario que es un array, no un objeto', (await forma({ procedimiento: 'PKG_PRESENTISMO.guardar_calendario', entradas: { p_periodo: P, p_calendario: { clob: '[]' }, p_esperado_token: null }, salidas: { p_resultado: 'clob', p_conflicto: 'boolean' } })) instanceof FormaInvalidaError);
  check('corrección sin legajo', (await forma({ procedimiento: 'PKG_PRESENTISMO.guardar_correccion', entradas: { p_correccion: { clob: JSON.stringify({ periodo: P, fecha: '2099-12-10' }) } } })) instanceof FormaInvalidaError);
  check('corrección con fecha mal formada', (await forma({ procedimiento: 'PKG_PRESENTISMO.guardar_correccion', entradas: { p_correccion: { clob: JSON.stringify({ periodo: P, legajo: 1, fecha: '10/12/2099' }) } } })) instanceof FormaInvalidaError);
} finally {
  await limpiar();
  await pool.cerrar();
}

process.exit(resumen());
