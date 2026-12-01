# Research: Repositorio Oracle (persistencia total en `db_empleados`)

**Feature**: 044-repositorio-oracle · **Fecha**: 2026-11-24

Fuentes: código de rs956 (adaptadores de archivo, wiring, CLI), proyecto hermano `vickyart`
(`c:/ai/vickyart`: `db/`, `deploy/db/`, `scripts/`, `docker/`) y la constitución v2.0.0.
No quedaron `NEEDS CLARIFICATION` abiertos.

## Inventario de lo que se reemplaza

| Hoy (archivo) | Quién lo usa | Puerto / módulo |
|---|---|---|
| `data/P<AAAAMM>/calendario.json` (calendario + correcciones + pausas + justificaciones) | web, CLI `calcular-presentismo`, servicio (sink) | `PresentismoRepository` (`file-presentismo-repository.js` + `presentismo-repo-ops.js`) |
| `data/P<AAAAMM>/informe-cierre.json` | web | `PresentismoRepository.guardar/cargarInformeCierre` |
| `data/P<AAAAMM>/fichadas.json` | servicio (escribe), web/CLI (leen) | `file-fichadas-archive.js` + `archive-fichadas-provider.js` (`FichadasProvider`) |
| `data/P<AAAAMM>/padron.json` | web, CLI, servicio | `file-padron-category-provider.js`, `local-file-active-employees-provider.js`, `padron-sync.js` |
| `data/vacaciones.json` | web | `VacacionesRepository` (`file-vacaciones-repository.js`) |
| `config/categorias.json`, `motivos-ausencia.json`, `vacaciones.json` | web (lectura en caliente + edición) | `categorias-config.js`, `motivos-ausencia-config.js`, `vacaciones-config.js` |
| `config/roles.json` | web (ACL, lectura sincrónica por request) | `roles-config.js` |
| `.env` (parámetros editables) | servicio (al arrancar), web (resumen) | `env-file.js` |
| `config/active-employees.json` | servicio en modo `--padron archivo` | `local-file-active-employees-provider.js` |

**Fuera de alcance (no es "estado")**: logs (`logs/`), exportes de sesión del CLI `consultar-fichadas` (`output/`),
`config/*.bak-*`. Siguen siendo archivos.

## Decisiones

### R1 — Acceso: `node-oracledb` (thin) con pool, llamando a packages PL/SQL
- **Decisión**: un pool por proceso (`oracledb.createPool`, creado de forma perezosa) en `src/db/pool.js`; cada
  operación toma una conexión, llama a un procedimiento de `PKG_*` y la devuelve. Sin ORDS.
- **Rationale**: lo decidió el usuario; ya existe `oracle-roster-repository` con el mismo driver. El pool evita abrir
  una conexión por request (la web es de larga vida). Pool chico (min 1, max 4) por el volumen.
- **Alternativas**: ORDS REST como vickyart (descartada: suma una capa y un servicio sin SPA que lo necesite);
  conexión efímera por llamada como el padrón (descartada: costo de login por request).

### R2 — Esquema `db_empleados`, usuario único con DDL propio
- **Decisión**: el usuario/esquema `DB_EMPLEADOS` es dueño de tablas, triggers y packages. La aplicación se conecta
  con ese mismo usuario (como `VICKYART`), credenciales en `DB_EMPLEADOS_*`. El padrón de RRHH conserva su acceso de
  solo lectura (`RRHH_ORACLE_*`) y credenciales distintas (FR-017).
- **Rationale**: es la forma de vickyart y la que la constitución pide (esquema propio con credenciales propias).
- **Alternativa**: usuario de aplicación separado del dueño con `EXECUTE` sobre los packages (más estricto, más
  trabajo de grants); se deja como mejora futura, no bloquea.

### R3 — Modelo de tablas: columnas de clave + documento JSON (`CLOB CHECK (IS JSON)`)
- **Decisión**: cada tabla tiene columnas para lo que se consulta/filtra/ordena (periodo, legajo, fecha, vigente, raw_hex…)
  y una columna `datos CLOB CHECK (datos IS JSON)` con el objeto de dominio completo, tal como lo manejan los
  adaptadores de archivo hoy.
- **Rationale**: (1) fidelidad: el round-trip del objeto no pierde campos, así el dominio no cambia (FR-013) y el
  informe de comparación (SC-004) es exacto; (2) mismo criterio que vickyart (`parametros`/`desarrollo` como
  `CLOB IS JSON`, no el tipo `JSON` nativo, por la compatibilidad con 19c y con `JSON_QUERY … RETURNING CLOB`);
  (3) permite normalizar más adelante sin tocar el dominio.
- **Alternativa**: normalizar totalmente cada objeto en columnas (descartada: acopla el esquema a la forma actual de
  cada corrección/pausa y multiplica migraciones por cambios menores de dominio).

### R4 — Reglas "una vigente por clave" = integridad, no regla de negocio
- **Decisión**: `TM_CORRECCIONES` y `TM_JUSTIFICACIONES` tienen una columna virtual `clave_vigente` (no nula solo
  si `vigente = 1`) con índice único; el package marca como no vigente la anterior y inserta la nueva dentro de un
  `SAVEPOINT`. La validación "motivo obligatorio" sigue en el dominio/adaptador JS (hoy en `presentismo-repo-ops`).
- **Rationale**: respeta "packages de solo persistencia" (Principio VI): el índice único garantiza integridad aunque
  dos procesos escriban a la vez; la regla de negocio (¿se puede corregir?) no entra al package.

### R5 — Concurrencia: token `updated_at` donde hay "documentos" reescritos; append-only en el resto
- **Decisión**:
  - *Con token* (`updated_at TIMESTAMP(6)` UTC por trigger, formato `YYYY-MM-DD"T"HH24:MI:SS.FF6"Z"` — microsegundos para que dos
    escrituras en el mismo milisegundo no compartan token):
    `TM_PERIODOS` (calendario), `TM_VACACIONES_LEGAJO`, `TM_CONFIGURACION`. Regla: **el token es obligatorio si la fila
    ya existe** (`-20103` sin token, `-20102` conflicto).
  - *Sin token* (solo agregan o marcan no-vigente, atómicamente): correcciones, pausas, justificaciones, fichadas,
    informes de cierre, asignaciones.
  - **El token NO viaja en el objeto de dominio** (decisión corregida al implementar US3): el dominio reconstruye los
    calendarios con `{...cal}` y `generarCalendario(periodo, esquema, previo)` crea un objeto nuevo, así que un campo del
    objeto —enumerable o no— se perdería, y obligaría a tocar el dominio/servicio. Se transporta por el **contexto del
    request** (`src/db/contexto-solicitud.js`, `AsyncLocalStorage`): al cargar, el adaptador anota el token de esa entidad
    (`calendario:<periodo>`, `vacaciones:<legajo>`); al guardar, lo envía como esperado y anota el nuevo. Cada request
    tiene su propio mapa (dos usuarios no se mezclan; probado con requests concurrentes). Fuera de un request (CLI,
    pruebas) rige un respaldo de proceso con el último token visto. Los flujos de la web cargan→modifican→guardan dentro
    del mismo request, así que el conflicto detecta el pisado concurrente real.
  - **El conflicto se decide en una sola sentencia**: el token se compara en el `WHERE` del propio `UPDATE`
    (`... AND TO_CHAR(updated_at, fmt) = p_esperado_token`); 0 filas afectadas = conflicto (`p_conflicto = TRUE`).
    Verificado con dos sesiones reales: el `UPDATE` que esperó el bloqueo reevalúa el `WHERE` contra la versión confirmada.
    (Un `SELECT … FOR UPDATE` previo también devolvía el valor nuevo; se prefirió la sentencia única por simplicidad.)
  - **Error de base del request**: los handlers envuelven todo error en un 400 propio (~30 `catch`); el pool registra el
    primer error de base en el mismo contexto y el router lo informa como 503/409/412 aunque el handler lo haya envuelto
    (si el handler lo traga y termina bien, la respuesta no cambia).
  - Para edición de larga duración (páginas de Configuración): `GET` devuelve `token`; `PUT` lo exige (`?token=`),
    igual que vickyart (ORDS/If-Match: ver su `db/README.md` desviación 2; acá no hay ORDS, pero se conserva `?token=`
    por consistencia con el frontend y simplicidad).
- **Rationale**: cumple FR-009/SC-005 sin cambiar las firmas de los puertos.
- **Alternativa**: bloqueo pesimista (`SELECT … FOR UPDATE`) a través de requests (descartada: bloqueos largos y
  complejidad); cambiar los puertos para pasar el token explícito (descartada: toca el dominio).

### R6 — Configuración síncrona en el dominio → `ConfigStore` con snapshot en memoria
- **Problema**: el dominio y la ACL leen configuración **de forma síncrona** (`categoriasConfig.resolverModalidadPorCategoria`,
  `motivosAusenciaConfig.resolverMotivoActivo`, `vacacionesConfig.incrementoAnual`, `rolesConfig.mapear`). Con base,
  la lectura es asíncrona.
- **Decisión**: `src/db/oracle-config-store.js` mantiene un snapshot en memoria de cada documento de
  `TM_CONFIGURACION` y expone **los mismos objetos** (`categoriasConfig`, `motivosAusenciaConfig`, `vacacionesConfig`,
  `rolesConfig`) que hoy arma `wiring.js`. Se refresca (a) al arrancar, (b) al inicio de cada request web
  (`SELECT` del token de las 4 claves; si cambió, relee) y (c) tras cada guardado propio. Los validadores
  (`parse*Config`) siguen siendo los de hoy.
- **Rationale**: no toca el dominio ni la ACL; un guardado hecho por otro proceso se ve en el siguiente request
  (igual que la relectura de archivo "en caliente" de la feature 014). Costo: un `SELECT` liviano por request.
- **Alternativa**: TTL fijo (descartada: ventana de configuración vieja sin necesidad); volver async el dominio
  (descartada: viola "sin tocar el dominio").

### R7 — Parámetros del servicio (antes `.env`): documento en `TM_CONFIGURACION`, con precedencia nueva
- **Decisión**: los campos editables de `env-file.js` (host/puerto/timeout del reloj, `tickIntervalMs`,
  `statusIntervalMs`, `entradaHora`, `entradaDuracion`, `fullHandshake`, `resumenPeriodo`) se guardan como un
  documento JSON bajo la clave `servicio`. Precedencia de arranque del servicio: **argumento CLI > DB > default**;
  las variables `FICHADAS_*` correspondientes dejan de leerse (y el arranque avisa si siguen definidas y difieren
  del valor en la base).
- **Excepción de arranque (FR-004)**: `controlPort` (puerto del servidor de control), el puerto/host de la web,
  `FICHADAS_CONTROL_URL`, rutas de logs y todas las `DB_EMPLEADOS_*` / `RRHH_ORACLE_*` quedan en el entorno. Por eso
  `controlPort` **sale de los campos editables** de la página Configuración.
- **Rationale**: evita la trampa de un `.env` viejo que pise silenciosamente lo editado en la página.
- **Consecuencia**: el servicio ya requería reinicio para tomar cambios de host/puerto del reloj; sigue igual.

### R8 — Fichadas: tabla propia, dedupe por `raw_hex` único
- **Decisión**: `TM_FICHADAS(id, periodo, legajo, fecha, hora, metodo, raw_hex UNIQUE, recibida_en)`.
  `PKG_FICHADAS.registrar` hace `MERGE`/insert-ignore por `raw_hex` y devuelve `{agregadas, duplicadas}`;
  una fichada sin `raw_hex` (importadas) se inserta siempre (Oracle admite múltiples `NULL` en un índice único), igual
  que la dedup actual (`rawHex != null`). `periodo` lo calcula el sink (como hoy: por `fecha`, o el período de
  recolección si no hay fecha) y viaja en el JSON.
- **Rationale**: reintento idempotente (FR-005/FR-006) garantizado por la base, no por lectura-y-reescritura.
- **Orden/lectura**: `listar_del_mes` ordena por `fecha, hora, legajo` (mismo orden estable del archivo).

### R9 — Padrón: snapshot por período en tablas (`TM_PADRON_PERIODO` + `TM_PADRON`)
- **Decisión**: cabecera por período (`generado_en`, `vista`) + una fila por empleado; `PKG_PADRON.reemplazar_snapshot`
  hace borrar+insertar dentro de un `SAVEPOINT` (todo o nada) y **no sobrescribe si el padrón nuevo llega vacío** (la
  guarda ya existe en `padron-sync.js`; se conserva en JS).
- **Modo `--padron archivo` del servicio**: se reemplaza por el snapshot del período en curso en la base
  (desaparece `config/active-employees.json`).

### R10 — Hallazgo: fichadas de período cerrado + limpieza de memoria (feature 043)
- **Hallazgo**: `createFichadasSink` **omite sin error** las fichadas de un período cerrado
  ("no se pierde: el reloj las re-reporta"). Con la feature 043 (`limpiarMemoria`), esa suposición deja de valer: el
  ciclo tiene éxito, y se borra la memoria del reloj, con lo que esas fichadas se pierden definitivamente.
  Es independiente de Oracle pero la migración toca ese sink, así que se corrige acá.
- **Decisión**: el sink devuelve `{ guardadas, omitidas }`; el scheduler **no borra la memoria del reloj si
  `omitidas > 0`** y lo informa ("N fichadas de períodos cerrados sin guardar"). El ciclo normal sigue como hoy.
- **Alternativa**: guardar igualmente las fichadas de períodos cerrados (cambia la regla de la feature 013, FR-006; se
  deja como decisión de negocio futura).

### R11 — Selector transitorio de adaptadores hasta el corte
- **Decisión**: variable `PRESENTISMO_PERSISTENCIA=archivo|oracle` (default `archivo`) en el cableado, solo durante
  la transición; **se elimina en la fase final (US6)**. No hay doble escritura.
- **Rationale**: permite correr el informe de equivalencia (SC-004: mismos datos → mismos resultados) con ambos
  adaptadores sobre los mismos períodos, probar en un entorno antes del corte y volver atrás cambiando una variable
  mientras los archivos siguen intactos. La constitución pide archivos reemplazados, no un big-bang sin red.
- **Alternativa**: reemplazo directo sin selector (descartada: sin forma de comparar ni de revertir rápido).

### R12 — Migración de datos: idempotente por clave natural, una transacción por período
- **Decisión**: `scripts/migrar-archivos-a-oracle.js` (modo `--ensayo` por defecto, `--aplicar` para escribir):
  - **Períodos**: si `TM_PERIODOS` ya tiene el período, se **salta entero** (calendario + correcciones + pausas +
    justificaciones + informe + padrón); si no, se importa todo en **una transacción** (con `SAVEPOINT`): interrumpida →
    rollback → se completa al re-ejecutar.
  - **Fichadas**: `MERGE` por `raw_hex` (las sin `raw_hex` se importan solo con el período nuevo, para no duplicar).
  - **Vacaciones**: insert-si-no-existe por legajo / asignación por id.
  - **Configuración y parámetros**: insert-si-no-existe por clave; los parámetros del `.env` se leen del archivo.
  - Nunca sobrescribe lo ya existente en la base (post-corte ya hay datos nuevos) y **nunca modifica los archivos** (FR-012).
  - Informe: por tipo de dato, `archivos | importados | ya existían | omitidos | base` y marca diferencias; archivo
    ilegible → se lista y se sigue con el resto (FR-011).
- **Rationale**: es lo más simple que cumple SC-002/SC-003 sin claves de idempotencia artificiales en cada fila.

### R13 — Estrategia de pruebas (Principio IV)
- **Unitarias (sin base)**: adaptadores JS con una conexión falsa (mapeo de errores `-201xx` → errores tipados,
  serialización, token por contexto de request, reintentos); el contrato de puertos existente
  (`tests/contract/presentismo-ports.contract.test.js`) se parametriza para correr también contra los adaptadores
  Oracle.
- **Contra base real**: `scripts/probar-pkg-*.js` (uno por package, como vickyart) y la corrida del contrato de puertos
  con Oracle, más `scripts/verificar-migracion.js`. Entorno de desarrollo: `docker/compose.yaml` con Oracle Free (sin
  ORDS/APEX), igual que vickyart. La suite `node --test` de CI sigue sin base (las pruebas con base se saltean si
  falta `DB_EMPLEADOS_*`).
- **Equivalencia (SC-004)**: `scripts/comparar-resultados.js` calcula presentismo/resumen/informe de todos los
  períodos con ambos adaptadores y compara.

### R14 — Indisponibilidad de Oracle
- **Servicio de fichadas**: el pool se crea de forma perezosa; un fallo de conexión/llamada en `persistirFichadas`
  lanza `BaseNoDisponibleError`, el scheduler ya registra el ciclo como `error` y vuelve antes de borrar nada; el
  siguiente tick reintenta. El servicio **arranca aunque la base esté caída** (no aborta).
- **Web**: `BaseNoDisponibleError` → `503 BASE_NO_DISPONIBLE` con mensaje claro; nunca datos viejos. El snapshot de
  configuración (R6) se usa solo si el refresco de token fue posible en ese request; si la base cae, el request falla
  con 503 (no sirve configuración vieja).
- **Mensajes**: nunca incluyen usuario, contraseña ni cadena de conexión (Principio V); se conserva la categorización
  de `oracle-roster-repository` (`autenticacion` / `conexion` / `timeout`).

### R15 — Despliegue de la base (formas de vickyart)
- **Decisión**: `db/ddl/` (estado final), `db/plsql/` (packages), `deploy/db/00_crear_esquema.sql` (DBA: usuario +
  grants, idempotente), `01_instalacion_inicial.sql` (aborta si ya hay tablas), `02_actualizar_codigo.sql`
  (`CREATE OR REPLACE`, no destructivo), `verificar.sql`, `deploy/db/migraciones/NNN_*.sql` + `README.md` con el
  registro de aplicadas, y `scripts/desplegar-db.js` / `aplicar-sql.js` / `_sqlrun.js` (runner de `.sql` para
  oracledb, copiado de vickyart). **Orden de publicación: la base primero**, luego `deploy/actualizar.sh` (se
  extiende para recordarlo).
- **Rationale**: el equipo ya opera así vickyart.
