-- =============================================================================
-- PKG_VACACIONES  (body)  —  feature 044, US3
--
-- Sin reglas de negocio: solo DML sobre TM_VACACIONES_LEGAJO / TM_VACACIONES_ASIGNACIONES y JSON.
-- =============================================================================
CREATE OR REPLACE PACKAGE BODY PKG_VACACIONES AS

  c_token_fmt CONSTANT VARCHAR2(40) := 'YYYY-MM-DD"T"HH24:MI:SS.FF6"Z"';

  PROCEDURE forma_invalida (p_campo IN VARCHAR2, p_mensaje IN VARCHAR2) IS
  BEGIN
    RAISE_APPLICATION_ERROR(
      -20131,
      JSON_OBJECT('error' VALUE 'forma', 'campo' VALUE p_campo, 'mensaje' VALUE p_mensaje)
    );
  END forma_invalida;

  PROCEDURE sin_token (p_mensaje IN VARCHAR2) IS
  BEGIN
    RAISE_APPLICATION_ERROR(-20133, JSON_OBJECT('error' VALUE 'token', 'mensaje' VALUE p_mensaje));
  END sin_token;

  PROCEDURE validar_objeto (p_json IN CLOB, p_campo IN VARCHAR2) IS
    l_elemento JSON_ELEMENT_T;
  BEGIN
    IF p_json IS NULL OR NOT p_json IS JSON THEN
      forma_invalida(p_campo, 'el cuerpo no es JSON válido');
    END IF;
    l_elemento := JSON_ELEMENT_T.parse(p_json);
    IF NOT l_elemento.is_object THEN
      forma_invalida(p_campo, 'el cuerpo debe ser un objeto JSON');
    END IF;
  END validar_objeto;

  ---------------------------------------------------------------------------
  -- Legajo
  ---------------------------------------------------------------------------
  PROCEDURE cargar_legajo (p_legajo IN NUMBER, p_resultado OUT CLOB, p_encontrado OUT BOOLEAN) IS
    l_saldo       NUMBER;
    l_ultimo      VARCHAR2(10);
    l_movimientos CLOB;
    l_token       VARCHAR2(40);
    l_obj         JSON_OBJECT_T;
  BEGIN
    IF p_legajo IS NULL THEN
      forma_invalida('legajo', 'el legajo es obligatorio');
    END IF;
    BEGIN
      SELECT v.saldo, v.ultimo_incremento_aplicado, v.movimientos, TO_CHAR(v.updated_at, c_token_fmt)
        INTO l_saldo, l_ultimo, l_movimientos, l_token
        FROM tm_vacaciones_legajo v
       WHERE v.legajo = p_legajo;
    EXCEPTION
      WHEN NO_DATA_FOUND THEN
        p_resultado  := NULL;
        p_encontrado := FALSE;
        RETURN;
    END;
    l_obj := JSON_OBJECT_T();
    l_obj.put('saldo', l_saldo);
    IF l_ultimo IS NULL THEN
      l_obj.put_null('ultimoIncrementoAplicado');
    ELSE
      l_obj.put('ultimoIncrementoAplicado', l_ultimo);
    END IF;
    l_obj.put('movimientos', JSON_ELEMENT_T.parse(l_movimientos));
    l_obj.put('token', l_token);
    p_resultado  := l_obj.to_clob;
    p_encontrado := TRUE;
  END cargar_legajo;

  PROCEDURE guardar_legajo (
    p_legajo         IN NUMBER,
    p_datos          IN CLOB,
    p_esperado_token IN VARCHAR2,
    p_resultado      OUT CLOB,
    p_conflicto      OUT BOOLEAN
  ) IS
    l_saldo       NUMBER;
    l_ultimo      VARCHAR2(10);
    l_movimientos CLOB;
    l_vigente     VARCHAR2(40);
    l_existe      BOOLEAN := TRUE;
    l_nuevo       VARCHAR2(40);
  BEGIN
    IF p_legajo IS NULL THEN
      forma_invalida('legajo', 'el legajo es obligatorio');
    END IF;
    validar_objeto(p_datos, 'datos');
    l_saldo  := JSON_VALUE(p_datos, '$.saldo' RETURNING NUMBER);
    l_ultimo := JSON_VALUE(p_datos, '$.ultimoIncrementoAplicado' RETURNING VARCHAR2(10));
    IF l_saldo IS NULL THEN
      forma_invalida('saldo', 'el saldo es obligatorio');
    END IF;
    SELECT JSON_QUERY(p_datos, '$.movimientos' RETURNING CLOB) INTO l_movimientos FROM DUAL;
    IF l_movimientos IS NULL THEN
      l_movimientos := TO_CLOB('[]');
    END IF;
    p_conflicto := FALSE;

    BEGIN
      SELECT TO_CHAR(v.updated_at, c_token_fmt)
        INTO l_vigente
        FROM tm_vacaciones_legajo v
       WHERE v.legajo = p_legajo;
    EXCEPTION
      WHEN NO_DATA_FOUND THEN
        l_existe := FALSE;
    END;

    IF l_existe THEN
      IF p_esperado_token IS NULL THEN
        sin_token('Falta el token del legajo ' || TO_CHAR(p_legajo) || ': cargalo antes de guardarlo');
      END IF;
      -- Token comparado en el WHERE del propio UPDATE (ver pkg_presentismo.pkb): con escritores
      -- simultáneos, Oracle espera el bloqueo, reevalúa el WHERE contra la versión confirmada y afecta
      -- 0 filas = conflicto.
      UPDATE tm_vacaciones_legajo
         SET saldo = l_saldo, ultimo_incremento_aplicado = l_ultimo, movimientos = l_movimientos
       WHERE legajo = p_legajo
         AND TO_CHAR(updated_at, c_token_fmt) = p_esperado_token;
      IF SQL%ROWCOUNT = 0 THEN
        p_conflicto := TRUE;
        p_resultado := NULL;
        RETURN;
      END IF;
    ELSE
      INSERT INTO tm_vacaciones_legajo (legajo, saldo, ultimo_incremento_aplicado, movimientos)
      VALUES (p_legajo, l_saldo, l_ultimo, l_movimientos);
    END IF;

    SELECT TO_CHAR(v.updated_at, c_token_fmt) INTO l_nuevo FROM tm_vacaciones_legajo v WHERE v.legajo = p_legajo;
    SELECT JSON_OBJECT('token' VALUE l_nuevo RETURNING CLOB) INTO p_resultado FROM DUAL;
  END guardar_legajo;

  ---------------------------------------------------------------------------
  -- Asignaciones
  ---------------------------------------------------------------------------
  PROCEDURE guardar_asignacion (p_asignacion IN CLOB) IS
    l_id      VARCHAR2(80);
    l_legajo  NUMBER;
    l_vigente VARCHAR2(10);
  BEGIN
    validar_objeto(p_asignacion, 'asignacion');
    l_id      := JSON_VALUE(p_asignacion, '$.id' RETURNING VARCHAR2(80));
    l_legajo  := JSON_VALUE(p_asignacion, '$.legajo' RETURNING NUMBER);
    l_vigente := JSON_VALUE(p_asignacion, '$.vigente' RETURNING VARCHAR2(10));
    IF l_id IS NULL THEN
      forma_invalida('id', 'la asignación requiere un id');
    END IF;
    IF l_legajo IS NULL THEN
      forma_invalida('legajo', 'la asignación requiere un legajo');
    END IF;
    MERGE INTO tm_vacaciones_asignaciones a
    USING (SELECT l_id AS id FROM DUAL) s
       ON (a.id = s.id)
     WHEN MATCHED THEN UPDATE SET
            a.legajo = l_legajo,
            a.vigente = CASE WHEN l_vigente = 'false' THEN 0 ELSE 1 END,
            a.datos = p_asignacion
     WHEN NOT MATCHED THEN INSERT (id, legajo, vigente, datos)
          VALUES (l_id, l_legajo, CASE WHEN l_vigente = 'false' THEN 0 ELSE 1 END, p_asignacion);
  END guardar_asignacion;

  PROCEDURE cargar_asignacion (p_id IN VARCHAR2, p_resultado OUT CLOB, p_encontrado OUT BOOLEAN) IS
  BEGIN
    SELECT a.datos INTO p_resultado FROM tm_vacaciones_asignaciones a WHERE a.id = p_id;
    p_encontrado := TRUE;
  EXCEPTION
    WHEN NO_DATA_FOUND THEN
      p_resultado  := NULL;
      p_encontrado := FALSE;
  END cargar_asignacion;

  PROCEDURE listar_asignaciones (p_legajo IN NUMBER, p_resultado OUT CLOB) IS
  BEGIN
    SELECT JSON_ARRAYAGG(a.datos FORMAT JSON ORDER BY a.creada_en, a.id RETURNING CLOB)
      INTO p_resultado
      FROM tm_vacaciones_asignaciones a
     WHERE p_legajo IS NULL OR a.legajo = p_legajo;
    -- Sin filas, JSON_ARRAYAGG da NULL. No se usa NVL(…, TO_CLOB('[]')): en Oracle 23ai mezclar el LOB
    -- de valor del RETURNING CLOB con un CLOB temporal da ORA-65513 al compilar.
    IF p_resultado IS NULL THEN
      p_resultado := TO_CLOB('[]');
    END IF;
  END listar_asignaciones;

  PROCEDURE revertir_asignacion (p_id IN VARCHAR2, p_reversion IN CLOB, p_resultado OUT CLOB) IS
  BEGIN
    validar_objeto(p_reversion, 'reversion');
    UPDATE tm_vacaciones_asignaciones
       SET vigente = 0,
           datos = JSON_TRANSFORM(datos,
                     SET '$.vigente'   = 'false' FORMAT JSON,
                     SET '$.reversion' = p_reversion FORMAT JSON
                     RETURNING CLOB)
     WHERE id = p_id AND vigente = 1;
    IF SQL%ROWCOUNT = 0 THEN
      p_resultado := NULL;
    ELSE
      SELECT a.datos INTO p_resultado FROM tm_vacaciones_asignaciones a WHERE a.id = p_id;
    END IF;
  END revertir_asignacion;

END PKG_VACACIONES;
/
SHOW ERRORS
