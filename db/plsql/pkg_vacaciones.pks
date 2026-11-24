-- =============================================================================
-- PKG_VACACIONES  (spec)  —  vacaciones por legajo (feature 044, US3)
--
-- Contrato: specs/044-repositorio-oracle/contracts/packages-plsql.md
--
-- SOLO persiste y lee saldo, movimientos y asignaciones de vacaciones (TM_VACACIONES_LEGAJO /
-- TM_VACACIONES_ASIGNACIONES). SIN reglas de negocio: el cálculo de saldos, incrementos y
-- asignaciones es del dominio. Sin COMMIT (lo hace el llamador).
--
-- Concurrencia optimista por legajo: token = updated_at (TIMESTAMP(6) UTC,
-- YYYY-MM-DD"T"HH24:MI:SS.FF6"Z"). Con fila previa el token es obligatorio; si no coincide,
-- p_conflicto = TRUE y no se escribe.
--
-- Errores:  -20131  forma inválida  -> 400   -20133  falta el token de un legajo existente -> 412
-- =============================================================================
CREATE OR REPLACE PACKAGE PKG_VACACIONES AS

  -- p_resultado: { "saldo", "ultimoIncrementoAplicado", "movimientos": [...], "token" }
  PROCEDURE cargar_legajo (p_legajo IN NUMBER, p_resultado OUT CLOB, p_encontrado OUT BOOLEAN);

  -- p_datos: { saldo, ultimoIncrementoAplicado, movimientos }. p_resultado: { "token": "…" }.
  PROCEDURE guardar_legajo (
    p_legajo         IN NUMBER,
    p_datos          IN CLOB,
    p_esperado_token IN VARCHAR2,
    p_resultado      OUT CLOB,
    p_conflicto      OUT BOOLEAN
  );

  -- Alta o reemplazo de una asignación (por id). p_asignacion lleva id, legajo y vigente.
  PROCEDURE guardar_asignacion (p_asignacion IN CLOB);
  PROCEDURE cargar_asignacion (p_id IN VARCHAR2, p_resultado OUT CLOB, p_encontrado OUT BOOLEAN);

  -- Asignaciones (de un legajo, o todas si p_legajo es NULL) en orden de alta.
  PROCEDURE listar_asignaciones (p_legajo IN NUMBER, p_resultado OUT CLOB);

  -- Revierte una asignación VIGENTE (vigente = 0 + `reversion`). p_resultado NULL si no existe o ya
  -- no estaba vigente; si no, la asignación revertida.
  PROCEDURE revertir_asignacion (p_id IN VARCHAR2, p_reversion IN CLOB, p_resultado OUT CLOB);

END PKG_VACACIONES;
/
SHOW ERRORS
