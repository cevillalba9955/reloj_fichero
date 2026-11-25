-- =============================================================================
-- verificar.sql  —  Estado del esquema DB_EMPLEADOS tras un despliegue
-- feature 044-repositorio-oracle · docs/despliegue-bd.md §5
--
--   sql DB_EMPLEADOS@//host:1521/SERVICIO @deploy/db/verificar.sql
--   npm run db:verificar                         (desarrollo, por oracledb)
--
-- Falla (exit != 0) si hay errores de compilación, objetos inválidos o falta alguna tabla o
-- package esperado. Al agregar una tabla o un package, sumarlos a las listas de abajo.
-- =============================================================================
WHENEVER SQLERROR EXIT FAILURE
SET SERVEROUTPUT ON
SET PAGESIZE 100
SET LINESIZE 200
COLUMN object_name FORMAT A32
COLUMN object_type FORMAT A14
COLUMN name FORMAT A28
COLUMN text FORMAT A100

PROMPT -- Errores de compilación (debe quedar vacío)
SELECT name, type, line, text FROM user_errors ORDER BY name, type, sequence;

PROMPT -- Objetos inválidos (debe quedar vacío)
SELECT object_name, object_type FROM user_objects WHERE status <> 'VALID' ORDER BY 1, 2;

PROMPT -- Packages
SELECT object_name, object_type, status FROM user_objects
 WHERE object_type IN ('PACKAGE', 'PACKAGE BODY') ORDER BY object_name, object_type;

PROMPT -- Filas por tabla
SELECT 'TM_PERIODOS' tabla, COUNT(*) filas FROM tm_periodos
UNION ALL SELECT 'TM_CORRECCIONES', COUNT(*) FROM tm_correcciones
UNION ALL SELECT 'TM_PAUSAS', COUNT(*) FROM tm_pausas
UNION ALL SELECT 'TM_JUSTIFICACIONES', COUNT(*) FROM tm_justificaciones
UNION ALL SELECT 'TM_INFORMES_CIERRE', COUNT(*) FROM tm_informes_cierre
UNION ALL SELECT 'TM_FICHADAS', COUNT(*) FROM tm_fichadas
UNION ALL SELECT 'TM_PADRON_PERIODO', COUNT(*) FROM tm_padron_periodo
UNION ALL SELECT 'TM_PADRON', COUNT(*) FROM tm_padron
UNION ALL SELECT 'TM_VACACIONES_LEGAJO', COUNT(*) FROM tm_vacaciones_legajo
UNION ALL SELECT 'TM_VACACIONES_ASIGNACIONES', COUNT(*) FROM tm_vacaciones_asignaciones
UNION ALL SELECT 'TM_CONFIGURACION', COUNT(*) FROM tm_configuracion
UNION ALL SELECT 'TM_MIGRACION_ARCHIVOS', COUNT(*) FROM tm_migracion_archivos;

PROMPT -- Configuración cargada (sin categorías/motivos/vacaciones la web en modo oracle no funciona)
SELECT clave, TO_CHAR(updated_at, 'YYYY-MM-DD HH24:MI:SS') actualizada, actualizado_por FROM tm_configuracion ORDER BY clave;

DECLARE
  n NUMBER;
  PROCEDURE exigir (p_cantidad IN NUMBER, p_esperada IN NUMBER, p_codigo IN NUMBER, p_mensaje IN VARCHAR2) IS
  BEGIN
    IF p_cantidad < p_esperada THEN
      RAISE_APPLICATION_ERROR(p_codigo, p_mensaje || ' (' || p_cantidad || '/' || p_esperada || ')');
    END IF;
  END exigir;
BEGIN
  SELECT COUNT(*) INTO n FROM user_errors;
  IF n > 0 THEN
    RAISE_APPLICATION_ERROR(-20910, n || ' errores de compilación (ver arriba)');
  END IF;
  SELECT COUNT(*) INTO n FROM user_objects WHERE status <> 'VALID';
  IF n > 0 THEN
    RAISE_APPLICATION_ERROR(-20911, n || ' objetos inválidos (ver arriba)');
  END IF;

  SELECT COUNT(*) INTO n FROM user_tables
   WHERE table_name IN ('TM_PERIODOS', 'TM_CORRECCIONES', 'TM_PAUSAS', 'TM_JUSTIFICACIONES', 'TM_INFORMES_CIERRE',
                        'TM_FICHADAS', 'TM_PADRON_PERIODO', 'TM_PADRON', 'TM_VACACIONES_LEGAJO',
                        'TM_VACACIONES_ASIGNACIONES', 'TM_CONFIGURACION', 'TM_MIGRACION_ARCHIVOS');
  exigir(n, 12, -20912, 'faltan tablas TM_*: correr 01_instalacion_inicial.sql o la migración pendiente');

  SELECT COUNT(*) INTO n FROM user_objects
   WHERE object_type = 'PACKAGE BODY' AND status = 'VALID'
     AND object_name IN ('PKG_PRESENTISMO', 'PKG_FICHADAS', 'PKG_PADRON', 'PKG_VACACIONES', 'PKG_CONFIGURACION',
                         'PKG_MIGRACION');
  exigir(n, 6, -20913, 'faltan packages PKG_* válidos: correr 02_actualizar_codigo.sql');

  DBMS_OUTPUT.PUT_LINE('OK: 12 tablas, 6 packages válidos, sin errores de compilación ni objetos inválidos');
END;
/
