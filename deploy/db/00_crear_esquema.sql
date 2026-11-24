-- =============================================================================
-- 00_crear_esquema.sql  —  Esquema DB_EMPLEADOS + privilegios (UNA sola vez)
-- feature 044-repositorio-oracle · docs/despliegue-bd.md
--
-- Correr como DBA (SYS/SYSTEM o un usuario con CREATE USER y GRANT ANY PRIVILEGE),
-- conectado al PDB de destino:
--
--   sql DBA@//host:1521/SERVICIO @deploy/db/00_crear_esquema.sql '<password-de-DB_EMPLEADOS>'
--
-- En desarrollo lo corre `npm run db:crear-esquema` (scripts/desplegar-db.js), que
-- sustituye la contraseña tomada de DB_EMPLEADOS_PASSWORD.
--
-- Idempotente: si DB_EMPLEADOS ya existe no lo recrea (solo re-emite los grants).
-- NO crea tablas: eso es 01_instalacion_inicial.sql (o `npm run db:desplegar`), como
-- DB_EMPLEADOS. Tampoco otorga nada sobre el padrón de RRHH: ese acceso es de solo
-- lectura, con otro usuario (RRHH_ORACLE_*), y no es de este esquema (FR-017).
-- =============================================================================
WHENEVER SQLERROR EXIT FAILURE ROLLBACK
SET SERVEROUTPUT ON
SET VERIFY OFF
DEFINE pwd_db_empleados = '&1'

DECLARE
  n NUMBER;
BEGIN
  SELECT COUNT(*) INTO n FROM dba_users WHERE username = 'DB_EMPLEADOS';
  IF n = 0 THEN
    EXECUTE IMMEDIATE 'CREATE USER DB_EMPLEADOS IDENTIFIED BY "&pwd_db_empleados"';
    DBMS_OUTPUT.PUT_LINE('CREATE USER DB_EMPLEADOS');
  ELSE
    DBMS_OUTPUT.PUT_LINE('DB_EMPLEADOS ya existe: se re-emiten los grants');
  END IF;
END;
/

-- Privilegios de sistema mínimos para sus propios objetos (tablas, packages, triggers,
-- secuencias/identidades) — mismos que usa scripts/desplegar-db.js.
GRANT CREATE SESSION, CREATE TABLE, CREATE VIEW, CREATE PROCEDURE,
      CREATE TRIGGER, CREATE SEQUENCE, CREATE TYPE TO DB_EMPLEADOS;
-- Ajustar a una cuota concreta si la política del sitio lo exige:
--   ALTER USER DB_EMPLEADOS QUOTA 2G ON <tablespace>;
GRANT UNLIMITED TABLESPACE TO DB_EMPLEADOS;
