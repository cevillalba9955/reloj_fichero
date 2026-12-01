-- =============================================================================
-- 05_configuracion.sql  —  Configuración funcional y parámetros del servicio (feature 044, US4)
-- data-model.md §TM_CONFIGURACION
--
-- Un documento JSON por clave (misma forma que los config/*.json de antes; `servicio` = parámetros
-- editables del servicio de fichadas en camelCase). `updated_at` (trigger) = token optimista de la
-- página Configuración. Los validadores del documento son los de JS (parse*Config): la base solo
-- exige que sea JSON y que la clave sea una de las conocidas.
--
-- ESTADO FINAL. Empieza con DROP: solo instalación desde cero (ver 01_periodos.sql).
-- =============================================================================
BEGIN
  EXECUTE IMMEDIATE 'DROP TABLE TM_CONFIGURACION PURGE';
EXCEPTION
  WHEN OTHERS THEN
    IF SQLCODE != -942 THEN RAISE; END IF;
END;
/

CREATE TABLE tm_configuracion (
  clave           VARCHAR2(40)  NOT NULL,
  valor           CLOB          NOT NULL,
  actualizado_por VARCHAR2(100),
  creado_en       TIMESTAMP(6)  DEFAULT SYS_EXTRACT_UTC(SYSTIMESTAMP) NOT NULL,
  updated_at      TIMESTAMP(6)  DEFAULT SYS_EXTRACT_UTC(SYSTIMESTAMP) NOT NULL,
  CONSTRAINT pk_configuracion PRIMARY KEY (clave),
  CONSTRAINT ck_config_clave CHECK (clave IN ('categorias', 'motivos-ausencia', 'vacaciones', 'roles', 'servicio')),
  CONSTRAINT ck_config_valor CHECK (valor IS JSON)
);

CREATE OR REPLACE TRIGGER trg_config_touch
  BEFORE UPDATE ON tm_configuracion
  FOR EACH ROW
BEGIN
  :NEW.updated_at := SYS_EXTRACT_UTC(SYSTIMESTAMP);
END;
/
