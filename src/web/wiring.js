import { hoyLocal } from '../presentismo/domain/calendario-mes.js';
import { createPresentismoLogger } from '../presentismo/logging/presentismo-logger.js';
import { createCalcularPresentismoService } from '../presentismo/service/calcular-presentismo-service.js';
import { crearPersistencia } from '../db/fabrica-persistencia.js';
import { createConsultarRelojCliente } from '../presentismo/service/consultar-reloj-cliente.js';
import { crearSincronizadorPadron } from './padron-sync.js';

// feature 007 — Cableado del backend web. Resuelve configuración desde el
// entorno (sin argumentos CLI) con la misma precedencia y defaults que
// src/cli/calcular-presentismo.js, y construye el repositorio + servicio de
// presentismo (file-based, sin Oracle: esta feature no toca la DB ni el reloj).
//
// feature 010 — se agregan los puertos que "Fichadas de hoy" necesita y que el
// contexto web no cableaba: el padrón local (empleados esperados + nombre +
// categoría, snapshot de 004, research.md §5), el archivo acumulativo de
// fichadas del período, y el cliente HTTP local hacia el servidor de control
// del servicio de fichadas (research.md §4). Sigue sin Oracle y sin reloj.
export function crearContextoWeb(env = process.env) {
  const repoDir = env.PRESENTISMO_REPO_DIR ?? './data/presentismo';
  const logDir = env.PRESENTISMO_LOG_DIR ?? './logs';
  const configPath = env.PRESENTISMO_CATEGORIAS_CONFIG ?? './config/categorias.json';
  const motivosAusenciaConfigPath = env.PRESENTISMO_MOTIVOS_AUSENCIA_CONFIG ?? './config/motivos-ausencia.json';
  // spec 015 — ruta de la config de vacaciones (incremento anual + escala de
  // antigüedad→días), mismo criterio de override que motivosAusenciaConfigPath.
  const vacacionesConfigPath = env.PRESENTISMO_VACACIONES_CONFIG ?? './config/vacaciones.json';
  // feature 016 — mapeo fijo rol-de-origen → rol interno (Lector/Editor/
  // Configurador) y nombre del header del que se lee el rol de origen
  // (placeholder reemplazable, ver src/web/acl/autorizacion.js).
  const rolesConfigPath = env.ACL_ROLES_CONFIG ?? './config/roles.json';
  const aclHeaderRol = (env.ACL_HEADER_ROL || 'x-apex-rol').toLowerCase();
  const controlUrl = env.FICHADAS_CONTROL_URL ?? 'http://127.0.0.1:5006';
  // feature 014 — ruta del `.env` que edita la página de Configuración
  // (contracts/env-config.schema.md). Override solo para tests; en producción
  // siempre es el `.env` de la raíz del proyecto (mismo que carga
  // `--env-file-if-exists` en los scripts de package.json).
  const rutaEnv = env.CONFIGURACION_ENV_PATH ?? '.env';
  // feature 011 (FR-013): granularidad del "Resumen del Período". Variable
  // vacía cae al default (misma convención que FICHADAS_*, spec 002).
  // feature 044 (US4): solo en modo `archivo`; en `oracle` sale del documento `servicio` de la base.
  const modoResumenPeriodoEnv = (env.PRESENTISMO_RESUMEN_PERIODO || 'MENSUAL').toUpperCase();
  if (modoResumenPeriodoEnv !== 'MENSUAL' && modoResumenPeriodoEnv !== 'QUINCENAL') {
    throw new Error(
      `presentismo: PRESENTISMO_RESUMEN_PERIODO inválido "${env.PRESENTISMO_RESUMEN_PERIODO}" (se espera MENSUAL o QUINCENAL)`,
    );
  }
  // 022-informe-primera-quincena-anticipado — fecha 'YYYY-MM-DD' con la que los
  // handlers deciden la "ventana de emisión anticipada" (¿ya terminó la primera
  // quincena?). En producción es el reloj real (`hoyLocal()`); `PRESENTISMO_HOY`
  // sólo lo sobreescribe en tests para ejercitar la ventana de forma
  // determinista. Mismo criterio de override que las demás variables de entorno.
  const hoyISO = env.PRESENTISMO_HOY || hoyLocal();

  // feature 044 (US4, research.md R6) — configuración funcional (categorías/modalidades, motivos de
  // ausencia, vacaciones), roles y parámetros del servicio salen de un ConfigStore: archivos en modo
  // `archivo` (relectura en caliente como en la feature 014), TM_CONFIGURACION en modo `oracle`.
  // El store expone los MISMOS objetos síncronos que antes armaba este archivo (el dominio y la ACL
  // no cambian) y el router lo refresca al inicio de cada request (`configStore.refrescar()`).
  // feature 044: TODO el estado operativo (períodos y sus ajustes, fichadas, padrón y vacaciones) sale
  // de la fábrica de persistencia (`PRESENTISMO_PERSISTENCIA`): archivo por defecto, Oracle (esquema
  // db_empleados) con `oracle`. El dominio y el servicio reciben los mismos puertos en ambos casos.
  // 013-reestructurar-data-periodos (FR-004): el padrón es por período; los proveedores resuelven el
  // mes en curso en cada llamada (research.md §5), nunca uno fijo al arrancar el servidor.
  const persistencia = crearPersistencia({ env: { ...env, PRESENTISMO_REPO_DIR: repoDir } });
  const configStore = persistencia.crearConfigStore({
    rutas: {
      categorias: configPath,
      'motivos-ausencia': motivosAusenciaConfigPath,
      vacaciones: vacacionesConfigPath,
      roles: rolesConfigPath,
      servicio: rutaEnv,
    },
    modoResumenPeriodo: modoResumenPeriodoEnv,
  });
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
    repoDir,
    categoryProvider,
    // 018-informe-cierre-periodo — la emisión del informe arma un servicio
    // pinchado al período (categoría desde el padrón de ese período, FR-005) y
    // necesita el mismo provider de fichadas por período.
    fichadasProvider,
    // Cierre ordenado del pool de Oracle (no-op con archivo), lo llama el servidor al apagarse.
    cerrarPersistencia: persistencia.cerrar,
    // Snapshot del padrón por período (archivo u Oracle): los handlers ya no arman rutas de archivo.
    padron,
    activeEmployeesProvider,
    consultarReloj,
    sincronizarPadronOracle,
    // Getter: en modo `oracle` refleja el documento `servicio` vigente (refrescado por request).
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
