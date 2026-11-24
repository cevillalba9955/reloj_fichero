-- =============================================================================
-- 02_fichadas.sql  —  TM_FICHADAS (feature 044, US1)
-- data-model.md §TM_FICHADAS
--
-- Fichadas descargadas del reloj. Una fila por fichada, única por raw_hex (el frame de
-- 20 bytes del protocolo: legajo, fecha, hora y método; NO es un dato biométrico).
-- Varias filas con raw_hex NULL son válidas (fichadas importadas sin frame crudo).
-- `periodo` NO tiene FK a TM_PERIODOS: las fichadas de un mes se guardan aunque el
-- calendario no esté generado.
--
-- ESTADO FINAL de la tabla. Empieza con DROP TABLE: sirve para una instalación desde
-- cero (y para el Docker de desarrollo), NUNCA para actualizar una base con datos
-- (usar una migración de deploy/db/migraciones/).
-- =============================================================================
BEGIN
  EXECUTE IMMEDIATE 'DROP TABLE tm_fichadas PURGE';
EXCEPTION
  WHEN OTHERS THEN
    IF SQLCODE != -942 THEN RAISE; END IF;
END;
/

CREATE TABLE tm_fichadas (
  id           NUMBER GENERATED ALWAYS AS IDENTITY,
  periodo      VARCHAR2(6)  NOT NULL,
  legajo       NUMBER(10),
  fecha        VARCHAR2(10),
  hora         VARCHAR2(8),
  metodo       VARCHAR2(20),
  raw_hex      VARCHAR2(80),
  recibida_en  TIMESTAMP(6) DEFAULT SYS_EXTRACT_UTC(SYSTIMESTAMP) NOT NULL,
  CONSTRAINT pk_fichadas PRIMARY KEY (id),
  CONSTRAINT ux_fichadas_raw UNIQUE (raw_hex),
  CONSTRAINT ck_fichadas_periodo CHECK (REGEXP_LIKE(periodo, '^[0-9]{4}(0[1-9]|1[0-2])$'))
);

CREATE INDEX ix_fichadas_periodo_legajo ON tm_fichadas (periodo, legajo);
