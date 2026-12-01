-- =============================================================================
-- PKG_PADRON  (body)  —  feature 044, US3
--
-- Sin reglas de negocio ni acceso a RRHH. Solo DML sobre TM_PADRON_PERIODO / TM_PADRON y JSON.
-- =============================================================================
CREATE OR REPLACE PACKAGE BODY PKG_PADRON AS

  c_token_fmt     CONSTANT VARCHAR2(40) := 'YYYY-MM-DD"T"HH24:MI:SS.FF3"Z"';
  c_periodo_regex CONSTANT VARCHAR2(60) := '^[0-9]{4}(0[1-9]|1[0-2])$';

  PROCEDURE forma_invalida (p_campo IN VARCHAR2, p_mensaje IN VARCHAR2) IS
  BEGIN
    RAISE_APPLICATION_ERROR(
      -20121,
      JSON_OBJECT('error' VALUE 'forma', 'campo' VALUE p_campo, 'mensaje' VALUE p_mensaje)
    );
  END forma_invalida;

  PROCEDURE validar_periodo (p_periodo IN VARCHAR2) IS
  BEGIN
    IF p_periodo IS NULL OR NOT REGEXP_LIKE(p_periodo, c_periodo_regex) THEN
      forma_invalida('periodo', 'el periodo debe ser YYYYMM');
    END IF;
  END validar_periodo;

  PROCEDURE reemplazar_snapshot (
    p_periodo    IN VARCHAR2,
    p_vista      IN VARCHAR2,
    p_empleados  IN CLOB,
    p_resultado  OUT CLOB
  ) IS
    l_elemento JSON_ELEMENT_T;
    l_malos    NUMBER;
    l_cantidad NUMBER;
    l_generado VARCHAR2(40);
  BEGIN
    validar_periodo(p_periodo);
    IF p_empleados IS NULL OR NOT p_empleados IS JSON THEN
      forma_invalida('empleados', 'el cuerpo no es JSON válido');
    END IF;
    l_elemento := JSON_ELEMENT_T.parse(p_empleados);
    IF NOT l_elemento.is_array THEN
      forma_invalida('empleados', 'los empleados deben ser un array');
    END IF;
    SELECT COUNT(*)
      INTO l_malos
      FROM JSON_TABLE(p_empleados, '$[*]' COLUMNS (legajo NUMBER PATH '$.legajo')) jt
     WHERE jt.legajo IS NULL;
    IF l_malos > 0 THEN
      forma_invalida('legajo', 'cada empleado requiere un legajo numérico');
    END IF;

    -- Todo o nada. La validación de arriba va ANTES del bloque con SAVEPOINT (si fallara adentro, el
    -- ROLLBACK TO de un savepoint inexistente taparía el error de forma original con ORA-01086).
    BEGIN
      SAVEPOINT sp_reemplazar_snapshot;

      -- Cabecera: alta o actualización de generado_en/vista.
      MERGE INTO tm_padron_periodo h
      USING (SELECT p_periodo AS periodo FROM DUAL) s
         ON (h.periodo = s.periodo)
       WHEN MATCHED THEN UPDATE SET h.generado_en = SYS_EXTRACT_UTC(SYSTIMESTAMP), h.vista = p_vista
       WHEN NOT MATCHED THEN INSERT (periodo, vista) VALUES (s.periodo, p_vista);

      DELETE FROM tm_padron WHERE periodo = p_periodo;

      INSERT INTO tm_padron (periodo, legajo, categoria, nombre, fecha_ingreso)
      SELECT p_periodo, jt.legajo, jt.categoria, jt.nombre, jt.fecha_ingreso
        FROM JSON_TABLE(p_empleados, '$[*]' COLUMNS (
               legajo        NUMBER        PATH '$.legajo',
               categoria     VARCHAR2(40)  PATH '$.categoria',
               nombre        VARCHAR2(200) PATH '$.nombre',
               fecha_ingreso VARCHAR2(10)  PATH '$.fechaIngreso')) jt;
      l_cantidad := SQL%ROWCOUNT;
    EXCEPTION
      WHEN OTHERS THEN
        ROLLBACK TO SAVEPOINT sp_reemplazar_snapshot;
        RAISE;
    END;

    SELECT TO_CHAR(h.generado_en, c_token_fmt) INTO l_generado FROM tm_padron_periodo h WHERE h.periodo = p_periodo;
    SELECT JSON_OBJECT('generadoEn' VALUE l_generado, 'cantidad' VALUE l_cantidad RETURNING CLOB)
      INTO p_resultado FROM DUAL;
  END reemplazar_snapshot;

  PROCEDURE obtener_snapshot (
    p_periodo    IN VARCHAR2,
    p_resultado  OUT CLOB,
    p_encontrado OUT BOOLEAN
  ) IS
    l_generado VARCHAR2(40);
    l_vista    VARCHAR2(200);
    l_empleados CLOB;
    l_obj      JSON_OBJECT_T;
  BEGIN
    validar_periodo(p_periodo);
    BEGIN
      SELECT TO_CHAR(h.generado_en, c_token_fmt), h.vista
        INTO l_generado, l_vista
        FROM tm_padron_periodo h
       WHERE h.periodo = p_periodo;
    EXCEPTION
      WHEN NO_DATA_FOUND THEN
        p_resultado  := NULL;
        p_encontrado := FALSE;
        RETURN;
    END;

    SELECT JSON_ARRAYAGG(
               JSON_OBJECT(
                 'legajo'       VALUE e.legajo,
                 'categoria'    VALUE e.categoria,
                 'nombre'       VALUE e.nombre,
                 'fechaIngreso' VALUE e.fecha_ingreso
                 NULL ON NULL)
               ORDER BY e.legajo
               RETURNING CLOB)
      INTO l_empleados
      FROM tm_padron e
     WHERE e.periodo = p_periodo;
    -- Sin filas, JSON_ARRAYAGG da NULL. No se usa NVL(…, TO_CLOB('[]')): en Oracle 23ai mezclar el LOB
    -- de valor del RETURNING CLOB con un CLOB temporal da ORA-65513 al compilar.
    IF l_empleados IS NULL THEN
      l_empleados := TO_CLOB('[]');
    END IF;

    l_obj := JSON_OBJECT_T();
    l_obj.put('generadoEn', l_generado);
    IF l_vista IS NULL THEN
      l_obj.put_null('vista');
    ELSE
      l_obj.put('vista', l_vista);
    END IF;
    l_obj.put('empleados', JSON_ELEMENT_T.parse(l_empleados));
    p_resultado  := l_obj.to_clob;
    p_encontrado := TRUE;
  END obtener_snapshot;

END PKG_PADRON;
/
SHOW ERRORS
