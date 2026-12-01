# Capa de datos — esquema `DB_EMPLEADOS` (feature 044-repositorio-oracle)

Esquema Oracle propio que reemplaza los archivos JSON como almacenamiento del sistema
(constitución v2.0.0, Principio VI). Formas adoptadas de vickyart: tablas `TM_*`, packages
`PKG_*` de **solo persistencia** (sin reglas de negocio), token `updated_at`, errores `-201xx`,
DDL de estado final en `db/ddl/` y migraciones numeradas en `deploy/db/migraciones/`.

Especificación: [`../specs/044-repositorio-oracle/`](../specs/044-repositorio-oracle/)
(`data-model.md`, `contracts/packages-plsql.md`, `quickstart.md`).

Guía operativa (crear, instalar, actualizar, verificar): [`docs/despliegue-bd.md`](../docs/despliegue-bd.md).
Diagramas (casos de uso, dominio, DER, secuencias): [`docs/modelo-del-sistema.md`](../docs/modelo-del-sistema.md).

## Estructura

| Carpeta | Contenido |
|---|---|
| `db/ddl/` | Estado final de cada tabla (empiezan con `DROP TABLE`: solo instalación desde cero) |
| `db/plsql/` | Packages `PKG_*` (`.pks` / `.pkb`) |
| `db/tests/` | Pruebas utPLSQL opcionales (objetivo); las pruebas reales corren con `scripts/probar-pkg-*.js` |
| `deploy/db/` | `00_crear_esquema`, `01_instalacion_inicial`, `02_actualizar_codigo`, `verificar` |
| `deploy/db/migraciones/` | Migraciones incrementales numeradas e idempotentes (nunca `DROP TABLE`) |
| `docker/` | Oracle Free para desarrollo (sin ORDS ni APEX) |

## Orden de despliegue

1. `deploy/db/00_crear_esquema.sql` — DBA, una vez (usuario + grants; idempotente).
2. `deploy/db/01_instalacion_inicial.sql` — una vez: guarda (aborta si hay tablas `TM_*`),
   `db/ddl/01…05` en orden de nombre, y delega en `02`.
3. `deploy/db/02_actualizar_codigo.sql` — todas las `.pks` y después todas las `.pkb`;
   `COMMIT`; `verificar.sql`. Es lo único que se corre en una versión que solo cambia packages.
4. En una base con datos, los cambios de tabla van como `deploy/db/migraciones/NNN_*.sql`
   (idempotentes, sin `DROP TABLE`), **antes** de `02`.
5. **La base primero**, la aplicación después (`deploy/actualizar.sh` se detiene si la versión
   cambia `db/` y no se confirmó con `--base-actualizada`).

Al agregar un DDL o un package hay que sumarlo a `01`/`02` y a `verificar.sql`:
`tests/unit/despliegue-db.test.js` falla si alguno quedó afuera o fuera de orden.

## Convenciones

- **Tablas `TM_*`**: columnas de clave para buscar (`periodo`, `legajo`, `fecha`, `clave`) y el
  objeto de dominio entero como `CLOB IS JSON` (misma forma que el JSON de archivo).
- **Token optimista** = `updated_at` (`TIMESTAMP(6)` UTC que mantiene un trigger `trg_*_touch`),
  como texto `YYYY-MM-DD"T"HH24:MI:SS.FF6"Z"`. Con fila previa el token es obligatorio
  (`-20xx3` → 412); distinto del vigente → `p_conflicto = TRUE` (→ 409). El token se compara en el
  `WHERE` del propio `UPDATE` (seguro con escritores simultáneos).
- **Packages `PKG_*`: solo persistencia** (DML, JSON y shape guard). Sin reglas de negocio ni
  `COMMIT`: la transacción es de la sesión Node (`pool.ejecutar`). Operaciones de varias filas
  con `SAVEPOINT`; la validación de forma va ANTES del savepoint.
- **Errores**: `RAISE_APPLICATION_ERROR(-201x1…-201x4, JSON {error, campo, mensaje})`;
  `src/db/errores.js` los traduce a errores tipados y el router a 400/409/412/503.
- **Listas vacías**: `SELECT JSON_ARRAYAGG(… RETURNING CLOB) INTO v …` y después `IF v IS NULL THEN v := TO_CLOB('[]')`.
  **Nunca** `NVL(JSON_ARRAYAGG(… RETURNING CLOB), TO_CLOB('[]'))`: compila en 26ai Free pero en el Oracle del servidor da
  `ORA-65513` (mezcla un LOB de valor con un CLOB temporal). Encontrado al instalar producción (2026-12-01).
- **Parámetros**: CLOB de entrada/salida con JSON plano; `OUT BOOLEAN` para
  `p_encontrado`/`p_conflicto` (`llamarPackage` los adapta).
- **Scripts `.sql`**: escritos para sqlcl/SQL*Plus (`/` cierra bloques, `@@` incluye relativo);
  `scripts/_sqlrun.js` los corre igual por oracledb.

## Revisión de PR

Además de los tests (que automatizan esto en `tests/unit/arquitectura-db.test.js` y
`tests/unit/despliegue-db.test.js`):

```bash
grep -nEi 'esquemaSemanal|resolverModalidad|aperturaOficial|cierreOficial|margenAperturaMin|margenCierreMin|tipoPago' db/plsql/*.pkb   # vacío: sin reglas de dominio
grep -nE '\bCOMMIT\b|\bROLLBACK\b( +[^T]|$)' db/plsql/*.pkb                                                                      # vacío: solo ROLLBACK TO SAVEPOINT
grep -rnE '^[^-]*\bDROP\s+TABLE' --include='*.sql' --include='*.pks' --include='*.pkb' deploy/db db/plsql                       # vacío: DROP solo en db/ddl/
```

- ¿Cambió una tabla existente? → migración nueva en `deploy/db/migraciones/` + registro en su README.
- ¿Package nuevo o cambiado? → `npm run db:probar` contra la base de desarrollo y anotar el resultado abajo.

## Desviaciones respecto del contrato original

- `PKG_FICHADAS.registrar` recibe además `p_periodo`; `listar_periodo`/`contar` sin `DEFAULT` (ver US1 abajo).
- Conflicto de token como `p_conflicto = TRUE` (no como excepción `-20x02`); la unicidad llega como
  ORA-00001 (`IntegridadError`), los `-20x04` quedan reservados.
- `01_instalacion_inicial.sql` no exige `USER = 'DB_EMPLEADOS'` (vickyart sí): solo rechaza `SYS`/`SYSTEM`,
  para poder validarlo sobre un esquema de prueba vacío. La guarda real es "no hay tablas `TM_*`".
- `db/tests/` (utPLSQL) queda vacío: las pruebas contra base real son `scripts/probar-pkg-*.js`.
- `PKG_MIGRACION` (US2) no estaba en el contrato original: copia exacta de los archivos, de un solo uso (ver
  `contracts/packages-plsql.md` §PKG_MIGRACION).

## Entorno de desarrollo (Docker)

```powershell
copy docker\.env.example docker\.env             # completar ORACLE_PWD y DEV_ADMIN_PWD
docker compose -f docker/compose.yaml up -d      # la imagen Free trae la base precreada: listo en ~1 minuto
```

> **Si el usuario `DEVADMIN` no existe** (`ORA-01017` en `db:crear-esquema`): la imagen Free no siempre ejecuta
> `docker/init/01_admin_dev.sh` en el primer arranque. Correrlo a mano (en Git Bash, con `MSYS_NO_PATHCONV=1`):
> `docker exec rs956-oracle-db bash /opt/oracle/scripts/setup/01_admin_dev.sh`.

Las variables `DB_EMPLEADOS_*`, `DB_ADMIN_*` y `DB_EMPLEADOS_PRUEBAS` para los scripts pueden ir en un archivo propio
(p. ej. `.env.db-dev`, ignorado por git) para no tocar el `.env` real:
`node --env-file=.env.db-dev --import ./scripts/_conexion.js scripts/desplegar-db.js --crear-esquema` y luego sin opción.

### Pruebas automáticas contra la base (US6)

Desde la US6 la aplicación solo usa Oracle, así que los tests de la API y de la persistencia corren contra un
esquema **exclusivo de pruebas** (`DB_EMPLEADOS_PRUEBAS` en el Docker de desarrollo), que cada archivo de test
**vacía** al empezar (`tests/helpers/base-pruebas.js`; se niega a vaciar un esquema cuyo usuario no contenga
`PRUEBA`). Variables en `.env.db-pruebas` (gitignored): `DB_EMPLEADOS_USER/PASSWORD/CONNECT_STRING` de ese esquema
y `DB_EMPLEADOS_PRUEBAS=1`.

```powershell
npm run test:db      # node --env-file=.env.db-pruebas --test --test-concurrency=1 (archivos de a uno: comparten la base)
npm test             # sin base (CI): las pruebas con base se saltean
```

Para crear el esquema: como `SYSTEM` en el contenedor, `CREATE USER DB_EMPLEADOS_PRUEBAS …` con los mismos grants
que `deploy/db/00_crear_esquema.sql`, y `node --env-file=.env.db-pruebas --import ./scripts/_conexion.js
scripts/aplicar-sql.js deploy/db/01_instalacion_inicial.sql`.

### `config/*.example.json`

Desde la US6 `config/` ya no es configuración viva: la configuración está en `TM_CONFIGURACION`. Los
`config/*.example.json` se conservan **solo como semilla** de una instalación nueva (`npm run db:sembrar`) y como
configuración de las pruebas. Los `config/*.json` locales que hubiera quedan sin uso (la migración ya los copió).

## Estado de validación

### US1 — Fichadas (T020–T033), 2026-11-24 — Oracle AI Database 26ai Free @ `localhost:1522/FREEPDB1`

| Objeto / prueba | Resultado |
|---|---|
| `db/ddl/02_fichadas.sql` (`TM_FICHADAS`, `ux_fichadas_raw`, `ck_fichadas_periodo`, índice) | ✅ compila y corre |
| `db/plsql/pkg_fichadas.pks/.pkb` | ✅ compila sin errores |
| `scripts/probar-pkg-fichadas.js` | ✅ 20/20 (dedupe entre llamadas y dentro del lote, sin rawHex, no imputables, orden, filtros, lote de 600 fichadas por CLOB, integridad, shape guard `-20111`) |
| `tests/integration/fichadas-oracle.integration.test.js` | ✅ 2/2: corte **real** (conexión rechazada) → ciclo `error`, reloj intacto y sin credenciales en el mensaje; al volver la base guarda 3 fichadas una sola vez; el reloj re-reporta y Oracle no duplica |

### US3 — Estado del período, padrón y vacaciones (T034–T057), 2026-11-24 — mismo entorno

| Objeto / prueba | Resultado |
|---|---|
| `db/ddl/01_periodos.sql`, `03_padron.sql`, `04_vacaciones.sql` (9 tablas, 4 triggers, 1 secuencia) | ✅ compilan y corren |
| `db/plsql/pkg_presentismo`, `pkg_padron`, `pkg_vacaciones` | ✅ compilan sin errores |
| `scripts/probar-pkg-presentismo.js` | ✅ 40/40 (token optimista con 4 escritores simultáneos: 1 gana y 3 reciben conflicto; supersesión atómica con `SAVEPOINT` verificada con un trigger de falla; informe de 2,8 MB; acentos) |
| `scripts/probar-pkg-padron.js` | ✅ 22/22 (reemplazo total, todo o nada, 500 empleados, cascada) |
| `scripts/probar-pkg-vacaciones.js` | ✅ 26/26 (token por legajo con barrera de 4 escritores, asignaciones, reversión) |
| Contrato de puertos `presentismo-ports.contract.test.js` con el adaptador Oracle | ✅ 8/8, igual que archivo y memoria |
| `tests/integration/web-oracle.integration.test.js` | ✅ 6/6: la **web completa en modo Oracle** contra la base real (generar, reclasificar, justificar, cerrar con informe, reabrir, vacaciones, base caída → 503). 5 corridas con 6 escritores simultáneos: 1 a 3 conflictos reales por corrida y lo confirmado con 200 coincide EXACTAMENTE con lo guardado |

**Bugs que encontró la prueba contra base real** (y que los tests con conexión falsa no podían ver): (1) `ROLLBACK TO SAVEPOINT` en el handler de excepciones de un procedimiento cuya validación corre antes del `SAVEPOINT` tapaba el error de forma con ORA-01086 → la validación va ahora fuera del bloque con savepoint; (2) `VARCHAR2(40)` insuficiente para la columna virtual `clave_vigente` (ORA-12899) → `VARCHAR2(80)`.

**Medición de la pantalla más pesada (`GET /api/resumen-periodo`, 500 legajos, 23.000 fichadas, 50 correcciones, misma carga en ambos modos)**:
archivo **10,5 s** (10,8 / 10,4 / 10,6) · Oracle **8,1 s** (8,3 / 8,1 / 8,0). Oracle no es más lento que lo actual; ambos superan los 2 s de SC-006
por el patrón N+1 del cálculo (una lectura por legajo): ver T103 (caché con alcance de request).

**Medición (22.000 fichadas = 500 legajos × 22 días × 2, mismo entorno)**: carga en lotes de 600: 2,9 s · lectura por legajo
(`obtenerFichadasDelMes`): 4,8 ms c/u → 500 llamadas en serie ≈ 2,4 s (1,2 s concurrentes con pool de 4) · período completo en
una llamada (`listarPeriodo`): 215 ms. La lectura por legajo en serie supera el objetivo de 2 s (SC-006): ver T103.

**Desviaciones respecto del contrato original**: `PKG_FICHADAS.registrar` recibe además `p_periodo` (acota el `total`; con un lote vacío no habría otra forma de saber qué período contar) y los parámetros `p_legajo`/`p_periodo` de `listar_periodo`/`contar` no tienen `DEFAULT` (el adaptador siempre los pasa). La unicidad se resuelve con `INSERT /*+ IGNORE_ROW_ON_DUPKEY_INDEX */`, que cubre duplicados dentro del mismo lote.

### US4 — Configuración, roles y parámetros del servicio (T058–T072), 2026-11-25 — mismo entorno

| Objeto / prueba | Resultado |
|---|---|
| `db/ddl/05_configuracion.sql` (`TM_CONFIGURACION`, `ck_config_clave`, `trg_config_touch`) | ✅ compila y corre (aplicado con `db:aplicar`, sin recrear las demás tablas) |
| `db/plsql/pkg_configuracion` (`obtener`, `guardar`, `tokens`) | ✅ compila sin errores |
| `scripts/probar-pkg-configuracion.js` | ✅ 18/18 (alta sin token, token obligatorio -20143, conflicto, 4 escritores con el mismo token: 1 gana, `tokens`, shape guard -20141 y `ck_config_clave`, acentos, ConfigStore refrescando entre dos "pestañas"). Respalda y restaura lo que hubiera en la tabla |
| `tests/integration/web-oracle.integration.test.js` | ✅ 7/7 (agrega: Configuración en Oracle — alta del documento `servicio` sin token, 412 sin token, `controlPort` → 400, dos pestañas → 409 conservando lo de la primera, y los valores persisten en una app nueva = reinicio). Siembra `TM_CONFIGURACION` con `tests/helpers/configuracion-oracle.js` y la restaura al final |
| Quickstart §7 (conflicto en Configuración) | ✅ cubierto por la prueba de integración anterior y por `tests/contract/web-api-configuracion.test.js` (modo archivo: mismo contrato, token = hash del contenido) |
| Quickstart §8 (persistencia tras reinicio; `.env` viejo) | ✅ web: ver integración. Servicio: con `servicio.host = 10.20.30.40` en la base y `FICHADAS_HOST=192.168.0.99` en el entorno, el arranque usa el de la base y avisa "FICHADAS_HOST=… del entorno ya no se usa: rige …" |

**Diseño (research.md R6/R7)**: el `ConfigStore` (`src/db/oracle-config-store.js`; en modo archivo, `src/config/archivo-config-store.js`) guarda un snapshot por clave y el router lo refresca al inicio de cada request con un solo `PKG_CONFIGURACION.tokens` (solo relee la clave cuyo token cambió). Si la base cae, el refresco falla (503) y el snapshot queda invalidado: ningún getter sirve configuración vieja. `esquemaSemanal` pasa a ser una vista viva (antes se fijaba al arrancar la web): un esquema editado rige para los calendarios que se generen después, sin reiniciar.

**Precedencia del servicio de fichadas en modo `oracle`**: argumento CLI > documento `servicio` de la base > default. Las `FICHADAS_*` editables ya no se leen (aviso si difieren). Si la base no responde al arrancar, el servicio avisa y reintenta cada 10 s (no aborta). `FICHADAS_CONTROL_PORT` sigue en el entorno.

**Ojo, transitorio hasta US2/US5**: en modo `oracle` la web necesita `categorias`, `motivos-ausencia` y `vacaciones` en `TM_CONFIGURACION` (sin ellos, las pantallas que los usan fallan con "Falta la configuración … en la base"); `roles` y `servicio` caen a sus defaults. Los cargan la migración (US2) o `db:sembrar` (US5).

### US5 — Despliegue de la base (T073–T080), 2026-11-25 — mismo entorno

Validado sobre un esquema **vacío y temporal** (`DB_EMPLEADOS_T080`, creado y borrado para la prueba; `DB_EMPLEADOS` no se tocó):

| Paso | Resultado |
|---|---|
| `01_instalacion_inicial.sql` por Node (`db:instalar`) | ✅ 11 tablas + 5 packages; `verificar.sql` OK (todos `VALID`, sin errores) |
| `db:instalar` otra vez | ✅ aborta con `ORA-20901 … ya tiene 11 tablas TM_*` sin tocar nada |
| `db:sembrar` dos veces | ✅ 1ª: siembra las 5 claves (avisa que falta la IP del reloj); 2ª: "ya existían" las 5, no toca nada |
| Migración de prueba temporal idempotente (`ALTER TABLE … ADD` con chequeo) aplicada 2 veces | ✅ sin error; la configuración sembrada sigue intacta |
| `db:actualizar-codigo` (`02`) después de la migración | ✅ verificación OK |
| `01_instalacion_inicial.sql` con **SQL*Plus real** (el cliente del DBA) sobre el esquema recreado vacío | ✅ `OK: 11 tablas, 5 packages válidos…`; la segunda corrida sale con código ≠ 0 y `ORA-20901` |
| `deploy/actualizar.sh` en un sandbox (repos git temporales, npm/systemctl falsos) | ✅ 7/7: sin cambios de base sigue; con cambios en `db/` se detiene y lista los archivos; la marca persiste en la re-corrida; `--base-actualizada` la borra y sigue; opción desconocida → 2 |

**Hallazgo**: SQL*Plus sin `NLS_LANG` graba cada letra acentuada de los fuentes UTF-8 como dos caracteres de reemplazo
(`DUMP` = `ef bf bd ef bf bd` en vez de `c3 a1`). Documentado en `docs/despliegue-bd.md`: `NLS_LANG=.AL32UTF8` antes de correr.
Por Node (oracledb) no pasa.

### US2 — Migración de los datos existentes (T081–T091), 2026-11-25 — mismo entorno

| Objeto / prueba | Resultado |
|---|---|
| `db/ddl/06_migracion.sql` (`TM_MIGRACION_ARCHIVOS`) y `db/plsql/pkg_migracion` | ✅ compilan; `01`/`02`/`verificar` actualizados (12 tablas, 6 packages) |
| `scripts/probar-migracion.js` (fixture `tests/fixtures/migracion/`) | ✅ 23/23: filas idénticas a los archivos (vigente, reversión, `generadoEn`, acentos), 2ª corrida sin cambios, período con datos duplicados vuelve atrás entero, constancia en `TM_MIGRACION_ARCHIVOS`, archivos intactos |
| `scripts/probar-pkg-fichadas.js` | ✅ 22/22 (agrega la regresión de la fichada sin `rawHex` en un lote con repetidos) |
| Migración real sobre copia del zip, en esquema temporal vacío | ✅ ver [`resultados-migracion.md`](../specs/044-repositorio-oracle/resultados-migracion.md): 2 corridas (la 2ª no agrega nada), 0 diferencias de conteo, 0 diferencias de resultados en 112 comparaciones, archivos sin cambios |

**Bug encontrado por la base real**: `IGNORE_ROW_ON_DUPKEY_INDEX` en una sola sentencia descartaba la fichada sin `rawHex` si el
lote traía un repetido. Corregido en `PKG_FICHADAS.registrar` y `PKG_MIGRACION` (ver `resultados-migracion.md`).

### US6 — Retiro definitivo de los archivos (T092–T099), 2026-12-01

Precondición cumplida: migración de producción hecha y corte a `oracle` en el servidor (Oracle 21c XE).

| Cambio / prueba | Resultado |
|---|---|
| Selector `PRESENTISMO_PERSISTENCIA` y adaptadores de archivo (presentismo, vacaciones, fichadas, padrón, empleados activos), `env-file.js`, `archivo-config-store.js`, `periodo-storage.js` y `load*/save*Config` | Retirados: la aplicación usa siempre `DB_EMPLEADOS` |
| `scripts/comparar-resultados.js` | Retirado (dependía del adaptador de archivo; cumplió su función en el corte, ver `resultados-migracion.md`). La migración (`db:migrar-archivos`) sigue disponible: lee los archivos por su cuenta |
| Tests de la API y de persistencia | Corren contra un esquema **exclusivo de pruebas** (`npm run test:db`, `tests/helpers/base-pruebas.js`); sin base se saltean (CI). Los tests exclusivos de los adaptadores de archivo se borraron |
| Quickstart §9 (sin `data/` ni `config/*.json`) | ✅ web (8 endpoints 200: calendarios, fichadas de hoy, resumen, vacaciones, motivos, Configuración con token, ACL), CLI (`listar-padron`, `calcular`) y servicio (toma los parámetros de la base, avisa por `FICHADAS_*` viejas) funcionan; no se recrea ningún archivo de estado |

**Hallazgos**:
- La falla "previa" de `GET /api/motivos-ausencia` era la configuración local (`config/motivos-ausencia.json` con un motivo de más):
  con la configuración de prueba versionada, el test pasa.
- 10 tests dependen de la fecha y fallan los días 1 y 2 de cada mes (asumen que los días 1–3 del mes ya pasaron); fallan
  igual con el código anterior en modo archivo. Corregido el de `control-acceso`; el resto queda como pendiente.
- Si el puerto de control (`FICHADAS_CONTROL_PORT`) está ocupado, el servicio de fichadas termina con `EADDRINUSE` sin
  manejarlo (comportamiento previo a la 044).

### T103 — Rendimiento del cálculo (caché de lecturas con alcance de request), 2026-12-01

`GET /api/resumen-periodo` con 500 legajos, 23.000 fichadas y 50 correcciones (`scripts/medir-resumen.js`, Docker 26ai Free):

| | Tiempos (3 corridas) |
|---|---|
| Antes (5 consultas por legajo: calendario, fichadas, correcciones, pausas, justificaciones) | 7.837 / 7.923 / 7.773 ms |
| Con caché del request (una consulta por tabla y período, filtro por legajo en memoria) | **666 / 581 / 536 ms** |

Cumple SC-006 (< 2 s). Cómo funciona: `leerConCache`/`invalidarCache` en `src/db/contexto-solicitud.js`; los adaptadores de
presentismo y fichadas leen el período completo una vez por request y devuelven copias; toda escritura invalida su período.
Fuera de un request (CLI, servicio de fichadas) no hay caché. Garantías probadas: `tests/unit/contexto-solicitud.test.js`,
`tests/unit/oracle-presentismo-repository.test.js` y `tests/integration/cache-solicitud.integration.test.js` (mismo resultado
exacto con y sin caché; lo que el request escribe se ve en su lectura siguiente).
