-- =============================================================================
-- PKG_PADRON  (spec)  —  snapshot del padrón por período (feature 044, US3)
--
-- Contrato: specs/044-repositorio-oracle/contracts/packages-plsql.md
--
-- SOLO persiste y lee la copia local del padrón (TM_PADRON_PERIODO / TM_PADRON). El padrón de RRHH
-- es OTRA fuente, de solo lectura y con otras credenciales: nada de este package lo toca. La decisión
-- de no sobrescribir con un padrón vacío es del llamador (padron-sync). Sin COMMIT (lo hace el
-- llamador); ROLLBACK solo a su SAVEPOINT.
--
-- Errores:  -20121  forma inválida  -> 400   (duplicado de legajo = ORA-00001 -> 409)
-- =============================================================================
CREATE OR REPLACE PACKAGE PKG_PADRON AS

  -- Reemplaza TODO el snapshot del período (borra e inserta, todo o nada).
  -- p_empleados: [ { legajo, categoria, nombre, fechaIngreso } ] (legajos únicos).
  -- p_resultado: { "generadoEn": "…", "cantidad": n }.
  PROCEDURE reemplazar_snapshot (
    p_periodo    IN VARCHAR2,
    p_vista      IN VARCHAR2,
    p_empleados  IN CLOB,
    p_resultado  OUT CLOB
  );

  -- Snapshot del período. p_encontrado = FALSE si no existe.
  -- p_resultado: { "generadoEn": "…", "vista": "…", "empleados": [ { legajo, categoria, nombre, fechaIngreso } ] }
  PROCEDURE obtener_snapshot (
    p_periodo    IN VARCHAR2,
    p_resultado  OUT CLOB,
    p_encontrado OUT BOOLEAN
  );

END PKG_PADRON;
/
SHOW ERRORS
