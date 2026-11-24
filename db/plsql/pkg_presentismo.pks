-- =============================================================================
-- PKG_PRESENTISMO  (spec)  —  estado del período (feature 044, US3)
--
-- Contrato: specs/044-repositorio-oracle/contracts/packages-plsql.md
--
-- SOLO persiste y lee: DML sobre TM_PERIODOS / TM_CORRECCIONES / TM_PAUSAS / TM_JUSTIFICACIONES /
-- TM_INFORMES_CIERRE, JSON y shape guard. SIN reglas de negocio: el dominio ya decidió (período
-- abierto, motivo obligatorio, etc.). "Una vigente por jornada" es INTEGRIDAD (índice único).
-- La transacción es del llamador (este package no hace COMMIT; ROLLBACK solo a su SAVEPOINT).
--
-- Concurrencia optimista del CALENDARIO: token = updated_at (TIMESTAMP(6) UTC, formato
-- YYYY-MM-DD"T"HH24:MI:SS.FF6"Z"). Si la fila ya existe el token es obligatorio; si no coincide con
-- el vigente se devuelve p_conflicto = TRUE y no se escribe nada.
--
-- Errores (RAISE_APPLICATION_ERROR, el SQLERRM lleva un JSON {error, campo, mensaje}):
--   -20101  forma inválida                                         -> 400
--   -20103  falta el token al guardar un calendario que ya existe  -> 412
-- (el conflicto de token NO es excepción: p_conflicto = TRUE; unicidad = ORA-00001 -> 409)
-- =============================================================================
CREATE OR REPLACE PACKAGE PKG_PRESENTISMO AS

  -- Calendario del período. p_encontrado = FALSE si no existe.
  -- p_resultado: { "calendario": {…}, "token": "…" }
  PROCEDURE cargar_calendario (
    p_periodo    IN VARCHAR2,
    p_resultado  OUT CLOB,
    p_encontrado OUT BOOLEAN
  );

  -- Alta o reemplazo del calendario. Sin fila previa inserta (el token se ignora). Con fila previa
  -- exige p_esperado_token (-20103). p_conflicto = TRUE si no coincide (p_resultado NULL).
  -- p_resultado: { "token": "…" } (el token NUEVO).
  PROCEDURE guardar_calendario (
    p_periodo        IN VARCHAR2,
    p_calendario     IN CLOB,
    p_esperado_token IN VARCHAR2,
    p_resultado      OUT CLOB,
    p_conflicto      OUT BOOLEAN
  );

  -- Períodos con calendario, ascendentes: ["202606","202607"].
  PROCEDURE listar_periodos (p_resultado OUT CLOB);

  -- Correcciones: alta (supersede la vigente de la misma jornada), listado y reversión.
  PROCEDURE listar_correcciones (p_periodo IN VARCHAR2, p_legajo IN NUMBER, p_resultado OUT CLOB);
  PROCEDURE guardar_correccion (p_correccion IN CLOB);
  PROCEDURE revertir_correccion (p_periodo IN VARCHAR2, p_legajo IN NUMBER, p_fecha IN VARCHAR2, p_encontrada OUT BOOLEAN);

  -- Pausas: el id viene en el JSON o se genera ('pausa-<legajo>-<fecha>-<seq>'); devuelve el id.
  PROCEDURE listar_pausas (p_periodo IN VARCHAR2, p_legajo IN NUMBER, p_resultado OUT CLOB);
  PROCEDURE guardar_pausa (p_pausa IN CLOB, p_id OUT VARCHAR2);
  PROCEDURE revertir_pausa (p_periodo IN VARCHAR2, p_id IN VARCHAR2, p_encontrada OUT BOOLEAN);

  -- Justificaciones: alta (supersede la vigente), listado y reversión (guarda `reversion`).
  PROCEDURE listar_justificaciones (p_periodo IN VARCHAR2, p_legajo IN NUMBER, p_resultado OUT CLOB);
  PROCEDURE guardar_justificacion (p_justificacion IN CLOB);
  PROCEDURE revertir_justificacion (
    p_periodo     IN VARCHAR2,
    p_legajo      IN NUMBER,
    p_fecha       IN VARCHAR2,
    p_reversion   IN CLOB,
    p_encontrada  OUT BOOLEAN
  );

  -- Informe de cierre: upsert de UN tramo ('Mes' | 'Q1' | 'Q2') y lectura del mapa por tramo.
  PROCEDURE guardar_informe_cierre (p_periodo IN VARCHAR2, p_tramo IN VARCHAR2, p_entrada IN CLOB);
  PROCEDURE cargar_informe_cierre (p_periodo IN VARCHAR2, p_resultado OUT CLOB, p_encontrado OUT BOOLEAN);

END PKG_PRESENTISMO;
/
SHOW ERRORS
