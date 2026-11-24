# Capa de datos — esquema `DB_EMPLEADOS` (feature 044-repositorio-oracle)

Esquema Oracle propio que reemplaza los archivos JSON como almacenamiento del sistema
(constitución v2.0.0, Principio VI). Formas adoptadas de vickyart: tablas `TM_*`, packages
`PKG_*` de **solo persistencia** (sin reglas de negocio), token `updated_at`, errores `-201xx`,
DDL de estado final en `db/ddl/` y migraciones numeradas en `deploy/db/migraciones/`.

Especificación: [`../specs/044-repositorio-oracle/`](../specs/044-repositorio-oracle/)
(`data-model.md`, `contracts/packages-plsql.md`, `quickstart.md`).

> Este README se completa en la tarea T076 (orden de despliegue, convenciones, desviaciones y
> revisión de PR). Hasta entonces, ver `quickstart.md`.

## Estructura

| Carpeta | Contenido |
|---|---|
| `db/ddl/` | Estado final de cada tabla (empiezan con `DROP TABLE`: solo instalación desde cero) |
| `db/plsql/` | Packages `PKG_*` (`.pks` / `.pkb`) |
| `db/tests/` | Pruebas utPLSQL opcionales (objetivo); las pruebas reales corren con `scripts/probar-pkg-*.js` |
| `deploy/db/` | `00_crear_esquema`, `01_instalacion_inicial`, `02_actualizar_codigo`, `verificar` |
| `deploy/db/migraciones/` | Migraciones incrementales numeradas e idempotentes (nunca `DROP TABLE`) |
| `docker/` | Oracle Free para desarrollo (sin ORDS ni APEX) |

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
