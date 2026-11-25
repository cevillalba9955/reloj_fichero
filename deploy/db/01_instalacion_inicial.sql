-- =============================================================================
-- 01_instalacion_inicial.sql  —  Primera instalación del esquema DB_EMPLEADOS
-- feature 044-repositorio-oracle · docs/despliegue-bd.md §3
--
-- Correr como el usuario del esquema (DB_EMPLEADOS), UNA sola vez, sobre el esquema recién
-- creado con 00_crear_esquema.sql:
--
--   sql DB_EMPLEADOS@//host:1521/SERVICIO @deploy/db/01_instalacion_inicial.sql
--
-- En desarrollo: `npm run db:instalar` (mismo archivo, por oracledb).
--
-- ¡DESTRUCTIVO SI SE REPITE! Los DDL de db/ddl/ empiezan con DROP TABLE (así los usa el
-- Docker de desarrollo). Por eso este script ABORTA si el esquema ya tiene tablas TM_*.
-- Para actualizar una instalación con datos: 02_actualizar_codigo.sql y, si cambió una
-- tabla, una migración de deploy/db/migraciones/.
--
-- Después de instalar, en una instalación NUEVA (sin datos que migrar): `npm run db:sembrar`
-- carga la configuración inicial (categorías, motivos, vacaciones, roles, servicio). Si hay
-- archivos que migrar, la migración (US2) la trae de config/*.json.
-- =============================================================================
WHENEVER SQLERROR EXIT FAILURE ROLLBACK
SET SERVEROUTPUT ON
-- Los fuentes tienen '&' en comentarios y literales: sin esto SQL*Plus pide variables.
SET DEFINE OFF

PROMPT == Guarda: el esquema debe estar vacío
DECLARE
  n NUMBER;
BEGIN
  IF USER IN ('SYS', 'SYSTEM') THEN
    RAISE_APPLICATION_ERROR(-20900, 'Correr como el usuario del esquema (DB_EMPLEADOS), no como ' || USER);
  END IF;
  SELECT COUNT(*) INTO n FROM user_tables WHERE table_name LIKE 'TM\_%' ESCAPE '\';
  IF n > 0 THEN
    RAISE_APPLICATION_ERROR(-20901,
      USER || ' ya tiene ' || n || ' tablas TM_*: la instalación inicial las BORRARÍA. '
      || 'Usar 02_actualizar_codigo.sql / migraciones (docs/despliegue-bd.md).');
  END IF;
END;
/

-- Orden: el del nombre (01_, 02_, …). Al agregar un DDL nuevo, sumarlo acá (lo controla
-- tests/unit/despliegue-db.test.js).
PROMPT == Tablas
@@../../db/ddl/01_periodos.sql
@@../../db/ddl/02_fichadas.sql
@@../../db/ddl/03_padron.sql
@@../../db/ddl/04_vacaciones.sql
@@../../db/ddl/05_configuracion.sql
@@../../db/ddl/06_migracion.sql

PROMPT == Código (packages)
@@02_actualizar_codigo.sql
