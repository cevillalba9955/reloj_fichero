---

description: "Tareas de la feature 044 — Repositorio Oracle (persistencia total en db_empleados)"
---

# Tasks: Repositorio Oracle (persistencia total en `db_empleados`)

**Input**: `specs/044-repositorio-oracle/` — [plan.md](./plan.md), [spec.md](./spec.md), [research.md](./research.md), [data-model.md](./data-model.md), [contracts/](./contracts/), [quickstart.md](./quickstart.md)

**Tests**: **incluidos y primero** (Principio IV, constitución v2.0.0): unitarios con conexión falsa (sin base), `scripts/probar-pkg-*.js` contra base real y contrato de puertos. Cada bloque de tests se escribe y se ve **fallar** antes de su implementación.

**Organización**: por historia de usuario del spec. Las historias se entregan en este orden por dependencia técnica (no solo por prioridad): **US1 → US3 → US4 → US5 → US2 → US6**. La migración (US2, P1) necesita todos los adaptadores y el instalador de la base, así que va después de ellos; el retiro de archivos (US6) va último. Las fichadas (US1) son el MVP.

**Correspondencia con el plan**: fase 1 del plan = Setup + Foundational; fichadas = US1; "estado del período, padrón y vacaciones" = US3; configuración = US4; despliegue = US5; migración = US2; retiro = US6.

## Formato: `[ID] [P?] [Story] Descripción con ruta`

- **[P]**: se puede hacer en paralelo (archivos distintos, sin dependencia de tareas incompletas)
- **[USn]**: historia a la que pertenece (solo en las fases de historia)
- Todo adaptador de Oracle vive en `src/db/`; nada fuera de `src/db/` y `scripts/` importa `oracledb`.
- **Hasta US6, todo corre detrás de `PRESENTISMO_PERSISTENCIA=archivo` (default)**: el sistema sigue funcionando con archivos mientras se construye.

---

## Phase 1: Setup (infraestructura compartida)

- [X] T001 Copiar y adaptar el entorno de desarrollo de vickyart: `docker/compose.yaml` (solo Oracle Free, **sin ORDS ni APEX**), `docker/.env.example` (`ORACLE_PWD`, `DEV_ADMIN_USER`, `DEV_ADMIN_PWD`) y `docker/init/01_admin_dev.sh`
- [X] T002 [P] Agregar a `.gitignore` la entrada `docker/.env` (no hace falta `docker/apex/`: el compose no monta APEX)
- [X] T003 [P] Crear el esqueleto `db/README.md` (orden de despliegue y desviaciones, se completa en T076) y las carpetas `db/ddl/`, `db/plsql/`, `db/tests/`, `deploy/db/migraciones/` (con `.gitkeep` donde estén vacías)
- [X] T004 [P] Agregar a `package.json` los scripts: `db:crear-esquema`, `db:desplegar`, `db:instalar`, `db:verificar`, `db:probar`, `db:sembrar`, `db:migrar-archivos`, `db:verificar-migracion`, `db:comparar-resultados` (usan `node --env-file=.env --import ./scripts/_conexion.js …`, como vickyart)

---

## Phase 2: Foundational (bloquea todas las historias)

**⚠️ Ninguna historia puede empezar hasta terminar esta fase.**

- [X] T005 [P] Test de `partirSql` (comentarios, `/`, bloques PL/SQL, `;` en `END;`) en `tests/unit/sqlrun.test.js`
- [X] T006 [P] Copiar `scripts/_sqlrun.js` de vickyart (runner de `.sql` para oracledb thin) y adaptarlo hasta que pase T005
- [X] T007 [P] Crear `scripts/_conexion.js` (preload que normaliza `DB_EMPLEADOS_*` para scripts) y `scripts/aplicar-sql.js` (aplica archivos `.sql` sin recrear tablas, como `npm run db:aplicar` de vickyart)
- [X] T008 [P] Test de `readDbEmpleadosConfig` (faltantes/ inválidas enumeradas por nombre **sin exponer valores**, defaults de pool y timeout) en `tests/unit/db-config-empleados.test.js`
- [X] T009 Implementar `src/db/config-empleados.js` (lee y valida `DB_EMPLEADOS_USER/PASSWORD/CONNECT_STRING/POOL_MIN/POOL_MAX/CALL_TIMEOUT_MS`, fail-fast; contrato en `contracts/env.md`)
- [X] T010 [P] Test de `traducirErrorOracle` (códigos -20101…-20143 → clases tipadas; ORA-12541/12170/03113/01017 → `BaseNoDisponibleError` con `categoria`; ORA-00001/02291 → `IntegridadError`; el mensaje nunca contiene usuario, contraseña ni cadena de conexión) en `tests/unit/db-errores.test.js`
- [X] T011 Implementar `src/db/errores.js` (`BaseNoDisponibleError`, `FormaInvalidaError`, `ConflictoConcurrenciaError`, `TokenRequeridoError`, `IntegridadError`, `traducirErrorOracle`; reutiliza la categorización de `src/db/oracle-roster-repository.js`)
- [X] T012 [P] Test del pool (creación **perezosa**, `ejecutar(fn)` hace commit y rollback ante error, `close()`, traducción de errores, no arranca si nunca se usa) con un `oracledb` falso inyectable en `tests/unit/db-pool.test.js`
- [X] T013 Implementar `src/db/pool.js` (`oracledb.createPool` perezoso con `min/max/callTimeout`, `ejecutar(fn)`, `cerrar()`, import dinámico de `oracledb` como `oracle-roster-repository.js`)
- [X] T014 [P] Escribir `deploy/db/00_crear_esquema.sql` (DBA: crea el usuario `DB_EMPLEADOS`, `GRANT CREATE SESSION/TABLE/VIEW/PROCEDURE/TRIGGER/SEQUENCE/TYPE` y `UNLIMITED TABLESPACE`, idempotente, `WHENEVER SQLERROR EXIT FAILURE`; sin grants al legado)
- [X] T015 Implementar `scripts/desplegar-db.js` (despliegue de **desarrollo**: aplica `db/ddl/*.sql` en orden numérico y luego `db/plsql/*.pks/.pkb`; con `--desde-cero` recrea; imprime `SHOW ERRORS`-equivalente) y el script npm `db:desplegar`
- [X] T016 [P] Test de la fábrica de persistencia (`archivo` por defecto, `oracle` exige `DB_EMPLEADOS_*`, valor desconocido lanza error claro) en `tests/unit/fabrica-persistencia.test.js`
- [X] T017 Implementar `src/db/fabrica-persistencia.js` (`crearPersistencia({ env })` devuelve `{ repo, vacacionesRepo, fichadasProvider, fichadasWriter, categoryProvider, activeEmployeesProvider }` según `PRESENTISMO_PERSISTENCIA=archivo|oracle`; por ahora `oracle` lanza "no implementado" y se completa en cada historia)
- [X] T018 [P] Parametrizar `tests/contract/presentismo-ports.contract.test.js` para correr el mismo contrato sobre una lista de fábricas (`archivo`, `en memoria`, y `oracle` solo si hay `DB_EMPLEADOS_*`; se saltea si no)
- [X] T019 [P] Test de arquitectura `tests/unit/arquitectura-db.test.js`: ningún archivo fuera de `src/db/` y `scripts/` importa `oracledb`; ningún `db/plsql/*.pkb` contiene `COMMIT` ni `ROLLBACK` (salvo `ROLLBACK TO SAVEPOINT`) ni términos de reglas de dominio (`esquemaSemanal`, `resolverModalidad`, `aperturaOficial`, `cierreOficial`, `margenAperturaMin`, `margenCierreMin`, `tipoPago`; `cierre` solo no sirve: es parte de `informe_cierre`)

**Checkpoint**: base de desarrollo levantable, pool/errores/config probados, fábrica lista. Las historias pueden empezar.

---

## Phase 3: User Story 1 — Las fichadas del reloj nunca se pierden (Priority: P1) 🎯 MVP

**Goal**: el servicio guarda las fichadas en `TM_FICHADAS` (única por `raw_hex`); si la base falla, el ciclo es error, la memoria del reloj no se borra y el siguiente ciclo reintenta sin duplicar; la limpieza de memoria (043) no borra si hay fichadas omitidas.

**Independent Test**: quickstart §4 — ciclo con base → fichadas guardadas; mismo lote dos veces → 0 duplicadas; corte de base → ciclo `error`, memoria intacta, reintento correcto; período cerrado + limpieza → no borra.

### Tests de US1 (escribir primero, deben fallar)

- [X] T020 [P] [US1] Test del repositorio de fichadas con conexión falsa (registrar agrega/duplica por `rawHex`, sin `rawHex` se inserta siempre, `obtenerFichadasDelMes` convierte hora a minutos y **no expone `rawHex`**, error de conexión → `BaseNoDisponibleError`) en `tests/unit/oracle-fichadas-repository.test.js`
- [X] T021 [P] [US1] Prueba contra base real de `PKG_FICHADAS` (registrar, dedupe, orden por fecha/hora/legajo, contar, índice único) en `scripts/probar-pkg-fichadas.js`
- [X] T022 [P] [US1] Actualizar `tests/unit/consulta-programada-fichadas-sink.test.js`: el sink devuelve `{ guardadas, omitidas }`, cuenta como omitidas las de período cerrado y lanza si la persistencia falla
- [X] T023 [P] [US1] Test del scheduler `tests/unit/scheduler-limpiar-memoria.test.js`: con `limpiarMemoria` **no borra** si `omitidas > 0`, si la persistencia lanzó error, o si hay ciclo en curso; sí borra si `omitidas === 0` y hubo fichadas
- [X] T024 [P] [US1] Test de integración `tests/integration/servicio-corte-base.integration.test.js`: base caída → ciclo `error` con `BASE_NO_DISPONIBLE`, no se envía `0xA8`; al volver la base el siguiente ciclo guarda una sola vez (reloj y base falsos)

### Implementación de US1

- [X] T025 [US1] Crear `db/ddl/02_fichadas.sql` (`TM_FICHADAS` con identidad, `ux_fichadas_raw`, `ix_fichadas_periodo_legajo`, `ck`; empieza con `DROP TABLE`, como los DDL de vickyart)
- [X] T026 [US1] Escribir `db/plsql/pkg_fichadas.pks` y `db/plsql/pkg_fichadas.pkb` (`registrar`, `listar_periodo`, `contar`; errores -20111/-20114; `TO_CHAR()` en NUMBER concatenados; sin COMMIT) según `contracts/packages-plsql.md`
- [X] T027 [US1] Implementar `src/db/oracle-fichadas-repository.js` (`registrar(fichadas)`, `listarPeriodo`, y `obtenerFichadasDelMes` con la misma conversión que `archive-fichadas-provider.js`; sin exponer `rawHex`)
- [X] T028 [US1] Conectar `oracle` en `src/db/fabrica-persistencia.js` para `fichadasProvider` y `fichadasWriter`
- [X] T029 [US1] Modificar `createFichadasSink` en `src/cli/consulta-programada.js` para usar `fichadasWriter` y devolver `{ guardadas, omitidas }` (período cerrado cuenta como omitida y se loguea como hoy); el servicio no aborta si la base no responde al arrancar
- [X] T030 [US1] Modificar `src/scheduling/scheduler.js` y `src/service/consulta-programada-service.js`: tomar el resultado del sink y **no ejecutar `runClearSession` si `omitidas > 0`**; registrar `ultimaLimpieza = { ok: false, borrado: false, motivo: 'N fichadas de períodos cerrados sin guardar' }`
- [X] T031 [US1] Mensaje de la API de control en `src/cli/consulta-programada.js` (`/limpiar-memoria`) y de la UI `frontend/src/components/PanelMemoriaReloj.jsx` para el caso "no se borró: N fichadas de períodos cerrados"; ajustar `tests/contract/control-api-memoria-reloj.test.js` y `frontend/src/components/PanelMemoriaReloj.test.jsx`
- [X] T032 [US1] Usar la fábrica en `src/cli/calcular-presentismo.js` (comando `importar-fichadas`) para escribir fichadas por `fichadasWriter`; mover la lectura de exportes de sesión (`leerExportsDeSesion`) fuera de `file-fichadas-archive.js` a `src/output/sesiones-export.js`
- [X] T033 [US1] Validar quickstart §2–§4 (esquema + `npm run db:probar` de fichadas + corte de base); anotar el resultado en `db/README.md` — hecho contra Oracle Free real: `scripts/probar-pkg-fichadas.js` 20/20 y `tests/integration/fichadas-oracle.integration.test.js` (corte real con conexión rechazada) 2/2

**Checkpoint**: las fichadas se guardan en Oracle sin pérdida ni duplicados; el bug de la 043 queda corregido. Entregable por sí solo (con el resto aún en archivos).

> **Agregados durante la implementación de US1** (no estaban en la lista original): `src/db/llamar-package.js` (helper único de binds, con su test `tests/unit/db-llamar-package.test.js`), `src/presentismo/adapters/fichadas-dominio.js` (conversión fichada→dominio compartida por archivo y Oracle), `tests/helpers/registro-fichada.js` (+ su test) y `tests/integration/fichadas-oracle.integration.test.js` (contra base real, solo con `DB_EMPLEADOS_PRUEBAS=1`). Además: `getUltimoDetalle()` en el scheduler para que el motivo de un fallo llegue al usuario (el `ultimoCiclo` nunca llevaba `detail`), y cierre ordenado del pool en el servicio, el CLI y la web.

---

## Phase 4: User Story 3 — La web y el servicio trabajan juntos sin pisarse (Priority: P1)

**Goal**: períodos y sus ajustes, informes de cierre, padrón y vacaciones en la base, con token optimista en calendario/vacaciones por legajo, índices únicos de "una vigente" y operaciones multi-fila todo-o-nada; la web responde 503/409/412 con mensajes claros.

**Independent Test**: quickstart §7 — dos sesiones modifican el mismo calendario/legajo: la segunda recibe 409 sin pisar; web y servicio escriben a la vez sin interferirse; contrato de puertos verde con el adaptador Oracle.

### Tests de US3 (escribir primero, deben fallar)

- [X] T034 [P] [US3] Test del repositorio de presentismo con conexión falsa (mapeo de los 14 métodos del puerto, `__token` en `cargarCalendario`/`guardarCalendario`, `ConflictoConcurrenciaError`, motivo obligatorio antes de llamar al package) en `tests/unit/oracle-presentismo-repository.test.js`
- [X] T035 [P] [US3] Test del repositorio de padrón con conexión falsa (`obtenerCategoria`, `listar`, snapshot por período, período pinchado, `reemplazarSnapshot`) en `tests/unit/oracle-padron-repository.test.js`
- [X] T036 [P] [US3] Test del repositorio de vacaciones con conexión falsa (default sin fila, `__token`, `revertirAsignacion` solo si vigente) en `tests/unit/oracle-vacaciones-repository.test.js`
- [X] T037 [P] [US3] Prueba contra base real de `PKG_PRESENTISMO` (calendario con token, supersesión atómica de vigente, `ux_correcciones_vigente`, reversión, informes, **atomicidad con SAVEPOINT**, dos conexiones concurrentes) en `scripts/probar-pkg-presentismo.js`
- [X] T038 [P] [US3] Prueba contra base real de `PKG_PADRON` (reemplazo todo-o-nada, snapshot vacío) en `scripts/probar-pkg-padron.js`
- [X] T039 [P] [US3] Prueba contra base real de `PKG_VACACIONES` (token, conflicto, asignaciones) en `scripts/probar-pkg-vacaciones.js`
- [X] T040 [P] [US3] Test de contrato del router `tests/contract/web-api-errores-base.test.js`: `BaseNoDisponibleError` → `503 BASE_NO_DISPONIBLE` (sin credenciales en el mensaje), `ConflictoConcurrenciaError` → `409 CONFLICTO_CONCURRENCIA`, `TokenRequeridoError` → `412 TOKEN_REQUERIDO`
- [X] T041 [P] [US3] ~~Test del frontend para el mensaje global ante 503~~ — **no hace falta cambio en el frontend**: todos los clientes ya muestran `error.mensaje` y el servidor responde 503 con el mensaje claro (cubierto por T040 y por `tests/integration/web-oracle.integration.test.js`)

### Implementación de US3

- [X] T042 [P] [US3] Crear `db/ddl/01_periodos.sql` (`TM_PERIODOS` con `cerrado` virtual y trigger `trg_periodos_touch`, `TM_CORRECCIONES`, `TM_PAUSAS`, `TM_JUSTIFICACIONES` con `clave_vigente` virtual + `ux_*_vigente`, `TM_INFORMES_CIERRE`; secuencia para ids de pausa) según `data-model.md`
- [X] T043 [P] [US3] Crear `db/ddl/03_padron.sql` (`TM_PADRON_PERIODO`, `TM_PADRON`)
- [X] T044 [P] [US3] Crear `db/ddl/04_vacaciones.sql` (`TM_VACACIONES_LEGAJO` con `trg_vacleg_touch`, `TM_VACACIONES_ASIGNACIONES`)
- [X] T045 [US3] Escribir `db/plsql/pkg_presentismo.pks` y `.pkb` (calendario con token obligatorio si existe, listar/guardar/revertir correcciones, pausas y justificaciones con supersesión en `SAVEPOINT`, informes, `listar_periodos`; errores -20101…-20104)
- [X] T046 [P] [US3] Escribir `db/plsql/pkg_padron.pks` y `.pkb` (`reemplazar_snapshot` todo-o-nada, `obtener_snapshot`; -20121/-20124)
- [X] T047 [P] [US3] Escribir `db/plsql/pkg_vacaciones.pks` y `.pkb` (`cargar_legajo`, `guardar_legajo` con token, asignaciones; -20131…-20134)
- [X] T048 [US3] Implementar `src/db/oracle-presentismo-repository.js` (reutiliza la validación de motivo de `presentismo-repo-ops.js`; metadato no enumerable `__token`)
- [X] T049 [P] [US3] Implementar `src/db/oracle-padron-repository.js` (`EmployeeCategoryProvider`, `listar`, snapshot de un período, `reemplazarSnapshot`, y provider de empleados activos del período en curso que reemplaza a `local-file-active-employees-provider.js`)
- [X] T050 [P] [US3] Implementar `src/db/oracle-vacaciones-repository.js`
- [X] T051 [US3] Conectar `oracle` en `src/db/fabrica-persistencia.js` para `repo`, `vacacionesRepo`, `categoryProvider` y `activeEmployeesProvider`; habilitar el adaptador Oracle en la lista del contrato (T018) y hacer pasar `tests/contract/presentismo-ports.contract.test.js`
- [X] T052 [US3] Mapear los errores tipados a HTTP en `src/web/api/router.js` (503/409/412 con `{ error: { codigo, mensaje } }`, sin credenciales)
- [X] T053 [US3] Modificar `src/web/wiring.js` para construir repositorios y providers con la fábrica (sin `repoDir` cuando la persistencia es Oracle) y `src/web/padron-sync.js` para guardar el snapshot por el adaptador de padrón (mantiene la guarda de "no sobrescribir si llega vacío")
- [X] T054 [US3] Dejar de armar rutas de archivo en `src/web/api/calendario-handlers.js` y `src/web/api/informe-cierre-handlers.js` (`join(rutaCarpetaPeriodo(...))`): usar el provider de padrón pinchado al período
- [X] T055 [US3] Usar la fábrica en `src/cli/calcular-presentismo.js` (calcular, `sincronizar-padron`) y en `src/cli/consulta-programada.js` (`--padron archivo` → snapshot del período en curso)
- [X] T056 [US3] ~~Mensaje global ante 503 en `frontend/src/api/base.js`~~ — resuelto en el servidor: el router responde `503 BASE_NO_DISPONIBLE` con "No se puede conectar con la base de datos. Reintentá en unos minutos." y los clientes ya lo muestran sin cambios
- [X] T057 [US3] Validar quickstart §3 (contrato de puertos con Oracle) y §7 (concurrencia de calendario/legajo); anotar resultados en `db/README.md`

**Checkpoint**: todo el estado operativo (períodos, fichadas, padrón, vacaciones) opera sobre Oracle detrás del selector, con concurrencia segura.

> **Agregados / cambios durante la implementación de US3** (no estaban en la lista original):
> - `src/db/contexto-solicitud.js` (+ `tests/unit/contexto-solicitud.test.js`): el token optimista se transporta por **contexto de request** (`AsyncLocalStorage`) y no por el objeto de dominio (ver research R5), y el pool registra el error de base del request para que el router lo informe aunque un handler lo envuelva. Evitó tocar dominio, servicio y ~30 `catch` de handlers.
> - `src/presentismo/adapters/padron-dominio.js` (normalización del padrón compartida archivo/Oracle) y el objeto `padron` de la fábrica (`existeSnapshot`, `leerSnapshot`, `guardarSnapshot`, `categoryProviderDePeriodo`): handlers, `padron-sync` y CLI dejaron de armar rutas de archivo.
> - `scripts/_prueba.js` (runner común de las pruebas contra base real) y `tests/integration/web-oracle.integration.test.js` (la web completa en modo Oracle contra la base real).
> - Las tablas hijas del estado del período **no tienen FK** a `TM_PERIODOS` (el estado existe aunque no haya calendario; el contrato de puertos lo exige); `TM_PAUSAS` tiene `orden` identidad.
> - Caché por TTL (30 s) en el padrón de Oracle para no hacer ~500 consultas por pantalla.

---

## Phase 5: User Story 4 — Configuración, roles y parámetros editables en la base (Priority: P2)

**Goal**: categorías/modalidades, motivos de ausencia, configuración de vacaciones, roles y parámetros del servicio viven en `TM_CONFIGURACION`; el dominio y la ACL siguen leyendo de forma síncrona (ConfigStore); la página Configuración guarda con token y `controlPort` deja de ser editable.

**Independent Test**: quickstart §7 y §8 — editar cada configuración, reiniciar procesos → se conserva; dos pestañas → 409; `.env` viejo con `FICHADAS_HOST` distinto → aviso y se usa el de la base.

### Tests de US4 (escribir primero, deben fallar)

- [X] T058 [P] [US4] Test del `ConfigStore` con conexión falsa (getters **síncronos** tras `refrescar()`, refresco solo si cambió el token, escritura con token, conflicto, base caída → 503 sin servir configuración vieja) en `tests/unit/oracle-config-store.test.js`
- [X] T059 [P] [US4] Prueba contra base real de `PKG_CONFIGURACION` (alta sin token, token obligatorio si existe, conflicto, `tokens`, `ck_config_clave`) en `scripts/probar-pkg-configuracion.js`
- [X] T060 [P] [US4] Actualizar `tests/contract/web-api-configuracion.test.js`: `GET` devuelve `token`, `PUT/POST` exigen `?token=` (412 sin token, 409 con token viejo), `controlPort` rechazado con `400 CONFIGURACION_INVALIDA`
- [X] T061 [P] [US4] Test de precedencia de parámetros del servicio (argumento CLI > base > default; aviso si `FICHADAS_*` del entorno difiere; reintento si la base no responde, sin abortar) en `tests/unit/consulta-programada-parametros.test.js`
- [X] T062 [P] [US4] Tests de frontend: `frontend/src/api/configuracion-client.test.jsx` (`.jsx` para que `node --test` de la raíz no lo tome; guarda y envía `token`, maneja 409/412), `frontend/src/components/FormularioConexionReloj.test.jsx` (sin `controlPort`, aviso de conflicto), `TablaMotivosAusencia.test.jsx`, `FormularioCategoriasModalidades.test.jsx`

### Implementación de US4

- [X] T063 [US4] Crear `db/ddl/05_configuracion.sql` (`TM_CONFIGURACION`, `ck_config_clave`, `trg_config_touch`)
- [X] T064 [US4] Escribir `db/plsql/pkg_configuracion.pks` y `.pkb` (`obtener`, `guardar`, `tokens`; -20141…-20143)
- [X] T065 [P] [US4] Extraer los validadores de parámetros de `src/config/env-file.js` (`CAMPOS`, defaults, validaciones, sin `controlPort`) a `src/config/parametros-servicio.js` (puro, sin I/O de archivos)
- [X] T066 [US4] Implementar `src/db/oracle-config-store.js` (snapshot en memoria por clave, `refrescar()` por `tokens`, objetos `categoriasConfig`, `motivosAusenciaConfig`, `vacacionesConfig`, `rolesConfig` con la **misma interfaz** que arma hoy `wiring.js`, y `guardar(clave, valor, token, usuario)`; reutiliza `parse*Config` existentes)
- [X] T067 [US4] Llamar `await ctx.configStore.refrescar()` al inicio de cada request en `src/web/api/router.js` y construir el store en `src/web/wiring.js` (reemplaza las lecturas de `config/*.json` y `rolesConfigPath`); `PRESENTISMO_RESUMEN_PERIODO` pasa a leerse del documento `servicio`
- [X] T068 [US4] Reescribir `src/web/api/configuracion-handlers.js` sobre el `ConfigStore` (lectura con `token`, escritura con `?token=`, sin `controlPort`, sin `env-file.js`; mantiene el aviso de reinicio)
- [X] T069 [US4] Leer los parámetros del servicio desde la base al arrancar en `src/cli/consulta-programada.js` (precedencia `argumento > base > default`, aviso por variables legadas distintas, reintento si la base no responde)
- [X] T070 [P] [US4] Ajustar `frontend/src/api/configuracion-client.js` (token por documento, `409`/`412`) y los formularios `frontend/src/components/FormularioConexionReloj.jsx` (quitar `controlPort`), `TablaMotivosAusencia.jsx`, `FormularioCategoriasModalidades.jsx` (aviso "Otro usuario modificó esta configuración" y recarga)
- [X] T071 [US4] Verificar que `tests/unit/autorizacion.test.js`, `tests/unit/roles-config.test.js` y `tests/contract/web-api-acl.test.js` siguen pasando con `rolesConfig` del `ConfigStore` (sin tocar `src/web/acl/autorizacion.js`)
- [X] T072 [US4] Validar quickstart §7 (conflicto en Configuración) y §8 (persistencia tras reinicio); anotar resultados en `db/README.md`

**Checkpoint**: configuración, roles y parámetros del servicio en la base; el dominio y la ACL no cambiaron.

---

## Phase 6: User Story 5 — Instalar y actualizar la base de forma reproducible (Priority: P2)

**Goal**: un técnico crea el esquema desde cero, lo verifica, siembra la configuración inicial y aplica cambios futuros mediante migraciones numeradas; la base se actualiza primero.

**Independent Test**: quickstart §2 — en una base vacía, `db:crear-esquema` + `db:instalar` + `db:sembrar` + `db:verificar` dejan todo `VALID`; re-ejecutar `db:instalar` aborta sin borrar; una migración idempotente se aplica dos veces sin error.

### Tests de US5

- [X] T073 [P] [US5] Test de los scripts de despliegue (orden de `db/ddl` y `db/plsql` en `02_actualizar_codigo.sql`, guarda de `01_instalacion_inicial.sql` que aborta si hay `TM_PERIODOS`, y que los `DROP TABLE` solo existen en `db/ddl/`) en `tests/unit/despliegue-db.test.js`
- [X] T074 [P] [US5] Test de `scripts/sembrar-configuracion.js` con conexión falsa (insert-si-no-existe de `categorias`, `motivos-ausencia`, `vacaciones`, `roles`, `servicio` desde `config/*.example.json`; segunda corrida no pisa nada) en `tests/unit/sembrar-configuracion.test.js`

### Implementación de US5

- [X] T075 [US5] Escribir `deploy/db/01_instalacion_inicial.sql` (guarda: aborta si ya hay tablas; ejecuta los `db/ddl/*.sql` y delega en 02) y `deploy/db/02_actualizar_codigo.sql` (`@@` de cada package en orden; no destructivo)
- [X] T076 [P] [US5] Escribir `deploy/db/verificar.sql` (lista tablas, packages y objetos `INVALID`) y completar `db/README.md` (orden de despliegue, convenciones, desviaciones, revisión de PR con los `grep` del contrato)
- [X] T077 [P] [US5] Crear `deploy/db/migraciones/README.md` (reglas de vickyart: numeración, idempotentes, sin `DROP TABLE`, cabecera, `COMMIT`, antes de `02`) con la tabla de registro de aplicadas vacía
- [X] T078 [US5] Implementar `scripts/sembrar-configuracion.js` (carga la configuración inicial desde `config/*.example.json` en `TM_CONFIGURACION` solo si no existe la clave; para instalaciones nuevas sin migración) y el script npm `db:sembrar`
- [X] T079 [P] [US5] Escribir `docs/despliegue-bd.md` (crear esquema como DBA, instalar, verificar, actualizar, migraciones, "la base primero") y modificar `deploy/actualizar.sh` para recordar/avisar el orden base → aplicación
- [X] T080 [US5] Validar quickstart §2 completo en una base vacía; ajustar el §8 del quickstart reemplazando el ejemplo "`001_*.sql`" por una migración de prueba temporal creada con `scripts/aplicar-sql.js`

**Checkpoint**: instalación y actualización reproducibles y documentadas.

---

## Phase 7: User Story 2 — Migración de los datos existentes sin pérdida (Priority: P1)

**Goal**: una migración idempotente, no destructiva y verificable lleva `data/` y `config/` (y los parámetros del `.env`) a la base; el informe compara archivos vs base; una comparación de resultados prueba la equivalencia.

**Independent Test**: quickstart §5 y §6 sobre una **copia** de `data/` y `config/`: dos corridas con 0 importados en la segunda, conteos iguales por tipo y 0 diferencias de resultados.

### Tests de US2 (escribir primero, deben fallar)

- [X] T081 [P] [US2] Crear el fixture `tests/fixtures/migracion/` (réplica mínima de `data/P<AAAAMM>/*` con un período abierto y uno cerrado, `vacaciones.json`, `config/*.json`, un `.env` con parámetros y **un archivo corrupto**)
- [X] T082 [P] [US2] Test de lectura de archivos y de errores (archivo ilegible listado y salteado sin abortar; `.bak-*` ignorados) en `tests/unit/migracion-lectura.test.js`
- [X] T083 [P] [US2] Test de idempotencia con conexión falsa (segunda corrida: 0 importados y `ya existían = N`; período existente se salta entero; interrupción a mitad de período → rollback y se completa al re-ejecutar; nunca modifica los archivos de origen: hash antes/después) en `tests/unit/migracion-idempotencia.test.js`
- [X] T084 [P] [US2] Test del informe y de `verificar-migracion` (conteos por tipo, marca de diferencias, exit code ≠ 0 si difieren) en `tests/unit/migracion-informe.test.js`
- [X] T085 [P] [US2] Prueba contra base real `scripts/probar-migracion.js` (dos corridas sobre el fixture, conteos, `TM_MIGRACION_ARCHIVOS`, hash de archivos intacto)

### Implementación de US2

- [X] T086 [US2] Crear `db/ddl/06_migracion.sql` (`TM_MIGRACION_ARCHIVOS` con `informe CLOB IS JSON`)
- [X] T087 [US2] Implementar `src/db/migracion-archivos.js` (único módulo que lee los JSON legados; por período: una transacción con `SAVEPOINT` que inserta calendario, correcciones, pausas, justificaciones, informe y padrón solo si el período no existe; fichadas por `MERGE` de `raw_hex`; vacaciones/configuración/parámetros insert-si-no-existe; devuelve el informe por tipo `archivos | importados | ya existían | omitidos | base`); incluye el helper de ruta por período que hoy está en `periodo-storage.js`. **Implementado** con el package de copia exacta `PKG_MIGRACION` (desviación documentada en `contracts/packages-plsql.md`)
- [X] T088 [US2] Implementar `scripts/migrar-archivos-a-oracle.js` (`--ensayo` por defecto, `--aplicar`, `--data-dir`, `--config-dir`, `--env-file`; imprime el informe; guarda el resultado en `TM_MIGRACION_ARCHIVOS`)
- [X] T089 [P] [US2] Implementar `scripts/verificar-migracion.js` (cuenta en archivos y en base por tipo y marca diferencias)
- [X] T090 [P] [US2] Implementar `scripts/comparar-resultados.js` (calcula presentismo, resumen del período e informe de cierre de **todos** los períodos con el adaptador de archivo y con el de Oracle y compara; salida con diferencias o "0 diferencias")
- [X] T091 [US2] Ejecutar la migración sobre una copia del zip `datos-pre-oracle-2026-11-24.zip` (quickstart §5 y §6): dos corridas, verificación y comparación; registrar los conteos y el resultado en `specs/044-repositorio-oracle/resultados-migracion.md`

**Checkpoint**: la migración está probada y los resultados son idénticos; listos para el corte.

---

## Phase 8: User Story 6 — Retiro definitivo de los archivos de datos (Priority: P3)

**Goal**: tras verificar la migración, el sistema deja de leer/escribir archivos de estado; se eliminan el selector transitorio y los adaptadores de archivo; la documentación y los ejemplos reflejan el nuevo funcionamiento; versión mayor.

**Independent Test**: quickstart §9 — con `data/` y `config/*.json` renombrados, web, servicio y CLI funcionan igual; la documentación no menciona los archivos como almacenamiento.

> **Precondición (no es una tarea de código)**: la migración de producción se hizo y verificó (`db:verificar-migracion` sin diferencias), con el snapshot a mano. Sin eso, **no empezar esta fase**.

- [X] T092 [US6] Eliminar `PRESENTISMO_PERSISTENCIA`: la fábrica `src/db/fabrica-persistencia.js`, `src/web/wiring.js` y `src/cli/*.js` usan siempre Oracle
- [X] T093 [US6] Borrar los adaptadores de archivo `src/presentismo/adapters/file-presentismo-repository.js`, `file-vacaciones-repository.js`, `file-fichadas-archive.js`, `archive-fichadas-provider.js`, `file-padron-category-provider.js`, `src/roster/local-file-active-employees-provider.js` y `src/config/env-file.js`; quitar `loadXConfig`/`saveXConfig` de archivo de `categorias-config.js`, `motivos-ausencia-config.js`, `vacaciones-config.js`, `roles-config.js` (se conservan los `parse*`); `in-memory-presentismo-repository.js` queda solo para tests
- [X] T094 [US6] Actualizar o eliminar los tests que cubrían los adaptadores de archivo (`tests/unit/file-*`, el caso `archivo` del contrato `tests/contract/presentismo-ports.contract.test.js` y de `tests/unit/fabrica-persistencia.test.js`) y comprobar que `node --test` y `vitest` siguen en verde
- [X] T095 [P] [US6] Actualizar `docs/presentismo.md` (informe de cierre y almacenamiento en la base) y `docs/despliegue-linux.md` (§8 y despliegue: Oracle, orden base→aplicación, variables `DB_EMPLEADOS_*`)
- [X] T096 [P] [US6] Actualizar `.env.example` (agregar `DB_EMPLEADOS_*`; quitar las variables retiradas de `contracts/env.md`) y `config/*.example.json` (se conservan solo como semilla, con comentario en `db/README.md`)
- [X] T097 [P] [US6] Actualizar `deploy/*.service`, `deploy/instalar.sh` y `deploy/actualizar.sh` para las variables nuevas y el orden de despliegue
- [X] T098 [US6] Subir la versión a `2.0.0` en `package.json` y `frontend/package.json`; completar el Sync Impact Report con los documentos corregidos; actualizar el estado del spec a `Implemented`
- [X] T099 [US6] Validar quickstart §9 (renombrar `data/` y `config/*.json` y recorrer web, servicio y CLI)

**Checkpoint**: sin archivos de estado; documentación al día.

---

## Phase 9: Polish y transversales

- [X] T100 [P] Correr la suite completa `node --test`, `cd frontend && npx vitest run` y `npm run db:probar`; resolver cualquier fallo (el fallo previo de `GET /api/motivos-ausencia` es ajeno: documentarlo si persiste) **Hecho (2026-12-01)**: `npm test` 671 OK / 0 fallas (227 omitidos sin base); `npm run test:db` 895/905 — los 10 que fallan dependen del día del mes (días 1 y 2) y ya fallaban en `main` antes de la 044; frontend `vitest` 242/242; `db:probar` contra `DB_EMPLEADOS_PRUEBAS` 151 OK / 0 fallas.
- [X] T101 [P] Revisión de la PR según la constitución: `grep` de SQL/`oracledb` fuera de `src/db/` y `scripts/`, packages sin lógica de dominio ni `COMMIT`, ningún log con credenciales, `raw_hex` o nombres; adjuntar el resultado a la descripción **Hecho (2026-12-01)**: sin `oracledb` ni SQL fuera de `src/db/` y `scripts/`; ningún `COMMIT`/`ROLLBACK` en `db/plsql/` (el único `COMMIT` está en el script de despliegue `02_actualizar_codigo.sql`); los packages solo validan forma y persisten (p. ej. `saldo` de vacaciones se guarda tal cual, lo calcula el dominio en Node); ningún log con credenciales, `raw_hex` ni nombres (los errores de base se reducen a una categoría de diagnóstico). Resultado adjunto en PR #49.
- [X] T103 [P] Optimizar las lecturas por legajo (N+1) del cálculo. **Medido** (500 legajos, 23.000 fichadas, `GET /api/resumen-periodo`, mismo entorno): modo archivo **10,5 s** (relee y parsea todo el JSON del período por cada legajo) y modo Oracle **8,1 s** — Oracle NO es más lento que lo actual, pero ambos superan los 2 s de SC-006. Causa en Oracle: ~5 consultas por legajo (calendario, correcciones, pausas, justificaciones, fichadas; ~3-5 ms c/u) = ~2.500 viajes a la base por pantalla; traer el período completo de fichadas en una llamada cuesta 215 ms. Solución recomendada: **caché de lecturas con alcance de REQUEST** en los adaptadores de `src/db/` apoyada en `src/db/contexto-solicitud.js` (la primera lectura de un período trae todos los legajos —una consulta por tabla— y las siguientes se resuelven en memoria; las escrituras del mismo request la invalidan). Es seguro (consistente dentro del request, sin datos viejos entre requests) y no cambia el puerto del dominio. Medir antes/después con `node --env-file=.env.db-dev scripts/medir-resumen.js` **Hecho (2026-12-01)**: caché con alcance de request implementada; 7,8 s → 0,54–0,67 s (ver `db/README.md` § T103).
- [ ] T102 Abrir la PR con la descripción: orden de despliegue (base → migración → aplicación), plan de reversión (tag `snapshot-pre-oracle-2026-11-24` + zip), límites conocidos; tras el merge, eliminar la rama y etiquetar `v2.0.0`

---

## Dependencias y orden de ejecución

### Entre fases

- **Setup (1)** → **Foundational (2)** → bloquea todo lo demás.
- **US1 (3)** depende solo de Foundational. Es el MVP y puede entregarse solo.
- **US3 (4)** depende de Foundational; comparte `fabrica-persistencia.js`, `consulta-programada.js` y `wiring.js` con US1 (editar en secuencia, no en paralelo).
- **US4 (5)** depende de Foundational y de US3 (`router.js`, `wiring.js`).
- **US5 (6)** depende de los DDL y packages de US1/US3/US4 (los empaqueta en `01/02`).
- **US2 (7)** depende de US1, US3, US4 y US5 (necesita todos los adaptadores y el instalador).
- **US6 (8)** depende de US2 **ejecutada y verificada en producción**.
- **Polish (9)** al final.

### Dentro de cada historia

Tests (fallando) → DDL → package PL/SQL → adaptador JS → cableado → validación del quickstart.

### Oportunidades de paralelismo

- Setup: T002, T003, T004.
- Foundational: pares test+implementación de distintos módulos (T005–T006, T008–T009, T010–T011, T012–T013) corren en paralelo entre sí; T014, T016, T018, T019 también.
- Cada historia: todos sus tests `[P]` a la vez; los DDL y packages de tablas distintas (T042–T044, T046–T047, T049–T050) a la vez.
- Con más de una persona: US3 (backend de presentismo) y US4 (configuración + frontend) pueden avanzar en paralelo tras T017, coordinando `wiring.js` y `router.js`.

### Ejemplo de paralelismo (US1)

```text
En paralelo:  T020 (repo fichadas), T021 (probar-pkg-fichadas), T022 (sink), T023 (scheduler), T024 (corte de base)
Luego:        T025 → T026 → T027 → T028 → T029 → T030 → T031/T032 → T033
```

## Estrategia de implementación

1. **MVP = Setup + Foundational + US1**: fichadas en Oracle, bug de la 043 corregido, todo lo demás sigue en archivos. Se puede revisar y desplegar solo.
2. **Incrementos**: US3 → US4 → US5 → US2. Después de cada uno, el sistema sigue operativo con `PRESENTISMO_PERSISTENCIA=archivo` (default) y se puede probar con `oracle` en un entorno de prueba.
3. **Corte**: con la migración verificada (US2) y la comparación en cero, se hace el corte en producción: base (00/01/02 + sembrar) → migración → cambio de `PRESENTISMO_PERSISTENCIA=oracle` → observación. Recién entonces US6 elimina el selector y los archivos.
4. **Reversión**: antes del corte, volver a `archivo`; después del corte, restaurar el tag y el zip (se pierde lo escrito en la base desde el corte).

## Notas

- Cada tarea con "primero tests" requiere ver el test **fallar** antes de implementar.
- Hacer commit por tarea o por grupo lógico; detenerse en cada checkpoint para validar la historia por separado.
- El dominio (`src/presentismo/domain/`, `src/presentismo/service/`) **no se modifica**; si una tarea lo requiere, es una señal de que el diseño debe revisarse.
