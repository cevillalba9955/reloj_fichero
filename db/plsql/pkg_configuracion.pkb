-- =============================================================================
-- PKG_CONFIGURACION  (body)  —  feature 044, US4
--
-- Sin reglas de negocio: solo DML sobre TM_CONFIGURACION y JSON.
-- =============================================================================
CREATE OR REPLACE PACKAGE BODY PKG_CONFIGURACION AS

  c_token_fmt CONSTANT VARCHAR2(40) := 'YYYY-MM-DD"T"HH24:MI:SS.FF6"Z"';

  PROCEDURE forma_invalida (p_campo IN VARCHAR2, p_mensaje IN VARCHAR2) IS
  BEGIN
    RAISE_APPLICATION_ERROR(
      -20141,
      JSON_OBJECT('error' VALUE 'forma', 'campo' VALUE p_campo, 'mensaje' VALUE p_mensaje)
    );
  END forma_invalida;

  PROCEDURE sin_token (p_mensaje IN VARCHAR2) IS
  BEGIN
    RAISE_APPLICATION_ERROR(-20143, JSON_OBJECT('error' VALUE 'token', 'mensaje' VALUE p_mensaje));
  END sin_token;

  -- Shape guard mínimo: la clave es una de las conocidas (también lo exige ck_config_clave, pero así
  -- el error llega como 400 con mensaje claro y no como ORA-02290).
  PROCEDURE validar_clave (p_clave IN VARCHAR2) IS
  BEGIN
    IF p_clave IS NULL
       OR p_clave NOT IN ('categorias', 'motivos-ausencia', 'vacaciones', 'roles', 'servicio') THEN
      forma_invalida('clave', 'clave de configuración desconocida: ' || NVL(p_clave, '(vacía)'));
    END IF;
  END validar_clave;

  PROCEDURE obtener (p_clave IN VARCHAR2, p_resultado OUT CLOB, p_encontrado OUT BOOLEAN) IS
    l_valor CLOB;
    l_token VARCHAR2(40);
    l_obj   JSON_OBJECT_T;
  BEGIN
    validar_clave(p_clave);
    BEGIN
      SELECT c.valor, TO_CHAR(c.updated_at, c_token_fmt)
        INTO l_valor, l_token
        FROM tm_configuracion c
       WHERE c.clave = p_clave;
    EXCEPTION
      WHEN NO_DATA_FOUND THEN
        p_resultado  := NULL;
        p_encontrado := FALSE;
        RETURN;
    END;
    l_obj := JSON_OBJECT_T();
    l_obj.put('valor', JSON_ELEMENT_T.parse(l_valor));
    l_obj.put('token', l_token);
    p_resultado  := l_obj.to_clob;
    p_encontrado := TRUE;
  END obtener;

  PROCEDURE guardar (
    p_clave          IN VARCHAR2,
    p_valor          IN CLOB,
    p_esperado_token IN VARCHAR2,
    p_usuario        IN VARCHAR2,
    p_resultado      OUT CLOB,
    p_conflicto      OUT BOOLEAN
  ) IS
    l_vigente VARCHAR2(40);
    l_existe  BOOLEAN := TRUE;
    l_nuevo   VARCHAR2(40);
  BEGIN
    validar_clave(p_clave);
    IF p_valor IS NULL OR NOT p_valor IS JSON THEN
      forma_invalida('valor', 'el documento no es JSON válido');
    END IF;
    IF NOT JSON_ELEMENT_T.parse(p_valor).is_object THEN
      forma_invalida('valor', 'el documento debe ser un objeto JSON');
    END IF;
    p_conflicto := FALSE;

    BEGIN
      SELECT TO_CHAR(c.updated_at, c_token_fmt)
        INTO l_vigente
        FROM tm_configuracion c
       WHERE c.clave = p_clave;
    EXCEPTION
      WHEN NO_DATA_FOUND THEN
        l_existe := FALSE;
    END;

    IF l_existe THEN
      IF p_esperado_token IS NULL THEN
        sin_token('Falta el token de la configuración "' || p_clave || '": cargala antes de guardarla');
      END IF;
      -- Token comparado en el WHERE del propio UPDATE (ver pkg_presentismo.pkb): dos escritores
      -- simultáneos → el segundo reevalúa el WHERE contra la versión confirmada y afecta 0 filas.
      UPDATE tm_configuracion
         SET valor = p_valor, actualizado_por = SUBSTR(p_usuario, 1, 100)
       WHERE clave = p_clave
         AND TO_CHAR(updated_at, c_token_fmt) = p_esperado_token;
      IF SQL%ROWCOUNT = 0 THEN
        p_conflicto := TRUE;
        p_resultado := NULL;
        RETURN;
      END IF;
    ELSE
      INSERT INTO tm_configuracion (clave, valor, actualizado_por)
      VALUES (p_clave, p_valor, SUBSTR(p_usuario, 1, 100));
    END IF;

    SELECT TO_CHAR(c.updated_at, c_token_fmt) INTO l_nuevo FROM tm_configuracion c WHERE c.clave = p_clave;
    SELECT JSON_OBJECT('token' VALUE l_nuevo RETURNING CLOB) INTO p_resultado FROM DUAL;
  END guardar;

  PROCEDURE tokens (p_resultado OUT CLOB) IS
    l_obj JSON_OBJECT_T := JSON_OBJECT_T();
  BEGIN
    FOR r IN (SELECT c.clave, TO_CHAR(c.updated_at, c_token_fmt) AS token FROM tm_configuracion c ORDER BY c.clave) LOOP
      l_obj.put(r.clave, r.token);
    END LOOP;
    p_resultado := l_obj.to_clob;
  END tokens;

END PKG_CONFIGURACION;
/
SHOW ERRORS
