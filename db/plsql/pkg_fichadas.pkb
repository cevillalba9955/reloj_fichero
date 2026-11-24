-- =============================================================================
-- PKG_FICHADAS  (body)  —  feature 044, US1
--
-- Sin reglas de negocio: no decide qué período está abierto ni descarta fichadas. Solo DML
-- sobre TM_FICHADAS, JSON y shape guard. Sin COMMIT/ROLLBACK (lo hace el llamador).
-- Todo NUMBER concatenado a un CLOB iría con TO_CHAR() (bug ORA-06502 de vickyart); acá los
-- números entran por JSON_OBJECT, sin concatenar.
-- =============================================================================
CREATE OR REPLACE PACKAGE BODY PKG_FICHADAS AS

  c_periodo_regex CONSTANT VARCHAR2(60) := '^[0-9]{4}(0[1-9]|1[0-2])$';

  ---------------------------------------------------------------------------
  -- Shape guard: -20111 con cuerpo JSON { error, campo, mensaje }
  ---------------------------------------------------------------------------
  PROCEDURE forma_invalida (p_campo IN VARCHAR2, p_mensaje IN VARCHAR2) IS
  BEGIN
    RAISE_APPLICATION_ERROR(
      -20111,
      JSON_OBJECT('error' VALUE 'forma', 'campo' VALUE p_campo, 'mensaje' VALUE p_mensaje)
    );
  END forma_invalida;

  PROCEDURE validar_lote (p_json IN CLOB) IS
    l_elemento JSON_ELEMENT_T;
    l_malos    NUMBER;
  BEGIN
    IF p_json IS NULL OR NOT p_json IS JSON THEN
      forma_invalida('(cuerpo)', 'el cuerpo no es JSON válido');
    END IF;
    l_elemento := JSON_ELEMENT_T.parse(p_json);
    IF NOT l_elemento.is_array THEN
      forma_invalida('(cuerpo)', 'el cuerpo debe ser un array de fichadas');
    END IF;
    SELECT COUNT(*)
      INTO l_malos
      FROM JSON_TABLE(p_json, '$[*]' COLUMNS (periodo VARCHAR2(20) PATH '$.periodo')) jt
     WHERE jt.periodo IS NULL OR NOT REGEXP_LIKE(jt.periodo, c_periodo_regex);
    IF l_malos > 0 THEN
      forma_invalida('periodo', 'cada fichada requiere un periodo YYYYMM válido');
    END IF;
  END validar_lote;

  ---------------------------------------------------------------------------
  PROCEDURE registrar (
    p_fichadas  IN CLOB,
    p_periodo   IN VARCHAR2,
    p_resultado OUT CLOB
  ) IS
    l_lote      NUMBER;
    l_agregadas NUMBER;
    l_total     NUMBER;
  BEGIN
    validar_lote(p_fichadas);

    SELECT COUNT(*)
      INTO l_lote
      FROM JSON_TABLE(p_fichadas, '$[*]' COLUMNS (periodo VARCHAR2(20) PATH '$.periodo'));

    -- IGNORE_ROW_ON_DUPKEY_INDEX: una fila cuyo raw_hex ya existe (en la tabla o antes en el
    -- mismo lote) se ignora en vez de abortar toda la sentencia. SQL%ROWCOUNT cuenta solo las
    -- filas realmente insertadas.
    INSERT /*+ IGNORE_ROW_ON_DUPKEY_INDEX(tm_fichadas(raw_hex)) */ INTO tm_fichadas
           (periodo, legajo, fecha, hora, metodo, raw_hex)
    SELECT jt.periodo, jt.legajo, jt.fecha, jt.hora, jt.metodo, jt.raw_hex
      FROM JSON_TABLE(p_fichadas, '$[*]' COLUMNS (
             periodo VARCHAR2(6)  PATH '$.periodo',
             legajo  NUMBER       PATH '$.legajo',
             fecha   VARCHAR2(10) PATH '$.fecha',
             hora    VARCHAR2(8)  PATH '$.hora',
             metodo  VARCHAR2(20) PATH '$.metodo',
             raw_hex VARCHAR2(80) PATH '$.rawHex')) jt;
    l_agregadas := SQL%ROWCOUNT;

    contar(p_periodo, l_total);

    SELECT JSON_OBJECT(
             'agregadas'  VALUE l_agregadas,
             'duplicadas' VALUE l_lote - l_agregadas,
             'total'      VALUE l_total
             RETURNING CLOB)
      INTO p_resultado
      FROM DUAL;
  END registrar;

  ---------------------------------------------------------------------------
  PROCEDURE listar_periodo (
    p_periodo   IN VARCHAR2,
    p_legajo    IN NUMBER,
    p_resultado OUT CLOB
  ) IS
  BEGIN
    SELECT NVL(
             JSON_ARRAYAGG(
               JSON_OBJECT(
                 'legajo' VALUE f.legajo,
                 'fecha'  VALUE f.fecha,
                 'hora'   VALUE f.hora,
                 'metodo' VALUE f.metodo,
                 'rawHex' VALUE f.raw_hex
                 NULL ON NULL)
               ORDER BY f.fecha, f.hora, f.legajo, f.id
               RETURNING CLOB),
             TO_CLOB('[]'))
      INTO p_resultado
      FROM tm_fichadas f
     WHERE f.periodo = p_periodo
       AND (p_legajo IS NULL OR f.legajo = p_legajo);
  END listar_periodo;

  ---------------------------------------------------------------------------
  PROCEDURE contar (
    p_periodo IN VARCHAR2,
    p_total   OUT NUMBER
  ) IS
  BEGIN
    SELECT COUNT(*)
      INTO p_total
      FROM tm_fichadas f
     WHERE p_periodo IS NULL OR f.periodo = p_periodo;
  END contar;

END PKG_FICHADAS;
/
SHOW ERRORS
