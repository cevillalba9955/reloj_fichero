-- =============================================================================
-- PKG_MIGRACION  (body)  —  feature 044, US2
--
-- Sin reglas de negocio: copia filas de los archivos a las tablas TM_* y cuenta.
-- =============================================================================
CREATE OR REPLACE PACKAGE BODY PKG_MIGRACION AS

  PROCEDURE forma_invalida (p_campo IN VARCHAR2, p_mensaje IN VARCHAR2) IS
  BEGIN
    RAISE_APPLICATION_ERROR(
      -20151,
      JSON_OBJECT('error' VALUE 'forma', 'campo' VALUE p_campo, 'mensaje' VALUE p_mensaje)
    );
  END forma_invalida;

  FUNCTION a_vigente (p_json IN CLOB) RETURN NUMBER IS
  BEGIN
    RETURN CASE WHEN JSON_VALUE(p_json, '$.vigente') = 'false' THEN 0 ELSE 1 END;
  END a_vigente;

  -- Inserta los elementos de un array JSON en una tabla periodo/legajo/fecha/vigente/datos.
  FUNCTION importar_ajustes (p_periodo IN VARCHAR2, p_array IN JSON_ARRAY_T, p_tabla IN VARCHAR2) RETURN NUMBER IS
    l_item    CLOB;
    l_legajo  NUMBER;
    l_fecha   VARCHAR2(10);
    l_id      VARCHAR2(80);
    l_vigente NUMBER;
  BEGIN
    IF p_array IS NULL THEN
      RETURN 0;
    END IF;
    FOR i IN 0 .. p_array.get_size - 1 LOOP
      l_item   := p_array.get(i).to_clob;
      l_legajo := JSON_VALUE(l_item, '$.legajo' RETURNING NUMBER);
      l_fecha  := JSON_VALUE(l_item, '$.fecha' RETURNING VARCHAR2(10));
      IF l_legajo IS NULL OR l_fecha IS NULL THEN
        forma_invalida(p_tabla, 'registro ' || TO_CHAR(i) || ' sin legajo o fecha');
      END IF;
      l_vigente := a_vigente(l_item); -- una función privada no se puede usar dentro del SQL
      IF p_tabla = 'correcciones' THEN
        INSERT INTO tm_correcciones (periodo, legajo, fecha, vigente, datos)
        VALUES (p_periodo, l_legajo, l_fecha, l_vigente, l_item);
      ELSIF p_tabla = 'justificaciones' THEN
        INSERT INTO tm_justificaciones (periodo, legajo, fecha, vigente, datos)
        VALUES (p_periodo, l_legajo, l_fecha, l_vigente, l_item);
      ELSE
        l_id := JSON_VALUE(l_item, '$.id' RETURNING VARCHAR2(80));
        IF l_id IS NULL THEN
          forma_invalida('pausas', 'pausa ' || TO_CHAR(i) || ' sin id');
        END IF;
        INSERT INTO tm_pausas (id, periodo, legajo, fecha, vigente, datos)
        VALUES (l_id, p_periodo, l_legajo, l_fecha, l_vigente, l_item);
      END IF;
    END LOOP;
    RETURN p_array.get_size;
  END importar_ajustes;

  FUNCTION arreglo (p_obj IN JSON_OBJECT_T, p_clave IN VARCHAR2) RETURN JSON_ARRAY_T IS
  BEGIN
    IF p_obj.has(p_clave) AND p_obj.get(p_clave).is_array THEN
      RETURN TREAT(p_obj.get(p_clave) AS JSON_ARRAY_T);
    END IF;
    RETURN NULL;
  END arreglo;

  FUNCTION objeto (p_obj IN JSON_OBJECT_T, p_clave IN VARCHAR2) RETURN JSON_OBJECT_T IS
  BEGIN
    IF p_obj.has(p_clave) AND p_obj.get(p_clave).is_object THEN
      RETURN TREAT(p_obj.get(p_clave) AS JSON_OBJECT_T);
    END IF;
    RETURN NULL;
  END objeto;

  PROCEDURE importar_periodo (p_periodo IN VARCHAR2, p_estado IN CLOB, p_resultado OUT CLOB) IS
    l_estado     JSON_OBJECT_T;
    l_calendario JSON_OBJECT_T;
    l_informe    JSON_OBJECT_T;
    l_padron     JSON_OBJECT_T;
    l_claves     JSON_KEY_LIST;
    l_existe     NUMBER;
    l_res        JSON_OBJECT_T := JSON_OBJECT_T();
    l_n          NUMBER;
    l_generado   VARCHAR2(40);
    l_padron_doc CLOB;
    l_doc        CLOB;     -- los métodos de JSON_OBJECT_T no se pueden usar dentro de un INSERT
    l_tramo      VARCHAR2(10);
    l_vista      VARCHAR2(200);
  BEGIN
    -- Validación de forma ANTES del savepoint (ver contracts/packages-plsql.md: si no, el ROLLBACK TO
    -- de un savepoint inexistente tapa el error con ORA-01086).
    IF p_periodo IS NULL OR NOT REGEXP_LIKE(p_periodo, '^[0-9]{4}(0[1-9]|1[0-2])$') THEN
      forma_invalida('periodo', 'período inválido: ' || NVL(p_periodo, '(vacío)'));
    END IF;
    IF p_estado IS NULL OR NOT p_estado IS JSON THEN
      forma_invalida('estado', 'el estado del período no es JSON válido');
    END IF;
    IF NOT JSON_ELEMENT_T.parse(p_estado).is_object THEN
      forma_invalida('estado', 'el estado del período debe ser un objeto JSON');
    END IF;
    l_estado     := JSON_OBJECT_T.parse(p_estado);
    l_calendario := objeto(l_estado, 'calendario');
    l_informe    := objeto(l_estado, 'informe');
    l_padron     := objeto(l_estado, 'padron');

    IF l_calendario IS NOT NULL THEN
      SELECT COUNT(*) INTO l_existe FROM tm_periodos WHERE periodo = p_periodo;
    ELSIF l_padron IS NOT NULL THEN
      SELECT COUNT(*) INTO l_existe FROM tm_padron_periodo WHERE periodo = p_periodo;
    ELSE
      l_existe := 0;
    END IF;
    IF l_existe > 0 THEN
      p_resultado := '{"existia":true}';
      RETURN;
    END IF;

    SAVEPOINT sp_importar_periodo;
    BEGIN
      l_res.put('existia', FALSE);

      IF l_calendario IS NOT NULL THEN
        l_doc := l_calendario.to_clob;
        INSERT INTO tm_periodos (periodo, datos) VALUES (p_periodo, l_doc);
        l_res.put('calendario', 1);
      ELSE
        l_res.put('calendario', 0);
      END IF;

      l_res.put('correcciones', importar_ajustes(p_periodo, arreglo(l_estado, 'correcciones'), 'correcciones'));
      l_res.put('pausas', importar_ajustes(p_periodo, arreglo(l_estado, 'pausas'), 'pausas'));
      l_res.put('justificaciones', importar_ajustes(p_periodo, arreglo(l_estado, 'justificaciones'), 'justificaciones'));

      l_n := 0;
      IF l_informe IS NOT NULL THEN
        l_claves := l_informe.get_keys;
        FOR i IN 1 .. l_claves.COUNT LOOP
          l_tramo := l_claves(i);
          l_doc   := l_informe.get(l_tramo).to_clob;
          INSERT INTO tm_informes_cierre (periodo, tramo, datos) VALUES (p_periodo, l_tramo, l_doc);
          l_n := l_n + 1;
        END LOOP;
      END IF;
      l_res.put('informes', l_n);

      l_n := 0;
      IF l_padron IS NOT NULL THEN
        l_generado   := l_padron.get_string('generadoEn');
        l_padron_doc := l_padron.to_clob;
        l_vista      := l_padron.get_string('vista');
        INSERT INTO tm_padron_periodo (periodo, generado_en, vista)
        VALUES (
          p_periodo,
          NVL(CAST(TO_TIMESTAMP_TZ(l_generado, 'YYYY-MM-DD"T"HH24:MI:SS.FFTZR') AT TIME ZONE 'UTC' AS TIMESTAMP),
              SYS_EXTRACT_UTC(SYSTIMESTAMP)),
          l_vista
        );
        INSERT INTO tm_padron (periodo, legajo, categoria, nombre, fecha_ingreso)
        SELECT p_periodo, jt.legajo, jt.categoria, jt.nombre, jt.fecha_ingreso
          FROM JSON_TABLE(l_padron_doc, '$.empleados[*]' COLUMNS (
                 legajo        NUMBER        PATH '$.legajo',
                 categoria     VARCHAR2(40)  PATH '$.categoria',
                 nombre        VARCHAR2(200) PATH '$.nombre',
                 fecha_ingreso VARCHAR2(10)  PATH '$.fechaIngreso')) jt;
        l_n := SQL%ROWCOUNT;
      END IF;
      l_res.put('padron', l_n);

      -- Fichadas del archivo del período (sin `periodo` propio: es el de la carpeta). Mismo criterio
      -- que PKG_FICHADAS.registrar: con raw_hex, sin repetidos del lote y sin los que ya están; sin
      -- raw_hex, siempre (sentencia aparte: ver la corrección documentada en pkg_fichadas.pkb).
      INSERT /*+ IGNORE_ROW_ON_DUPKEY_INDEX(tm_fichadas(raw_hex)) */ INTO tm_fichadas
             (periodo, legajo, fecha, hora, metodo, raw_hex)
      SELECT p_periodo, legajo, fecha, hora, metodo, raw_hex
        FROM (SELECT jt.*, ROW_NUMBER() OVER (PARTITION BY jt.raw_hex ORDER BY jt.n) AS rn
                FROM JSON_TABLE(p_estado, '$.fichadas[*]' COLUMNS (
                       n       FOR ORDINALITY,
                       legajo  NUMBER       PATH '$.legajo',
                       fecha   VARCHAR2(10) PATH '$.fecha',
                       hora    VARCHAR2(8)  PATH '$.hora',
                       metodo  VARCHAR2(20) PATH '$.metodo',
                       raw_hex VARCHAR2(80) PATH '$.rawHex')) jt
               WHERE jt.raw_hex IS NOT NULL)
       WHERE rn = 1;
      l_n := SQL%ROWCOUNT;
      INSERT INTO tm_fichadas (periodo, legajo, fecha, hora, metodo, raw_hex)
      SELECT p_periodo, jt.legajo, jt.fecha, jt.hora, jt.metodo, NULL
        FROM JSON_TABLE(p_estado, '$.fichadas[*]' COLUMNS (
               legajo  NUMBER       PATH '$.legajo',
               fecha   VARCHAR2(10) PATH '$.fecha',
               hora    VARCHAR2(8)  PATH '$.hora',
               metodo  VARCHAR2(20) PATH '$.metodo',
               raw_hex VARCHAR2(80) PATH '$.rawHex')) jt
       WHERE jt.raw_hex IS NULL;
      l_res.put('fichadas', l_n + SQL%ROWCOUNT);
    EXCEPTION
      WHEN OTHERS THEN
        ROLLBACK TO SAVEPOINT sp_importar_periodo;
        RAISE;
    END;

    p_resultado := l_res.to_clob;
  END importar_periodo;

  PROCEDURE registrar_corrida (p_modo IN VARCHAR2, p_origen IN VARCHAR2, p_informe IN CLOB) IS
  BEGIN
    IF p_modo IS NULL OR p_modo NOT IN ('ensayo', 'aplicar') THEN
      forma_invalida('modo', 'modo debe ser ensayo o aplicar');
    END IF;
    IF p_informe IS NULL OR NOT p_informe IS JSON THEN
      forma_invalida('informe', 'el informe no es JSON válido');
    END IF;
    INSERT INTO tm_migracion_archivos (modo, origen, informe)
    VALUES (p_modo, SUBSTR(p_origen, 1, 500), p_informe);
  END registrar_corrida;

  PROCEDURE contar (p_resultado OUT CLOB) IS
    l_obj JSON_OBJECT_T := JSON_OBJECT_T();
    l_n   NUMBER;
  BEGIN
    SELECT COUNT(*) INTO l_n FROM tm_periodos;                l_obj.put('periodos', l_n);
    SELECT COUNT(*) INTO l_n FROM tm_correcciones;            l_obj.put('correcciones', l_n);
    SELECT COUNT(*) INTO l_n FROM tm_pausas;                  l_obj.put('pausas', l_n);
    SELECT COUNT(*) INTO l_n FROM tm_justificaciones;         l_obj.put('justificaciones', l_n);
    SELECT COUNT(*) INTO l_n FROM tm_informes_cierre;         l_obj.put('informes', l_n);
    SELECT COUNT(*) INTO l_n FROM tm_padron_periodo;          l_obj.put('padrones', l_n);
    SELECT COUNT(*) INTO l_n FROM tm_padron;                  l_obj.put('empleadosPadron', l_n);
    SELECT COUNT(*) INTO l_n FROM tm_fichadas;                l_obj.put('fichadas', l_n);
    SELECT COUNT(*) INTO l_n FROM tm_vacaciones_legajo;       l_obj.put('vacacionesLegajos', l_n);
    SELECT COUNT(*) INTO l_n FROM tm_vacaciones_asignaciones; l_obj.put('vacacionesAsignaciones', l_n);
    SELECT COUNT(*) INTO l_n FROM tm_configuracion;           l_obj.put('configuracion', l_n);
    p_resultado := l_obj.to_clob;
  END contar;

END PKG_MIGRACION;
/
SHOW ERRORS
