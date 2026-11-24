-- =============================================================================
-- 03_padron.sql  —  Snapshot del padrón por período (feature 044, US3)
-- data-model.md §TM_PADRON_PERIODO / §TM_PADRON
--
-- Copia local, por período, del padrón de RRHH (que es otra fuente, de SOLO LECTURA y con otras
-- credenciales): legajo, categoría, nombre y fecha de ingreso. `nombre` es un dato personal que se
-- usa solo para mostrar; nunca va a logs (Principio V).
-- `TM_PADRON_PERIODO` NO depende de TM_PERIODOS: el padrón se sincroniza para el mes en curso
-- aunque todavía no haya calendario.
--
-- ESTADO FINAL. Empieza con DROP: solo instalación desde cero (ver 01_periodos.sql).
-- =============================================================================
BEGIN
  FOR t IN (SELECT column_value AS nombre FROM TABLE(SYS.ODCIVARCHAR2LIST('TM_PADRON', 'TM_PADRON_PERIODO'))) LOOP
    BEGIN
      EXECUTE IMMEDIATE 'DROP TABLE ' || t.nombre || ' PURGE';
    EXCEPTION
      WHEN OTHERS THEN
        IF SQLCODE != -942 THEN RAISE; END IF;
    END;
  END LOOP;
END;
/

CREATE TABLE tm_padron_periodo (
  periodo      VARCHAR2(6)   NOT NULL,
  generado_en  TIMESTAMP(6)  DEFAULT SYS_EXTRACT_UTC(SYSTIMESTAMP) NOT NULL,
  vista        VARCHAR2(200),
  CONSTRAINT pk_padron_periodo PRIMARY KEY (periodo),
  CONSTRAINT ck_padron_periodo_formato CHECK (REGEXP_LIKE(periodo, '^[0-9]{4}(0[1-9]|1[0-2])$'))
);

CREATE TABLE tm_padron (
  periodo        VARCHAR2(6)   NOT NULL,
  legajo         NUMBER(10)    NOT NULL,
  categoria      VARCHAR2(40),
  nombre         VARCHAR2(200),
  fecha_ingreso  VARCHAR2(10),
  CONSTRAINT pk_padron PRIMARY KEY (periodo, legajo),
  CONSTRAINT fk_padron_periodo FOREIGN KEY (periodo) REFERENCES tm_padron_periodo (periodo) ON DELETE CASCADE
);
