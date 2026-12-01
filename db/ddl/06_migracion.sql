-- =============================================================================
-- 06_migracion.sql  —  Auditoría de la migración de archivos (feature 044, US2)
-- data-model.md §TM_MIGRACION_ARCHIVOS
--
-- Una fila por corrida de scripts/migrar-archivos-a-oracle.js (ensayo o aplicar): cuándo, desde
-- dónde y con qué resultado (conteos por tipo). Sin lógica: permite saber si ya se migró y
-- completar la bitácora de deploy/db/migraciones/README.md.
--
-- ESTADO FINAL. Empieza con DROP: solo instalación desde cero (ver 01_periodos.sql).
-- =============================================================================
BEGIN
  EXECUTE IMMEDIATE 'DROP TABLE TM_MIGRACION_ARCHIVOS PURGE';
EXCEPTION
  WHEN OTHERS THEN
    IF SQLCODE != -942 THEN RAISE; END IF;
END;
/

CREATE TABLE tm_migracion_archivos (
  id            NUMBER GENERATED ALWAYS AS IDENTITY,
  ejecutada_en  TIMESTAMP(6)  DEFAULT SYS_EXTRACT_UTC(SYSTIMESTAMP) NOT NULL,
  modo          VARCHAR2(10)  NOT NULL,
  origen        VARCHAR2(500),
  informe       CLOB          NOT NULL,
  CONSTRAINT pk_migracion_archivos PRIMARY KEY (id),
  CONSTRAINT ck_migracion_modo CHECK (modo IN ('ensayo', 'aplicar')),
  CONSTRAINT ck_migracion_informe CHECK (informe IS JSON)
);
