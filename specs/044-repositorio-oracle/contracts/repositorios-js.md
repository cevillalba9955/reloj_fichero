# Contrato: adaptadores JS en `src/db/` (detrás de los puertos existentes)

Los puertos no cambian (`src/presentismo/ports/index.js`): el dominio (`calcular-presentismo-service`, cálculo de jornada,
resúmenes, informes) **no se modifica** (FR-013). Todo SQL y toda llamada a un package vive en `src/db/` (Principio II).
Nada fuera de `src/db/` importa `oracledb`.

## Módulos nuevos

| Módulo | Implementa | Reemplaza |
|---|---|---|
| `src/db/pool.js` | pool perezoso `getConnection()` / `ejecutar(fn)` (commit/rollback, `callTimeout`), cierre ordenado | conexión efímera ad hoc |
| `src/db/config-empleados.js` | lee y valida `DB_EMPLEADOS_*` fail-fast (nombra faltantes, **sin exponer valores**) | — |
| `src/db/errores.js` | errores tipados (ver abajo) y `traducirErrorOracle(err)` | — |
| `src/db/oracle-presentismo-repository.js` | `PresentismoRepository` (incluye informe de cierre) | `file-presentismo-repository.js`, `in-memory` queda solo para tests |
| `src/db/oracle-fichadas-repository.js` | `FichadasProvider` + `registrar` (usado por el sink) | `file-fichadas-archive.js`, `archive-fichadas-provider.js` |
| `src/db/oracle-padron-repository.js` | `EmployeeCategoryProvider` + `listar` + snapshot (lectura/escritura) + provider de empleados activos | `file-padron-category-provider.js`, `local-file-active-employees-provider.js` |
| `src/db/oracle-vacaciones-repository.js` | `VacacionesRepository` | `file-vacaciones-repository.js` |
| `src/db/oracle-config-store.js` | `categoriasConfig`, `motivosAusenciaConfig`, `vacacionesConfig`, `rolesConfig`, parámetros del servicio; `refrescar()`; escritura con token | `loadXConfig(path)`, `saveXConfig(path)`, `env-file.js` |
| `src/db/oracle-roster-repository.js` (existente) | padrón de RRHH, **solo lectura, credenciales `RRHH_ORACLE_*`** | sin cambios |

`src/db/` conserva `oracle-roster-*` sin tocar: su conexión efímera y su categorización de errores se reutilizan en `errores.js`.

## Errores tipados (`src/db/errores.js`)

| Clase | Origen | HTTP (web) | Servicio de fichadas |
|---|---|---|---|
| `BaseNoDisponibleError` (`categoria`: `conexion` / `autenticacion` / `timeout`) | `ORA-12541/12170/03113/…`, login, `callTimeout` | `503 BASE_NO_DISPONIBLE` | ciclo `error`, **no borra memoria del reloj**, reintenta |
| `FormaInvalidaError` (`campo`) | -20x01 | `400` (código del endpoint, como hoy) | ciclo `error` |
| `ConflictoConcurrenciaError` | -20x02 / `p_conflicto` | `409 CONFLICTO_CONCURRENCIA` | — |
| `TokenRequeridoError` | -20x03 | `412 TOKEN_REQUERIDO` | — |
| `IntegridadError` | -20x04 / ORA-00001 / ORA-02291 | `409` (código del endpoint) | ciclo `error` |

El mensaje del error **nunca** incluye usuario, contraseña, cadena de conexión ni `rawHex` (Principio V); se conserva solo la categoría
de diagnóstico (mismo criterio que `rosterError` de `oracle-roster-repository.js`).

## Semántica por puerto (equivalencia con el adaptador de archivo)

- `cargarCalendario(periodo)` → el `calendario` (sin campos extra) y anota su token en el contexto del request; `null` si no existe.
- `guardarCalendario(cal)` → envía el token anotado por la carga del mismo request (obligatorio si la fila ya existe; `ConflictoConcurrenciaError` si no coincide) y anota el nuevo; devuelve sin valor. Funciona aunque `cal` sea un objeto nuevo (el dominio los reconstruye).
- `listarPeriodos()` → `YYYYMM` ascendentes (igual que el escaneo de carpetas).
- `guardarCorreccion` / `guardarJustificacion` → exigen motivo (`motivoId` en justificación) **antes** de llamar al package (misma validación que `presentismo-repo-ops`); la
  supersesión de la vigente previa ocurre en el package, atómica.
- `revertirCorreccion` / `revertirPausa` / `revertirJustificacion` → como hoy; `revertirJustificacion` devuelve `boolean` y registra `reversion {autor, fechaHora}`.
- `guardarPausa` → devuelve el `id`.
- `guardarInformeCierre` / `cargarInformeCierre` → mapa por tramo o `null`.
- `obtenerFichadasDelMes(legajo, periodo)` → misma conversión que hoy (hora a minutos-del-día, `id` estable, **nunca expone `rawHex`** al dominio).
- Vacaciones: `cargarLegajo` devuelve el default `{saldo:0, …}` si no existe; `guardarLegajo` usa el token anotado por la carga del mismo request (clave `vacaciones:<legajo>`).
- Padrón: `createOraclePadronRepository` es a la vez `EmployeeCategoryProvider`, proveedor de empleados activos y lectura/escritura del snapshot; **caché por período con TTL (30 s, `ttlMs`)** porque el dominio pregunta la categoría por legajo (~500 por pantalla); `guardarSnapshot` la invalida. El período lo resuelve el adaptador (`mesActualPeriodo(now())`, o el fijado por constructor para el informe de cierre), igual que hoy.

## Nombres y formas fijadas al implementar

- Pool: `crearPool({ config, cargarDriver })` → `{ ejecutar(fn), cerrar() }`; `fn(conexion, driver)`; COMMIT/ROLLBACK a cargo de `ejecutar` (los packages no los hacen).
- Fábricas de adaptador: `createOraclePresentismoRepository({ pool })`, `createOracleFichadasRepository({ pool })`, `createOraclePadronRepository({ pool, now })`, `createOracleVacacionesRepository({ pool })`, `createOracleConfigStore({ pool })`.
- `fichadasWriter.registrarPeriodo({ periodo, fichadas, now? })` → `Promise<{ agregadas, duplicadas, total }>` (dedupe por `rawHex`); es lo que usa el sink del servicio.
- `crearPersistencia({ env, now })` (`src/db/fabrica-persistencia.js`) devuelve `{ repo, vacacionesRepo, fichadasProvider, fichadasWriter, categoryProvider, activeEmployeesProvider }`.
- Las pruebas que borran datos (contrato de puertos con Oracle) exigen además `DB_EMPLEADOS_PRUEBAS=1` (`tests/helpers/oracle-presentismo-fabrica.js`).

## Cableado

- `crearContextoWeb(env)` (`src/web/wiring.js`) y `src/cli/*.js` construyen los adaptadores según `PRESENTISMO_PERSISTENCIA`
  (`archivo` | `oracle`, **transitorio**, R11; se elimina en la fase final).
- Al inicio de cada request web, el router llama `await ctx.configStore.refrescar()` (R6) antes de despachar.
- Cierre ordenado: `SIGTERM` → `pool.close(10)`.

## Servicio de fichadas (`src/cli/consulta-programada.js`)

- `createFichadasSink({ fichadasRepo, presentismoRepo, … })` devuelve `{ guardadas, omitidas }` (R10).
- `scheduler.tick({ limpiarMemoria })`: **no borra** si el sink devolvió `omitidas > 0`, si la persistencia lanzó error, o si hubo ciclo en curso.
- Arranca aunque la base no responda; los parámetros del servicio se leen de la base al arrancar y se reintentan hasta lograrlo,
  con un mensaje claro por ciclo (no aborta el proceso).
