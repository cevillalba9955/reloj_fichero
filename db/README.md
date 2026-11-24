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
