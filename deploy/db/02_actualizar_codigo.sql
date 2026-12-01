-- =============================================================================
-- 02_actualizar_codigo.sql  —  Packages PKG_* (sin tocar datos)
-- feature 044-repositorio-oracle · docs/despliegue-bd.md §4
--
-- Correr como DB_EMPLEADOS cada vez que cambia algo de db/plsql/:
--
--   sql DB_EMPLEADOS@//host:1521/SERVICIO @deploy/db/02_actualizar_codigo.sql
--
-- En desarrollo: `npm run db:actualizar-codigo` (mismo archivo, por oracledb).
--
-- NO destructivo: todo es CREATE OR REPLACE; las tablas no se tocan. Si una versión nueva
-- cambia una tabla, primero va su migración de deploy/db/migraciones/ y después este script.
-- =============================================================================
WHENEVER SQLERROR EXIT FAILURE ROLLBACK
SET SERVEROUTPUT ON
SET DEFINE OFF

-- Todas las especificaciones antes que los cuerpos (ningún cuerpo depende de otro package
-- todavía, pero así no importa el orden). Al agregar un package, sumarlo acá (lo controla
-- tests/unit/despliegue-db.test.js).
PROMPT == Especificaciones
@@../../db/plsql/pkg_configuracion.pks
@@../../db/plsql/pkg_fichadas.pks
@@../../db/plsql/pkg_migracion.pks
@@../../db/plsql/pkg_padron.pks
@@../../db/plsql/pkg_presentismo.pks
@@../../db/plsql/pkg_vacaciones.pks

PROMPT == Cuerpos
@@../../db/plsql/pkg_configuracion.pkb
@@../../db/plsql/pkg_fichadas.pkb
@@../../db/plsql/pkg_migracion.pkb
@@../../db/plsql/pkg_padron.pkb
@@../../db/plsql/pkg_presentismo.pkb
@@../../db/plsql/pkg_vacaciones.pkb

COMMIT;

PROMPT == Verificación
@@verificar.sql
