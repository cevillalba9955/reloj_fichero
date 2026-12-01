-- =============================================================================
-- PKG_PRESENTISMO  (body)  —  feature 044, US3
--
-- Sin reglas de negocio: no decide si un período está abierto ni valida motivos (lo hace el
-- dominio). Solo DML, JSON y shape guard. Sin COMMIT (lo hace el llamador); ROLLBACK solo a
-- SAVEPOINT para que "reemplazar la vigente + insertar la nueva" sea todo o nada.
-- =============================================================================
CREATE OR REPLACE PACKAGE BODY PKG_PRESENTISMO AS

  c_token_fmt     CONSTANT VARCHAR2(40) := 'YYYY-MM-DD"T"HH24:MI:SS.FF6"Z"';
  c_periodo_regex CONSTANT VARCHAR2(60) := '^[0-9]{4}(0[1-9]|1[0-2])$';
  c_fecha_regex   CONSTANT VARCHAR2(40) := '^[0-9]{4}-[0-9]{2}-[0-9]{2}$';

  ---------------------------------------------------------------------------
  -- Errores
  ---------------------------------------------------------------------------
  PROCEDURE forma_invalida (p_campo IN VARCHAR2, p_mensaje IN VARCHAR2) IS
  BEGIN
    RAISE_APPLICATION_ERROR(
      -20101,
      JSON_OBJECT('error' VALUE 'forma', 'campo' VALUE p_campo, 'mensaje' VALUE p_mensaje)
    );
  END forma_invalida;

  PROCEDURE sin_token (p_mensaje IN VARCHAR2) IS
  BEGIN
    RAISE_APPLICATION_ERROR(-20103, JSON_OBJECT('error' VALUE 'token', 'mensaje' VALUE p_mensaje));
  END sin_token;

  ---------------------------------------------------------------------------
  -- Shape guards
  ---------------------------------------------------------------------------
  PROCEDURE validar_periodo (p_periodo IN VARCHAR2) IS
  BEGIN
    IF p_periodo IS NULL OR NOT REGEXP_LIKE(p_periodo, c_periodo_regex) THEN
      forma_invalida('periodo', 'el periodo debe ser YYYYMM');
    END IF;
  END validar_periodo;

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

  -- Clave de una entidad de jornada (corrección, pausa, justificación): periodo, legajo, fecha.
  PROCEDURE validar_jornada (
    p_json     IN CLOB,
    p_campo    IN VARCHAR2,
    p_periodo  OUT VARCHAR2,
    p_legajo   OUT NUMBER,
    p_fecha    OUT VARCHAR2
  ) IS
  BEGIN
    validar_objeto(p_json, p_campo);
    p_periodo := JSON_VALUE(p_json, '$.periodo' RETURNING VARCHAR2(20));
    p_legajo  := JSON_VALUE(p_json, '$.legajo'  RETURNING NUMBER);
    p_fecha   := JSON_VALUE(p_json, '$.fecha'   RETURNING VARCHAR2(20));
    validar_periodo(p_periodo);
    IF p_legajo IS NULL THEN
      forma_invalida('legajo', 'el legajo es obligatorio');
    END IF;
    IF p_fecha IS NULL OR NOT REGEXP_LIKE(p_fecha, c_fecha_regex) THEN
      forma_invalida('fecha', 'la fecha debe ser YYYY-MM-DD');
    END IF;
  END validar_jornada;

  ---------------------------------------------------------------------------
  -- Calendario
  ---------------------------------------------------------------------------
  PROCEDURE cargar_calendario (
    p_periodo    IN VARCHAR2,
    p_resultado  OUT CLOB,
    p_encontrado OUT BOOLEAN
  ) IS
    l_datos CLOB;
    l_token VARCHAR2(40);
    l_obj   JSON_OBJECT_T;
  BEGIN
    validar_periodo(p_periodo);
    BEGIN
      SELECT p.datos, TO_CHAR(p.updated_at, c_token_fmt)
        INTO l_datos, l_token
        FROM tm_periodos p
       WHERE p.periodo = p_periodo;
    EXCEPTION
      WHEN NO_DATA_FOUND THEN
        p_resultado  := NULL;
        p_encontrado := FALSE;
        RETURN;
    END;
    l_obj := JSON_OBJECT_T();
    l_obj.put('calendario', JSON_ELEMENT_T.parse(l_datos));
    l_obj.put('token', l_token);
    p_resultado  := l_obj.to_clob;
    p_encontrado := TRUE;
  END cargar_calendario;

  PROCEDURE guardar_calendario (
    p_periodo        IN VARCHAR2,
    p_calendario     IN CLOB,
    p_esperado_token IN VARCHAR2,
    p_resultado      OUT CLOB,
    p_conflicto      OUT BOOLEAN
  ) IS
    l_vigente VARCHAR2(40);
    l_existe  BOOLEAN := TRUE;
    l_nuevo   VARCHAR2(40);
  BEGIN
    validar_periodo(p_periodo);
    validar_objeto(p_calendario, 'calendario');
    p_conflicto := FALSE;

    BEGIN
      SELECT TO_CHAR(p.updated_at, c_token_fmt)
        INTO l_vigente
        FROM tm_periodos p
       WHERE p.periodo = p_periodo;
    EXCEPTION
      WHEN NO_DATA_FOUND THEN
        l_existe := FALSE;
    END;

    IF l_existe THEN
      IF p_esperado_token IS NULL THEN
        sin_token('Falta el token del calendario ' || p_periodo || ': cargalo antes de guardarlo');
      END IF;
      -- El token se compara en el WHERE del propio UPDATE (una sola sentencia atómica): si otro
      -- escritor tiene la fila bloqueada, Oracle espera, reevalúa el WHERE contra la versión ya
      -- confirmada (token cambiado) y afecta 0 filas = conflicto. Verificado con dos sesiones reales
      -- (scripts/probar-pkg-presentismo.js, 4 escritores simultáneos: 1 gana y 3 reciben conflicto).
      UPDATE tm_periodos
         SET datos = p_calendario
       WHERE periodo = p_periodo
         AND TO_CHAR(updated_at, c_token_fmt) = p_esperado_token;
      IF SQL%ROWCOUNT = 0 THEN
        p_conflicto := TRUE;
        p_resultado := NULL;
        RETURN;
      END IF;
    ELSE
      INSERT INTO tm_periodos (periodo, datos) VALUES (p_periodo, p_calendario);
    END IF;

    SELECT TO_CHAR(p.updated_at, c_token_fmt) INTO l_nuevo FROM tm_periodos p WHERE p.periodo = p_periodo;
    SELECT JSON_OBJECT('token' VALUE l_nuevo RETURNING CLOB) INTO p_resultado FROM DUAL;
  END guardar_calendario;

  PROCEDURE listar_periodos (p_resultado OUT CLOB) IS
  BEGIN
    SELECT JSON_ARRAYAGG(p.periodo ORDER BY p.periodo RETURNING CLOB)
      INTO p_resultado
      FROM tm_periodos p;
    -- Sin filas, JSON_ARRAYAGG da NULL. No se usa NVL(…, TO_CLOB('[]')): en Oracle 23ai mezclar el LOB
    -- de valor del RETURNING CLOB con un CLOB temporal da ORA-65513 al compilar.
    IF p_resultado IS NULL THEN
      p_resultado := TO_CLOB('[]');
    END IF;
  END listar_periodos;

  ---------------------------------------------------------------------------
  -- Correcciones
  ---------------------------------------------------------------------------
  PROCEDURE listar_correcciones (p_periodo IN VARCHAR2, p_legajo IN NUMBER, p_resultado OUT CLOB) IS
  BEGIN
    validar_periodo(p_periodo);
    SELECT JSON_ARRAYAGG(c.datos FORMAT JSON ORDER BY c.id RETURNING CLOB)
      INTO p_resultado
      FROM tm_correcciones c
     WHERE c.periodo = p_periodo
       AND (p_legajo IS NULL OR c.legajo = p_legajo);
    -- Sin filas, JSON_ARRAYAGG da NULL. No se usa NVL(…, TO_CLOB('[]')): en Oracle 23ai mezclar el LOB
    -- de valor del RETURNING CLOB con un CLOB temporal da ORA-65513 al compilar.
    IF p_resultado IS NULL THEN
      p_resultado := TO_CLOB('[]');
    END IF;
  END listar_correcciones;

  PROCEDURE guardar_correccion (p_correccion IN CLOB) IS
    l_periodo VARCHAR2(20);
    l_legajo  NUMBER;
    l_fecha   VARCHAR2(20);
    l_datos   CLOB;
  BEGIN
    -- La validación va ANTES del bloque con SAVEPOINT: si fallara adentro, el handler intentaría un
    -- ROLLBACK TO un savepoint inexistente (ORA-01086) y taparía el error de forma original.
    validar_jornada(p_correccion, 'correccion', l_periodo, l_legajo, l_fecha);
    BEGIN
      SAVEPOINT sp_guardar_correccion;
      -- La vigente anterior de la misma jornada queda como historia (vigente = 0).
      UPDATE tm_correcciones
         SET vigente = 0,
             datos = JSON_TRANSFORM(datos, SET '$.vigente' = 'false' FORMAT JSON RETURNING CLOB)
       WHERE periodo = l_periodo AND legajo = l_legajo AND fecha = l_fecha AND vigente = 1;
      SELECT JSON_TRANSFORM(p_correccion, SET '$.vigente' = 'true' FORMAT JSON RETURNING CLOB) INTO l_datos FROM DUAL;
      INSERT INTO tm_correcciones (periodo, legajo, fecha, vigente, datos)
      VALUES (l_periodo, l_legajo, l_fecha, 1, l_datos);
    EXCEPTION
      WHEN OTHERS THEN
        ROLLBACK TO SAVEPOINT sp_guardar_correccion;
        RAISE;
    END;
  END guardar_correccion;

  PROCEDURE revertir_correccion (p_periodo IN VARCHAR2, p_legajo IN NUMBER, p_fecha IN VARCHAR2, p_encontrada OUT BOOLEAN) IS
  BEGIN
    validar_periodo(p_periodo);
    UPDATE tm_correcciones
       SET vigente = 0,
           datos = JSON_TRANSFORM(datos, SET '$.vigente' = 'false' FORMAT JSON RETURNING CLOB)
     WHERE periodo = p_periodo AND legajo = p_legajo AND fecha = p_fecha AND vigente = 1;
    p_encontrada := SQL%ROWCOUNT > 0;
  END revertir_correccion;

  ---------------------------------------------------------------------------
  -- Pausas
  ---------------------------------------------------------------------------
  PROCEDURE listar_pausas (p_periodo IN VARCHAR2, p_legajo IN NUMBER, p_resultado OUT CLOB) IS
  BEGIN
    validar_periodo(p_periodo);
    SELECT JSON_ARRAYAGG(p.datos FORMAT JSON ORDER BY p.orden RETURNING CLOB)
      INTO p_resultado
      FROM tm_pausas p
     WHERE p.periodo = p_periodo
       AND (p_legajo IS NULL OR p.legajo = p_legajo);
    -- Sin filas, JSON_ARRAYAGG da NULL. No se usa NVL(…, TO_CLOB('[]')): en Oracle 23ai mezclar el LOB
    -- de valor del RETURNING CLOB con un CLOB temporal da ORA-65513 al compilar.
    IF p_resultado IS NULL THEN
      p_resultado := TO_CLOB('[]');
    END IF;
  END listar_pausas;

  PROCEDURE guardar_pausa (p_pausa IN CLOB, p_id OUT VARCHAR2) IS
    l_periodo VARCHAR2(20);
    l_legajo  NUMBER;
    l_fecha   VARCHAR2(20);
    l_id      VARCHAR2(80);
    l_datos   CLOB;
  BEGIN
    validar_jornada(p_pausa, 'pausa', l_periodo, l_legajo, l_fecha);
    l_id := JSON_VALUE(p_pausa, '$.id' RETURNING VARCHAR2(80));
    IF l_id IS NULL THEN
      l_id := 'pausa-' || TO_CHAR(l_legajo) || '-' || l_fecha || '-' || TO_CHAR(sq_pausas.NEXTVAL);
    END IF;
    SELECT JSON_TRANSFORM(p_pausa, SET '$.id' = l_id, SET '$.vigente' = 'true' FORMAT JSON RETURNING CLOB)
      INTO l_datos FROM DUAL;
    INSERT INTO tm_pausas (id, periodo, legajo, fecha, vigente, datos)
    VALUES (l_id, l_periodo, l_legajo, l_fecha, 1, l_datos);
    p_id := l_id;
  END guardar_pausa;

  PROCEDURE revertir_pausa (p_periodo IN VARCHAR2, p_id IN VARCHAR2, p_encontrada OUT BOOLEAN) IS
  BEGIN
    validar_periodo(p_periodo);
    UPDATE tm_pausas
       SET vigente = 0,
           datos = JSON_TRANSFORM(datos, SET '$.vigente' = 'false' FORMAT JSON RETURNING CLOB)
     WHERE periodo = p_periodo AND id = p_id AND vigente = 1;
    p_encontrada := SQL%ROWCOUNT > 0;
  END revertir_pausa;

  ---------------------------------------------------------------------------
  -- Justificaciones
  ---------------------------------------------------------------------------
  PROCEDURE listar_justificaciones (p_periodo IN VARCHAR2, p_legajo IN NUMBER, p_resultado OUT CLOB) IS
  BEGIN
    validar_periodo(p_periodo);
    SELECT JSON_ARRAYAGG(j.datos FORMAT JSON ORDER BY j.id RETURNING CLOB)
      INTO p_resultado
      FROM tm_justificaciones j
     WHERE j.periodo = p_periodo
       AND (p_legajo IS NULL OR j.legajo = p_legajo);
    -- Sin filas, JSON_ARRAYAGG da NULL. No se usa NVL(…, TO_CLOB('[]')): en Oracle 23ai mezclar el LOB
    -- de valor del RETURNING CLOB con un CLOB temporal da ORA-65513 al compilar.
    IF p_resultado IS NULL THEN
      p_resultado := TO_CLOB('[]');
    END IF;
  END listar_justificaciones;

  PROCEDURE guardar_justificacion (p_justificacion IN CLOB) IS
    l_periodo VARCHAR2(20);
    l_legajo  NUMBER;
    l_fecha   VARCHAR2(20);
    l_datos   CLOB;
  BEGIN
    validar_jornada(p_justificacion, 'justificacion', l_periodo, l_legajo, l_fecha);
    BEGIN
      SAVEPOINT sp_guardar_justificacion;
      UPDATE tm_justificaciones
         SET vigente = 0,
             datos = JSON_TRANSFORM(datos, SET '$.vigente' = 'false' FORMAT JSON RETURNING CLOB)
       WHERE periodo = l_periodo AND legajo = l_legajo AND fecha = l_fecha AND vigente = 1;
      SELECT JSON_TRANSFORM(p_justificacion, SET '$.vigente' = 'true' FORMAT JSON RETURNING CLOB) INTO l_datos FROM DUAL;
      INSERT INTO tm_justificaciones (periodo, legajo, fecha, vigente, datos)
      VALUES (l_periodo, l_legajo, l_fecha, 1, l_datos);
    EXCEPTION
      WHEN OTHERS THEN
        ROLLBACK TO SAVEPOINT sp_guardar_justificacion;
        RAISE;
    END;
  END guardar_justificacion;

  PROCEDURE revertir_justificacion (
    p_periodo     IN VARCHAR2,
    p_legajo      IN NUMBER,
    p_fecha       IN VARCHAR2,
    p_reversion   IN CLOB,
    p_encontrada  OUT BOOLEAN
  ) IS
  BEGIN
    validar_periodo(p_periodo);
    validar_objeto(p_reversion, 'reversion');
    UPDATE tm_justificaciones
       SET vigente = 0,
           datos = JSON_TRANSFORM(datos,
                     SET '$.vigente'   = 'false' FORMAT JSON,
                     SET '$.reversion' = p_reversion FORMAT JSON
                     RETURNING CLOB)
     WHERE periodo = p_periodo AND legajo = p_legajo AND fecha = p_fecha AND vigente = 1;
    p_encontrada := SQL%ROWCOUNT > 0;
  END revertir_justificacion;

  ---------------------------------------------------------------------------
  -- Informe de cierre
  ---------------------------------------------------------------------------
  PROCEDURE guardar_informe_cierre (p_periodo IN VARCHAR2, p_tramo IN VARCHAR2, p_entrada IN CLOB) IS
  BEGIN
    validar_periodo(p_periodo);
    IF p_tramo IS NULL OR p_tramo NOT IN ('Mes', 'Q1', 'Q2') THEN
      forma_invalida('tramo', 'el tramo debe ser Mes, Q1 o Q2');
    END IF;
    validar_objeto(p_entrada, 'entrada');
    MERGE INTO tm_informes_cierre i
    USING (SELECT p_periodo AS periodo, p_tramo AS tramo FROM DUAL) s
       ON (i.periodo = s.periodo AND i.tramo = s.tramo)
     WHEN MATCHED THEN UPDATE SET i.datos = p_entrada
     WHEN NOT MATCHED THEN INSERT (periodo, tramo, datos) VALUES (s.periodo, s.tramo, p_entrada);
  END guardar_informe_cierre;

  PROCEDURE cargar_informe_cierre (p_periodo IN VARCHAR2, p_resultado OUT CLOB, p_encontrado OUT BOOLEAN) IS
    l_obj JSON_OBJECT_T := JSON_OBJECT_T();
    l_hay BOOLEAN := FALSE;
  BEGIN
    validar_periodo(p_periodo);
    FOR r IN (SELECT i.tramo, i.datos FROM tm_informes_cierre i WHERE i.periodo = p_periodo ORDER BY i.tramo) LOOP
      l_obj.put(r.tramo, JSON_ELEMENT_T.parse(r.datos));
      l_hay := TRUE;
    END LOOP;
    IF l_hay THEN
      p_resultado  := l_obj.to_clob;
      p_encontrado := TRUE;
    ELSE
      p_resultado  := NULL;
      p_encontrado := FALSE;
    END IF;
  END cargar_informe_cierre;

END PKG_PRESENTISMO;
/
SHOW ERRORS
