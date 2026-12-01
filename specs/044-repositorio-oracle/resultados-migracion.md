# Resultados de la migración de archivos a Oracle (T091)

**Fecha**: 2026-11-25 · **Origen**: copia de `C:\AI\rs956-snapshots\datos-pre-oracle-2026-11-24.zip` (`data/` y
`config/`); parámetros del servicio leídos del `.env` del proyecto (solo lectura). **Destino**: esquema **vacío y
temporal** `DB_EMPLEADOS_T091` en el Docker de desarrollo (Oracle AI Database 26ai Free, `localhost:1522/FREEPDB1`),
instalado con `deploy/db/01_instalacion_inicial.sql` y borrado al terminar. `DB_EMPLEADOS` no se tocó.

## Corridas

| Paso | Resultado |
|---|---|
| `01_instalacion_inicial.sql` | ✅ 12 tablas, 6 packages válidos |
| `db:migrar-archivos` (ensayo) | ✅ no escribió datos |
| `db:migrar-archivos -- --aplicar` (1ª) | ✅ todo importado, 0 errores, 0 omitidos |
| `db:migrar-archivos -- --aplicar` (2ª) | ✅ **0 importados** en todos los tipos; "ya existían" = 1ª corrida (SC-003) |
| `db:verificar-migracion` | ✅ sin diferencias de conteo en los 11 tipos (SC-002) |
| `db:comparar-resultados` | ✅ **0 diferencias** en 112 comparaciones (SC-004), ver abajo |
| `verificar.sql` | ✅ sin errores ni objetos inválidos; `TM_MIGRACION_ARCHIVOS` con las 3 corridas |
| Hash de los archivos de origen antes/después | ✅ idéntico (FR-012) |

## Conteos (1ª corrida)

| Tipo | Archivos | Importados | Ya existían | Omitidos | Base |
|---|---:|---:|---:|---:|---:|
| períodos | 12 | 12 | 0 | 0 | 12 |
| correcciones | 23 | 23 | 0 | 0 | 23 |
| pausas | 1 | 1 | 0 | 0 | 1 |
| justificaciones | 42 | 42 | 0 | 0 | 42 |
| informes de cierre (tramos) | 6 | 6 | 0 | 0 | 6 |
| padrones (períodos) | 12 | 12 | 0 | 0 | 12 |
| empleados en padrones | 144 | 144 | 0 | 0 | 144 |
| fichadas | 1324 | 1324 | 0 | 0 | 1324 |
| vacaciones: legajos | 12 | 12 | 0 | 0 | 12 |
| vacaciones: asignaciones | 5 | 5 | 0 | 0 | 5 |
| configuración (claves) | 5 | 5 | 0 | 0 | 5 |

Ignorados (informados, no importados): `data/presentismo/` (formato anterior a la feature 013, sin uso) y
`data/vacaciones.json.bak-20260909-114009` (respaldo).

## Equivalencia de resultados (SC-004)

`scripts/comparar-resultados.js` arma el mismo servicio de cálculo sobre los archivos y sobre Oracle (cada uno con su
propia configuración) y compara, para los 12 períodos (202512 a 202611): calendario, correcciones, pausas,
justificaciones, padrón del período, presentismo por empleado, resumen del período e informe de cierre guardado; y
además saldo de vacaciones de los 12 legajos, asignaciones, categorías, motivos activos y configuración de vacaciones.

**112 comparaciones: 76 con datos, 36 vacías en ambos lados (p. ej. pausas de períodos sin pausas, informe de un
período abierto), 0 con el mismo error en ambos lados → 0 diferencias.** (`hoy` = 2026-11-25 en ambos.)

## Hallazgo durante la prueba contra la base real

`PKG_FICHADAS.registrar` (US1) **descartaba una fichada sin `rawHex`** cuando el mismo lote traía además una fichada
repetida: con `IGNORE_ROW_ON_DUPKEY_INDEX` en una sola sentencia, Oracle ignoraba también esa fila y la contaba como
duplicada. No afecta al ciclo del reloj (sus fichadas siempre traen `rawHex`), sí a las importadas y a la migración.
Corregido en `PKG_FICHADAS.registrar` y `PKG_MIGRACION.importar_periodo` (los repetidos del lote se descartan antes
con `ROW_NUMBER`; las sin `rawHex` van en una sentencia aparte) y agregado como regresión en
`scripts/probar-pkg-fichadas.js`. La base falsa de los tests unitarios no podía mostrarlo.

## Pendiente para producción

La migración real se corre en el servidor después de instalar la base (`docs/despliegue-bd.md`), con el servicio de
fichadas y la web **detenidos** y `PRESENTISMO_PERSISTENCIA=archivo` todavía vigente; luego `--aplicar`,
`db:verificar-migracion`, `db:comparar-resultados` y recién entonces el corte a `oracle` (US6).
