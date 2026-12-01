-- =============================================================================
-- 04_vacaciones.sql  —  Vacaciones por legajo (feature 044, US3)
-- data-model.md §TM_VACACIONES_LEGAJO / §TM_VACACIONES_ASIGNACIONES
--
-- Saldo, movimientos y asignaciones de vacaciones: datos de LEGAJO, no de período (una asignación
-- puede cruzar varios períodos). TM_VACACIONES_LEGAJO lleva `updated_at` (trigger) = token
-- optimista. Las asignaciones no se borran: revertir = `vigente 0` + `datos.reversion`.
--
-- ESTADO FINAL. Empieza con DROP: solo instalación desde cero (ver 01_periodos.sql).
-- =============================================================================
BEGIN
  FOR t IN (SELECT column_value AS nombre FROM TABLE(SYS.ODCIVARCHAR2LIST('TM_VACACIONES_ASIGNACIONES', 'TM_VACACIONES_LEGAJO'))) LOOP
    BEGIN
      EXECUTE IMMEDIATE 'DROP TABLE ' || t.nombre || ' PURGE';
    EXCEPTION
      WHEN OTHERS THEN
        IF SQLCODE != -942 THEN RAISE; END IF;
    END;
  END LOOP;
END;
/

CREATE TABLE tm_vacaciones_legajo (
  legajo                     NUMBER(10)   NOT NULL,
  saldo                      NUMBER       NOT NULL,
  ultimo_incremento_aplicado VARCHAR2(10),
  movimientos                CLOB         NOT NULL,
  creado_en                  TIMESTAMP(6) DEFAULT SYS_EXTRACT_UTC(SYSTIMESTAMP) NOT NULL,
  updated_at                 TIMESTAMP(6) DEFAULT SYS_EXTRACT_UTC(SYSTIMESTAMP) NOT NULL,
  CONSTRAINT pk_vacaciones_legajo PRIMARY KEY (legajo),
  CONSTRAINT ck_vacleg_movimientos CHECK (movimientos IS JSON)
);

CREATE OR REPLACE TRIGGER trg_vacleg_touch
  BEFORE UPDATE ON tm_vacaciones_legajo
  FOR EACH ROW
BEGIN
  :NEW.updated_at := SYS_EXTRACT_UTC(SYSTIMESTAMP);
END;
/

CREATE TABLE tm_vacaciones_asignaciones (
  id          VARCHAR2(80) NOT NULL,
  legajo      NUMBER(10)   NOT NULL,
  vigente     NUMBER(1)    NOT NULL,
  datos       CLOB         NOT NULL,
  creada_en   TIMESTAMP(6) DEFAULT SYS_EXTRACT_UTC(SYSTIMESTAMP) NOT NULL,
  updated_at  TIMESTAMP(6) DEFAULT SYS_EXTRACT_UTC(SYSTIMESTAMP) NOT NULL,
  CONSTRAINT pk_vacaciones_asignaciones PRIMARY KEY (id),
  CONSTRAINT ck_vacasig_vigente CHECK (vigente IN (0, 1)),
  CONSTRAINT ck_vacasig_datos CHECK (datos IS JSON)
);
CREATE INDEX ix_vacasig_legajo ON tm_vacaciones_asignaciones (legajo);

CREATE OR REPLACE TRIGGER trg_vacasig_touch
  BEFORE UPDATE ON tm_vacaciones_asignaciones
  FOR EACH ROW
BEGIN
  :NEW.updated_at := SYS_EXTRACT_UTC(SYSTIMESTAMP);
END;
/
