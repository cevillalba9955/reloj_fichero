-- =============================================================================
-- PKG_CONFIGURACION  (spec)  —  configuración funcional y parámetros del servicio (feature 044, US4)
--
-- Contrato: specs/044-repositorio-oracle/contracts/packages-plsql.md
--
-- SOLO persiste y lee documentos JSON de TM_CONFIGURACION. SIN reglas de negocio: el documento ya
-- llega validado por JS (parse*Config / parametros-servicio.js). Sin COMMIT (lo hace el llamador).
--
-- Concurrencia optimista por clave: token = updated_at (TIMESTAMP(6) UTC,
-- YYYY-MM-DD"T"HH24:MI:SS.FF6"Z"). Clave nueva: alta sin token. Clave existente: token obligatorio
-- (-20143); si no coincide, p_conflicto = TRUE y no se escribe.
--
-- Errores:  -20141  forma inválida  -> 400   -20143  falta el token de una clave existente -> 412
-- =============================================================================
CREATE OR REPLACE PACKAGE PKG_CONFIGURACION AS

  -- p_resultado: { "valor": {…}, "token": "…" }
  PROCEDURE obtener (p_clave IN VARCHAR2, p_resultado OUT CLOB, p_encontrado OUT BOOLEAN);

  -- p_valor: el documento (objeto JSON). p_resultado: { "token": "…" } (NULL si hubo conflicto).
  PROCEDURE guardar (
    p_clave          IN VARCHAR2,
    p_valor          IN CLOB,
    p_esperado_token IN VARCHAR2,
    p_usuario        IN VARCHAR2,
    p_resultado      OUT CLOB,
    p_conflicto      OUT BOOLEAN
  );

  -- p_resultado: { "categorias": "<token>", "motivos-ausencia": "<token>", … } (solo las claves que
  -- existen). Refresco barato del ConfigStore en cada request (research.md R6).
  PROCEDURE tokens (p_resultado OUT CLOB);

END PKG_CONFIGURACION;
/
SHOW ERRORS
