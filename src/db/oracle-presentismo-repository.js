import { llamarPackage } from './llamar-package.js';
import { ConflictoConcurrenciaError, FormaInvalidaError } from './errores.js';
import { tokenDe, guardarToken, registrarErrorDeBase } from './contexto-solicitud.js';

// feature 044 (US3, contracts/repositorios-js.md) — Adaptador Oracle de `PresentismoRepository`
// (src/presentismo/ports/index.js), sobre PKG_PRESENTISMO. Constitución, Principio II: todo SQL o
// llamada a package vive en `src/db/`. El dominio y el servicio NO cambian: mismos 14 métodos,
// mismas formas de objeto y mismos mensajes de error que el adaptador de archivo.
//
// CONCURRENCIA OPTIMISTA del calendario: al cargarlo se anota su token (`updated_at`) en el
// contexto del request (src/db/contexto-solicitud.js); al guardarlo se envía como token esperado.
// Si otro usuario/proceso lo modificó entre medio, el package responde conflicto y acá se lanza
// `ConflictoConcurrenciaError` (HTTP 409) sin pisar el cambio ajeno. El token se transporta por
// contexto y no por el objeto porque el dominio reconstruye los calendarios (`{...cal}`,
// `generarCalendario`) y un campo del objeto se perdería.
//
// Correcciones, pausas y justificaciones solo agregan o marcan "no vigente": la supersesión de la
// vigente anterior es atómica dentro del package (índice único como integridad).

const PERIODO = /^\d{4}(0[1-9]|1[0-2])$/;

function exigirPeriodo(periodo) {
  if (typeof periodo !== 'string' || !PERIODO.test(periodo)) {
    throw new FormaInvalidaError(`Período inválido "${periodo}" (se espera YYYYMM)`, 'periodo');
  }
}

const motivoValido = (motivo) => typeof motivo === 'string' && motivo.trim().length > 0;
const parsear = (texto, defecto) => (texto ? JSON.parse(texto) : defecto);
const legajoOpcional = (legajo) => (legajo == null ? null : Number(legajo));

export function createOraclePresentismoRepository({ pool }) {
  const llamar = (llamada) => pool.ejecutar((conn, driver) => llamarPackage(conn, driver, llamada));
  const claveCalendario = (periodo) => `calendario:${periodo}`;

  function lanzarConflicto(mensaje) {
    const err = new ConflictoConcurrenciaError(mensaje);
    registrarErrorDeBase(err); // el router lo informa como 409 aunque un handler lo envuelva
    throw err;
  }

  async function listar(procedimiento, periodo, legajo) {
    exigirPeriodo(periodo);
    const { p_resultado: texto } = await llamar({
      procedimiento,
      entradas: { p_periodo: periodo, p_legajo: legajoOpcional(legajo) },
      salidas: { p_resultado: 'clob' },
    });
    return parsear(texto, []);
  }

  return {
    // --- Calendario ---------------------------------------------------------
    async cargarCalendario(periodo) {
      exigirPeriodo(periodo);
      const { p_resultado: texto, p_encontrado: encontrado } = await llamar({
        procedimiento: 'PKG_PRESENTISMO.cargar_calendario',
        entradas: { p_periodo: periodo },
        salidas: { p_resultado: 'clob', p_encontrado: 'boolean' },
      });
      if (!encontrado) {
        guardarToken(claveCalendario(periodo), null); // calendario nuevo: el próximo guardado es un alta
        return null;
      }
      const { calendario, token } = JSON.parse(texto);
      guardarToken(claveCalendario(periodo), token);
      return calendario;
    },

    async guardarCalendario(calendario) {
      const periodo = calendario?.periodo;
      exigirPeriodo(periodo);
      const clave = claveCalendario(periodo);
      const { p_resultado: texto, p_conflicto: conflicto } = await llamar({
        procedimiento: 'PKG_PRESENTISMO.guardar_calendario',
        entradas: {
          p_periodo: periodo,
          p_calendario: { clob: JSON.stringify(calendario) },
          p_esperado_token: tokenDe(clave),
        },
        salidas: { p_resultado: 'clob', p_conflicto: 'boolean' },
      });
      if (conflicto) {
        lanzarConflicto(`El calendario ${periodo} fue modificado por otro usuario; recargalo y repetí el cambio`);
      }
      guardarToken(clave, JSON.parse(texto).token);
    },

    async listarPeriodos() {
      const { p_resultado: texto } = await llamar({
        procedimiento: 'PKG_PRESENTISMO.listar_periodos',
        salidas: { p_resultado: 'clob' },
      });
      return parsear(texto, []);
    },

    // --- Correcciones -------------------------------------------------------
    listarCorrecciones: (periodo, legajo) => listar('PKG_PRESENTISMO.listar_correcciones', periodo, legajo),

    async guardarCorreccion(correccion) {
      // Defensa en profundidad (FR-027), igual que `presentismo-repo-ops`: antes de ir a la base.
      if (!motivoValido(correccion?.motivo)) {
        throw new Error('presentismo-repo: la corrección requiere un motivo no vacío (FR-027)');
      }
      exigirPeriodo(correccion.periodo);
      await llamar({
        procedimiento: 'PKG_PRESENTISMO.guardar_correccion',
        entradas: { p_correccion: { clob: JSON.stringify({ ...correccion, vigente: true }) } },
      });
    },

    async revertirCorreccion(periodo, legajo, fecha) {
      exigirPeriodo(periodo);
      await llamar({
        procedimiento: 'PKG_PRESENTISMO.revertir_correccion',
        entradas: { p_periodo: periodo, p_legajo: Number(legajo), p_fecha: fecha },
        salidas: { p_encontrada: 'boolean' },
      });
    },

    // --- Pausas -------------------------------------------------------------
    listarPausas: (periodo, legajo) => listar('PKG_PRESENTISMO.listar_pausas', periodo, legajo),

    async guardarPausa(pausa) {
      if (!motivoValido(pausa?.motivo)) {
        throw new Error('presentismo-repo: la pausa requiere un motivo no vacío (FR-040)');
      }
      exigirPeriodo(pausa.periodo);
      const { p_id: id } = await llamar({
        procedimiento: 'PKG_PRESENTISMO.guardar_pausa',
        entradas: { p_pausa: { clob: JSON.stringify({ ...pausa, vigente: true }) } },
        salidas: { p_id: 'string' },
      });
      return id;
    },

    async revertirPausa(periodo, id) {
      exigirPeriodo(periodo);
      await llamar({
        procedimiento: 'PKG_PRESENTISMO.revertir_pausa',
        entradas: { p_periodo: periodo, p_id: id },
        salidas: { p_encontrada: 'boolean' },
      });
    },

    // --- Justificaciones ----------------------------------------------------
    listarJustificaciones: (periodo, legajo) => listar('PKG_PRESENTISMO.listar_justificaciones', periodo, legajo),

    async guardarJustificacion(justificacion) {
      if (typeof justificacion?.motivoId !== 'string' || justificacion.motivoId.trim() === '') {
        throw new Error('presentismo-repo: la justificación requiere motivoId (FR-003)');
      }
      exigirPeriodo(justificacion.periodo);
      await llamar({
        procedimiento: 'PKG_PRESENTISMO.guardar_justificacion',
        entradas: { p_justificacion: { clob: JSON.stringify({ ...justificacion, vigente: true }) } },
      });
    },

    async revertirJustificacion(periodo, legajo, fecha, { autor = null, fechaHora = null } = {}) {
      exigirPeriodo(periodo);
      const { p_encontrada: encontrada } = await llamar({
        procedimiento: 'PKG_PRESENTISMO.revertir_justificacion',
        entradas: {
          p_periodo: periodo,
          p_legajo: Number(legajo),
          p_fecha: fecha,
          p_reversion: { clob: JSON.stringify({ autor, fechaHora: fechaHora ?? new Date().toISOString() }) },
        },
        salidas: { p_encontrada: 'boolean' },
      });
      return encontrada;
    },

    // --- Informe de cierre (018) --------------------------------------------
    async guardarInformeCierre(periodo, tramo, entrada) {
      exigirPeriodo(periodo);
      await llamar({
        procedimiento: 'PKG_PRESENTISMO.guardar_informe_cierre',
        entradas: { p_periodo: periodo, p_tramo: tramo, p_entrada: { clob: JSON.stringify(entrada) } },
      });
    },

    async cargarInformeCierre(periodo) {
      exigirPeriodo(periodo);
      const { p_resultado: texto, p_encontrado: encontrado } = await llamar({
        procedimiento: 'PKG_PRESENTISMO.cargar_informe_cierre',
        entradas: { p_periodo: periodo },
        salidas: { p_resultado: 'clob', p_encontrado: 'boolean' },
      });
      return encontrado ? JSON.parse(texto) : null;
    },
  };
}
