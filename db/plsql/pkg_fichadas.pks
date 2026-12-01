-- =============================================================================
-- PKG_FICHADAS  (spec)  —  persistencia de las fichadas del reloj (feature 044, US1)
--
-- Contrato: specs/044-repositorio-oracle/contracts/packages-plsql.md
--
-- SOLO persiste y lee: DML sobre TM_FICHADAS, JSON y shape guard. SIN reglas de negocio:
-- el servicio ya decidió qué guardar (p. ej. no escribe en períodos cerrados). La
-- transacción es del llamador (este package no hace COMMIT ni ROLLBACK).
--
-- Errores (RAISE_APPLICATION_ERROR, el SQLERRM lleva un JSON {error, campo, mensaje}):
--   -20111  forma inválida                                   -> 400
-- (la unicidad por raw_hex es INTEGRIDAD: la resuelve el índice ux_fichadas_raw)
-- =============================================================================
CREATE OR REPLACE PACKAGE PKG_FICHADAS AS

  -- Inserta un lote [ {periodo, legajo, fecha, hora, metodo, rawHex} ]. Deduplica por
  -- raw_hex (contra lo ya guardado y dentro del mismo lote); las fichadas SIN rawHex se
  -- insertan siempre. p_periodo (opcional) acota el `total` devuelto a ese período.
  -- p_resultado: { "agregadas": n, "duplicadas": n, "total": n }.
  PROCEDURE registrar (
    p_fichadas  IN CLOB,
    p_periodo   IN VARCHAR2,
    p_resultado OUT CLOB
  );

  -- Fichadas de un período (opcionalmente de un legajo), ordenadas por fecha, hora, legajo.
  -- p_resultado: [ {legajo, fecha, hora, metodo, rawHex} ]  ("[]" si no hay).
  PROCEDURE listar_periodo (
    p_periodo   IN VARCHAR2,
    p_legajo    IN NUMBER,
    p_resultado OUT CLOB
  );

  -- Cantidad de fichadas (de un período, o todas si p_periodo es NULL).
  PROCEDURE contar (
    p_periodo IN VARCHAR2,
    p_total   OUT NUMBER
  );

END PKG_FICHADAS;
/
SHOW ERRORS
