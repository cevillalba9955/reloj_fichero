-- =============================================================================
-- PKG_MIGRACION  (spec)  —  importación única de los archivos JSON (feature 044, US2)
--
-- Contrato: specs/044-repositorio-oracle/contracts/packages-plsql.md (§PKG_MIGRACION)
--
-- SOLO persistencia: copia filas TAL CUAL vienen de los archivos (incluido `vigente` y todo el
-- objeto en `datos`), sin reglas de negocio. Lo usa únicamente scripts/migrar-archivos-a-oracle.js
-- (vía src/db/migracion-archivos.js). Sin COMMIT (lo hace el llamador).
--
-- Errores:  -20151  forma inválida -> el período se informa como omitido y la corrida sigue.
-- Una fila repetida (dos correcciones vigentes del mismo día, una fichada con raw_hex repetido
-- dentro del archivo, etc.) llega como ORA-00001: el período entero vuelve atrás (SAVEPOINT).
-- =============================================================================
CREATE OR REPLACE PACKAGE PKG_MIGRACION AS

  -- Importa un período completo en una sola unidad (todo o nada), SOLO si no existe todavía.
  -- p_estado: { calendario?, correcciones[], pausas[], justificaciones[], informe?: {Mes|Q1|Q2: …},
  --             padron?: {generadoEn, vista, empleados[]}, fichadas[] }
  -- "Existe" = TM_PERIODOS tiene el período (o, si el archivo no trae calendario, TM_PADRON_PERIODO).
  -- p_resultado: { "existia": true } o
  --              { "existia": false, "calendario": 0|1, "correcciones": n, "pausas": n,
  --                "justificaciones": n, "informes": n, "padron": n, "fichadas": n }
  PROCEDURE importar_periodo (p_periodo IN VARCHAR2, p_estado IN CLOB, p_resultado OUT CLOB);

  -- Deja constancia de una corrida (ensayo o aplicar) en TM_MIGRACION_ARCHIVOS.
  PROCEDURE registrar_corrida (p_modo IN VARCHAR2, p_origen IN VARCHAR2, p_informe IN CLOB);

  -- Cantidad de filas por tipo en la base (para el informe archivos vs. base y verificar-migracion).
  -- p_resultado: { "periodos", "correcciones", "pausas", "justificaciones", "informes", "padrones",
  --                "empleadosPadron", "fichadas", "vacacionesLegajos", "vacacionesAsignaciones",
  --                "configuracion" }
  PROCEDURE contar (p_resultado OUT CLOB);

END PKG_MIGRACION;
/
SHOW ERRORS
