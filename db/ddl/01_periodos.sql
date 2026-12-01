-- =============================================================================
-- 01_periodos.sql  —  Estado del período (feature 044, US3)
-- data-model.md §TM_PERIODOS, §TM_CORRECCIONES, §TM_PAUSAS, §TM_JUSTIFICACIONES, §TM_INFORMES_CIERRE
--
-- Calendario del período y sus ajustes manuales. El objeto de dominio se guarda COMPLETO en
-- `datos` (CLOB IS JSON, como `parametros` de vickyart) y las columnas de clave son las que se
-- filtran/ordenan: así el round-trip no pierde campos y el dominio no cambia.
--
-- Concurrencia: TM_PERIODOS lleva `updated_at` (trigger) = token optimista. Correcciones,
-- pausas y justificaciones solo agregan o marcan "no vigente" (nunca se borran): la regla "una
-- vigente por jornada" es INTEGRIDAD (índice único sobre una columna virtual), no regla de negocio.
--
-- DESVIACIÓN de data-model.md: las tablas hijas NO tienen FK a TM_PERIODOS. Hoy el estado de un
-- período (correcciones, pausas, justificaciones) existe aunque el calendario no esté generado;
-- una FK cambiaría ese comportamiento y rompería el contrato de puertos.
--
-- ESTADO FINAL. Empieza con DROP: instalación desde cero (y Docker de desarrollo), NUNCA para
-- actualizar una base con datos (usar una migración de deploy/db/migraciones/).
-- =============================================================================
BEGIN
  FOR t IN (SELECT column_value AS nombre FROM TABLE(SYS.ODCIVARCHAR2LIST(
              'TM_INFORMES_CIERRE', 'TM_JUSTIFICACIONES', 'TM_PAUSAS', 'TM_CORRECCIONES', 'TM_PERIODOS'))) LOOP
    BEGIN
      EXECUTE IMMEDIATE 'DROP TABLE ' || t.nombre || ' PURGE';
    EXCEPTION
      WHEN OTHERS THEN
        IF SQLCODE != -942 THEN RAISE; END IF;
    END;
  END LOOP;
  BEGIN
    EXECUTE IMMEDIATE 'DROP SEQUENCE sq_pausas';
  EXCEPTION
    WHEN OTHERS THEN
      IF SQLCODE != -2289 THEN RAISE; END IF;
  END;
END;
/

---------------------------------------------------------------------------
-- TM_PERIODOS: calendario del período. Fila inexistente = período sin calendario.
---------------------------------------------------------------------------
CREATE TABLE tm_periodos (
  periodo     VARCHAR2(6)  NOT NULL,
  datos       CLOB         NOT NULL,
  -- Solo lectura: refleja `datos.cerrado` para consultar/indexar. Lo decide el dominio, no la base.
  cerrado     NUMBER(1) GENERATED ALWAYS AS (CASE WHEN JSON_VALUE(datos, '$.cerrado') = 'true' THEN 1 ELSE 0 END) VIRTUAL,
  creado_en   TIMESTAMP(6) DEFAULT SYS_EXTRACT_UTC(SYSTIMESTAMP) NOT NULL,
  updated_at  TIMESTAMP(6) DEFAULT SYS_EXTRACT_UTC(SYSTIMESTAMP) NOT NULL,
  CONSTRAINT pk_periodos PRIMARY KEY (periodo),
  CONSTRAINT ck_periodos_formato CHECK (REGEXP_LIKE(periodo, '^[0-9]{4}(0[1-9]|1[0-2])$')),
  CONSTRAINT ck_periodos_datos CHECK (datos IS JSON)
);

CREATE OR REPLACE TRIGGER trg_periodos_touch
  BEFORE UPDATE ON tm_periodos
  FOR EACH ROW
BEGIN
  :NEW.updated_at := SYS_EXTRACT_UTC(SYSTIMESTAMP);
END;
/

---------------------------------------------------------------------------
-- TM_CORRECCIONES: una VIGENTE por (período, legajo, fecha); las reemplazadas quedan como historia.
---------------------------------------------------------------------------
CREATE TABLE tm_correcciones (
  id             NUMBER GENERATED ALWAYS AS IDENTITY,
  periodo        VARCHAR2(6)  NOT NULL,
  legajo         NUMBER(10)   NOT NULL,
  fecha          VARCHAR2(10) NOT NULL,
  vigente        NUMBER(1)    NOT NULL,
  datos          CLOB         NOT NULL,
  clave_vigente  VARCHAR2(80) GENERATED ALWAYS AS (CASE WHEN vigente = 1 THEN periodo || '|' || TO_CHAR(legajo) || '|' || fecha END) VIRTUAL,
  creada_en      TIMESTAMP(6) DEFAULT SYS_EXTRACT_UTC(SYSTIMESTAMP) NOT NULL,
  CONSTRAINT pk_correcciones PRIMARY KEY (id),
  CONSTRAINT ck_correcciones_vigente CHECK (vigente IN (0, 1)),
  CONSTRAINT ck_correcciones_periodo CHECK (REGEXP_LIKE(periodo, '^[0-9]{4}(0[1-9]|1[0-2])$')),
  CONSTRAINT ck_correcciones_datos CHECK (datos IS JSON),
  CONSTRAINT ux_correcciones_vigente UNIQUE (clave_vigente)
);
CREATE INDEX ix_correcciones_periodo_legajo ON tm_correcciones (periodo, legajo);

---------------------------------------------------------------------------
-- TM_PAUSAS: id de texto (`pausa-<legajo>-<fecha>-<n>`); no hay "una vigente" por jornada.
---------------------------------------------------------------------------
CREATE SEQUENCE sq_pausas START WITH 1 INCREMENT BY 1 NOCACHE;

CREATE TABLE tm_pausas (
  orden      NUMBER GENERATED ALWAYS AS IDENTITY,  -- orden de alta (los ids de texto no ordenan bien)
  id         VARCHAR2(80) NOT NULL,
  periodo    VARCHAR2(6)  NOT NULL,
  legajo     NUMBER(10)   NOT NULL,
  fecha      VARCHAR2(10) NOT NULL,
  vigente    NUMBER(1)    NOT NULL,
  datos      CLOB         NOT NULL,
  creada_en  TIMESTAMP(6) DEFAULT SYS_EXTRACT_UTC(SYSTIMESTAMP) NOT NULL,
  CONSTRAINT pk_pausas PRIMARY KEY (id),
  CONSTRAINT ck_pausas_vigente CHECK (vigente IN (0, 1)),
  CONSTRAINT ck_pausas_periodo CHECK (REGEXP_LIKE(periodo, '^[0-9]{4}(0[1-9]|1[0-2])$')),
  CONSTRAINT ck_pausas_datos CHECK (datos IS JSON)
);
CREATE INDEX ix_pausas_periodo_legajo ON tm_pausas (periodo, legajo);

---------------------------------------------------------------------------
-- TM_JUSTIFICACIONES: una VIGENTE por (período, legajo, fecha); `datos.reversion` al revertir.
---------------------------------------------------------------------------
CREATE TABLE tm_justificaciones (
  id             NUMBER GENERATED ALWAYS AS IDENTITY,
  periodo        VARCHAR2(6)  NOT NULL,
  legajo         NUMBER(10)   NOT NULL,
  fecha          VARCHAR2(10) NOT NULL,
  vigente        NUMBER(1)    NOT NULL,
  datos          CLOB         NOT NULL,
  clave_vigente  VARCHAR2(80) GENERATED ALWAYS AS (CASE WHEN vigente = 1 THEN periodo || '|' || TO_CHAR(legajo) || '|' || fecha END) VIRTUAL,
  creada_en      TIMESTAMP(6) DEFAULT SYS_EXTRACT_UTC(SYSTIMESTAMP) NOT NULL,
  CONSTRAINT pk_justificaciones PRIMARY KEY (id),
  CONSTRAINT ck_justificaciones_vigente CHECK (vigente IN (0, 1)),
  CONSTRAINT ck_justificaciones_periodo CHECK (REGEXP_LIKE(periodo, '^[0-9]{4}(0[1-9]|1[0-2])$')),
  CONSTRAINT ck_justificaciones_datos CHECK (datos IS JSON),
  CONSTRAINT ux_justificaciones_vigente UNIQUE (clave_vigente)
);
CREATE INDEX ix_justificaciones_periodo_legajo ON tm_justificaciones (periodo, legajo);

---------------------------------------------------------------------------
-- TM_INFORMES_CIERRE: copia emitida del informe de cierre, un registro por tramo.
---------------------------------------------------------------------------
CREATE TABLE tm_informes_cierre (
  periodo     VARCHAR2(6) NOT NULL,
  tramo       VARCHAR2(3) NOT NULL,
  datos       CLOB        NOT NULL,
  updated_at  TIMESTAMP(6) DEFAULT SYS_EXTRACT_UTC(SYSTIMESTAMP) NOT NULL,
  CONSTRAINT pk_informes_cierre PRIMARY KEY (periodo, tramo),
  CONSTRAINT ck_informes_periodo CHECK (REGEXP_LIKE(periodo, '^[0-9]{4}(0[1-9]|1[0-2])$')),
  CONSTRAINT ck_informes_tramo CHECK (tramo IN ('Mes', 'Q1', 'Q2')),
  CONSTRAINT ck_informes_datos CHECK (datos IS JSON)
);

CREATE OR REPLACE TRIGGER trg_informes_touch
  BEFORE UPDATE ON tm_informes_cierre
  FOR EACH ROW
BEGIN
  :NEW.updated_at := SYS_EXTRACT_UTC(SYSTIMESTAMP);
END;
/
