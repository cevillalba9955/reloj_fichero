import { createDefaultCheckpoints } from '../scheduling/checkpoint.js';
import { createScheduler } from '../scheduling/scheduler.js';
import { createFichadasMemoryStore } from '../store/fichadas-memory-store.js';
import { assertActiveEmployeesProvider } from '../roster/active-employees-provider.js';

function formatFecha(date) {
  const anio = date.getFullYear();
  const mes = String(date.getMonth() + 1).padStart(2, '0');
  const dia = String(date.getDate()).padStart(2, '0');
  return `${anio}-${mes}-${dia}`;
}

// contracts/service-contract.md: startService(options) -> ServiceHandle.
// Orquesta el store en memoria, los checkpoints y el scheduler; reutiliza
// el cliente RS956 de 001-consulta-fichadas-rs596 (via scheduler.js), sin
// tocar protocolo.
export function startService(options) {
  const {
    host,
    port = 5005,
    checkpoints: checkpointsConfig,
    logDir,
    serviceId = 'servicio-fichadas',
    now = () => new Date(),
    timeoutMs = 5000,
    tickIntervalMs = 5 * 60 * 1000,
    fullHandshake = false,
    // FR-005: opcional — sin el, el checkpoint solo cierra por vencimiento
    // de la ventana (mitad "a" de FR-004 deshabilitada) y getState() no
    // expone `empleados[]` (US1). Con el, se integra el padron de empleados
    // activos como predicado de completitud real (US2).
    rosterProvider = null,
    // spec 005: sink opcional de persistencia durable de fichadas; se pasa tal
    // cual al scheduler. Sin el, el servicio no persiste (comportamiento previo).
    persistirFichadas = null,
    // feature 044: sesiones contra el reloj inyectables (solo pruebas); por defecto, las reales.
    sesiones = undefined,
  } = options;

  if (rosterProvider) {
    assertActiveEmployeesProvider(rosterProvider);
  }

  const store = createFichadasMemoryStore();
  const checkpoints = createDefaultCheckpoints(checkpointsConfig);

  // FR-006/FR-013: predicado de completitud real cuando hay rosterProvider
  // ("todos los empleados activos tienen fichada" — vacuamente true si el
  // padron esta vacio, gracias a Array.prototype.every). Si getActiveEmployees()
  // rechaza, el error se propaga tal cual hasta el catch generico del
  // scheduler (se registra como ciclo "error", sin asumir un padron vacio).
  // Se recuerda el ultimo padron obtenido con exito para que getState()
  // (sincrono) pueda exponer `empleados[]` sin volver a await-ear.
  let ultimoRosterConocido = [];

  async function computeCompletitud(checkpointId) {
    if (!rosterProvider) return false;
    const empleadosActivos = await rosterProvider.getActiveEmployees();
    ultimoRosterConocido = empleadosActivos;
    // FR-006 (2026-07-14): la completitud se acota al día en curso, para que
    // una fichada de un día anterior conservada en el store no cierre el
    // checkpoint de hoy por completitud.
    const fechaServicio = formatFecha(now());
    return empleadosActivos.every((empleado) =>
      store.tieneFichadaValidaParaCheckpoint(empleado.legajo, checkpointId, fechaServicio)
    );
  }

  const scheduler = createScheduler({
    host,
    port,
    checkpoints,
    store,
    computeCompletitud,
    logDir,
    serviceId,
    now,
    timeoutMs,
    tickIntervalMs,
    fullHandshake,
    persistirFichadas,
    ...(sesiones ? { sesiones } : {}),
  });

  scheduler.start();

  function buildEmpleadoCheckpoints(legajo, fechaServicio) {
    const resultado = {};
    for (const checkpoint of checkpoints) {
      // Solo cuenta como "completo" una fichada del día de servicio en curso
      // (FR-006, 2026-07-14), consistente con computeCompletitud.
      const fichadaQueLoCompleta = store.getFichadaQueCompleta(legajo, checkpoint.id, fechaServicio);
      resultado[checkpoint.id] = {
        completo: Boolean(fichadaQueLoCompleta),
        fichadaRawHex: fichadaQueLoCompleta?.rawHex ?? null,
      };
    }
    return resultado;
  }

  // FR-014: snapshot sincrono del estado acumulado (contracts/state-schema.json).
  // `empleados[]` solo se expone cuando hay un rosterProvider configurado
  // (US2); sin el, queda `undefined` (US1).
  function getState() {
    const fechaServicio = formatFecha(now());
    return {
      fechaServicio,
      checkpoints: checkpoints.map((cp) => ({
        id: cp.id,
        horaEsperada: cp.horaEsperada,
        duracionMinutos: cp.duracionMinutos,
        estado: cp.estado,
      })),
      empleados: rosterProvider
        ? ultimoRosterConocido.map((empleado) => ({
            legajo: empleado.legajo,
            activo: true,
            checkpoints: buildEmpleadoCheckpoints(empleado.legajo, fechaServicio),
          }))
        : undefined,
      periodos: store.getPeriodos(),
      ultimoCiclo: scheduler.getUltimoCiclo(),
    };
  }

  // feature 010 (US4): dispara un ciclo bajo demanda y devuelve su resultado —
  // misma forma que getUltimoCiclo(). Lo consume el servidor de control HTTP
  // local (POST /tick, research.md §4). Es un disparo explícito del
  // administrador: consulta al reloj en cualquier momento (forzarConsulta
  // saltea la ventana de checkpoint), respetando el single-flight de 002.
  // El ciclo devuelto lleva además `detail` (motivo de un error u omisión), que no forma parte de
  // `getState().ultimoCiclo`.
  function cicloConDetalle() {
    const ciclo = scheduler.getUltimoCiclo();
    return ciclo ? { ...ciclo, detail: scheduler.getUltimoDetalle() } : ciclo;
  }

  async function tick() {
    await scheduler.tick({ forzarConsulta: true });
    return cicloConDetalle();
  }

  // feature 039: descarga + persiste + borra la memoria del reloj, y devuelve
  // { ciclo, limpieza } (limpieza es null si el ciclo se omitio o fallo antes).
  async function limpiarMemoriaReloj() {
    await scheduler.tick({ forzarConsulta: true, limpiarMemoria: true });
    return { ciclo: cicloConDetalle(), limpieza: scheduler.getUltimaLimpieza() };
  }

  function stop() {
    scheduler.stop();
  }

  return { getState, tick, stop, contarMemoriaReloj: scheduler.contarMemoria, limpiarMemoriaReloj };
}
