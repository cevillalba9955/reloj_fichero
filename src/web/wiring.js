import { hoyLocal } from '../presentismo/domain/calendario-mes.js';
import { createPresentismoLogger } from '../presentismo/logging/presentismo-logger.js';
import { createCalcularPresentismoService } from '../presentismo/service/calcular-presentismo-service.js';
import { crearPersistencia } from '../db/fabrica-persistencia.js';
import { createConsultarRelojCliente } from '../presentismo/service/consultar-reloj-cliente.js';
import { crearSincronizadorPadron } from './padron-sync.js';

// feature 007 — Cableado del backend web: arma el repositorio y el servicio de presentismo, los
// puertos de "Fichadas de hoy" (feature 010), el cliente HTTP local hacia el servidor de control del
// servicio de fichadas y el control de acceso (feature 016).
//
// feature 044 — TODO el estado y la configuración viven en Oracle (esquema DB_EMPLEADOS). Del entorno
// solo se leen el arranque y la conexión (contracts/env.md): DB_EMPLEADOS_*, PRESENTISMO_LOG_DIR,
// FICHADAS_CONTROL_URL, ACL_HEADER_ROL y, solo en tests, PRESENTISMO_HOY.
export function crearContextoWeb(env = process.env) {
  const logDir = env.PRESENTISMO_LOG_DIR ?? './logs';
  // feature 016 — nombre del header del que se lee el rol de origen (placeholder reemplazable, ver
  // src/web/acl/autorizacion.js). El mapeo rol de origen → rol interno está en la base.
  const aclHeaderRol = (env.ACL_HEADER_ROL || 'x-apex-rol').toLowerCase();
  const controlUrl = env.FICHADAS_CONTROL_URL ?? 'http://127.0.0.1:5006';
  // 022-informe-primera-quincena-anticipado — fecha 'YYYY-MM-DD' con la que los
  // handlers deciden la "ventana de emisión anticipada" (¿ya terminó la primera
  // quincena?). En producción es el reloj real (`hoyLocal()`); `PRESENTISMO_HOY`
  // sólo lo sobreescribe en tests para ejercitar la ventana de forma
  // determinista. Mismo criterio de override que las demás variables de entorno.
  const hoyISO = env.PRESENTISMO_HOY || hoyLocal();

  // feature 044 (US4, research.md R6) — configuración funcional (categorías/modalidades, motivos de
  // ausencia, vacaciones), roles y parámetros del servicio salen de TM_CONFIGURACION a través de un
  // ConfigStore que expone los MISMOS objetos síncronos que usan el dominio y la ACL; el router lo
  // refresca al inicio de cada request (`configStore.refrescar()`).
  // 013-reestructurar-data-periodos (FR-004): el padrón es por período; los proveedores resuelven el
  // mes en curso en cada llamada (research.md §5), nunca uno fijo al arrancar el servidor.
  const persistencia = crearPersistencia({ env });
  const configStore = persistencia.crearConfigStore();
  const { categoriasConfig, motivosAusenciaConfig, vacacionesConfig, rolesConfig } = configStore;
  const {
    repo,
    vacacionesRepo,
    categoryProvider,
    fichadasProvider,
    activeEmployeesProvider,
    padron,
  } = persistencia;
  const logger = createPresentismoLogger({ logDir });
  const consultarReloj = createConsultarRelojCliente({ baseUrl: controlUrl });
  // fix vacaciones — sincroniza el padrón (legajo+categoría+nombre+fechaIngreso)
  // desde Oracle bajo demanda: al iniciar un período nuevo (calendario-handlers.js)
  // y desde el botón manual de la página Configuración (padron-handlers.js).
  const sincronizarPadronOracle = crearSincronizadorPadron({ padron, env });
  const service = createCalcularPresentismoService({
    repo,
    categoriasConfig,
    logger,
    fichadasProvider,
    categoryProvider,
    motivosAusenciaConfig,
    vacacionesRepo,
    vacacionesConfig,
    activeEmployeesProvider,
  });

  return {
    repo,
    service,
    categoriasConfig,
    motivosAusenciaConfig,
    vacacionesConfig,
    vacacionesRepo,
    logger,
    categoryProvider,
    // 018-informe-cierre-periodo — la emisión del informe arma un servicio
    // pinchado al período (categoría desde el padrón de ese período, FR-005) y
    // necesita el mismo provider de fichadas por período.
    fichadasProvider,
    // Cierre ordenado del pool de Oracle, lo llama el servidor al apagarse.
    cerrarPersistencia: persistencia.cerrar,
    // Snapshot del padrón por período (TM_PADRON*).
    padron,
    activeEmployeesProvider,
    consultarReloj,
    sincronizarPadronOracle,
    // Getter: refleja el documento `servicio` vigente (refrescado por request).
    get modoResumenPeriodo() {
      return configStore.modoResumenPeriodo;
    },
    hoyISO,
    // feature 044 (US4) — configuración editable desde la página Configuración (con token).
    configStore,
    // feature 016 — control de acceso (src/web/acl/autorizacion.js).
    rolesConfig,
    aclHeaderRol,
  };
}
