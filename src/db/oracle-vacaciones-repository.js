import { llamarPackage } from './llamar-package.js';
import { ConflictoConcurrenciaError } from './errores.js';
import { tokenDe, guardarToken, registrarErrorDeBase } from './contexto-solicitud.js';

// feature 044 (US3) — Adaptador Oracle de `VacacionesRepository` sobre PKG_VACACIONES. Misma forma
// de datos que el adaptador de archivo (`{ saldo, ultimoIncrementoAplicado, movimientos }` por
// legajo y asignaciones por id). El saldo es dato de LEGAJO, no de período.
//
// CONCURRENCIA OPTIMISTA por legajo: al cargar se anota el token (`updated_at`) en el contexto del
// request; al guardar se envía como esperado. Dos usuarios que ajustan el saldo del mismo legajo a
// la vez: el segundo recibe `ConflictoConcurrenciaError` (409) en vez de pisar el saldo del primero.

const parsear = (texto, defecto) => (texto ? JSON.parse(texto) : defecto);

export function createOracleVacacionesRepository({ pool }) {
  const llamar = (llamada) => pool.ejecutar((conn, driver) => llamarPackage(conn, driver, llamada));
  const claveLegajo = (legajo) => `vacaciones:${Number(legajo)}`;

  return {
    async cargarLegajo(legajo) {
      const { p_resultado: texto, p_encontrado: encontrado } = await llamar({
        procedimiento: 'PKG_VACACIONES.cargar_legajo',
        entradas: { p_legajo: Number(legajo) },
        salidas: { p_resultado: 'clob', p_encontrado: 'boolean' },
      });
      if (!encontrado) {
        guardarToken(claveLegajo(legajo), null); // legajo nuevo: el próximo guardado es un alta
        return { saldo: 0, ultimoIncrementoAplicado: null, movimientos: [] };
      }
      const { token, ...datos } = JSON.parse(texto);
      guardarToken(claveLegajo(legajo), token);
      return datos;
    },

    async guardarLegajo(legajo, datosLegajo) {
      const clave = claveLegajo(legajo);
      const { p_resultado: texto, p_conflicto: conflicto } = await llamar({
        procedimiento: 'PKG_VACACIONES.guardar_legajo',
        entradas: {
          p_legajo: Number(legajo),
          p_datos: {
            clob: JSON.stringify({
              saldo: datosLegajo.saldo,
              ultimoIncrementoAplicado: datosLegajo.ultimoIncrementoAplicado ?? null,
              movimientos: datosLegajo.movimientos ?? [],
            }),
          },
          p_esperado_token: tokenDe(clave),
        },
        salidas: { p_resultado: 'clob', p_conflicto: 'boolean' },
      });
      if (conflicto) {
        const err = new ConflictoConcurrenciaError(`Las vacaciones del legajo ${Number(legajo)} fueron modificadas por otro usuario; recargalas y repetí el cambio`);
        registrarErrorDeBase(err); // el router lo informa como 409 aunque un handler lo envuelva
        throw err;
      }
      guardarToken(clave, JSON.parse(texto).token);
    },

    async guardarAsignacion(asignacion) {
      await llamar({
        procedimiento: 'PKG_VACACIONES.guardar_asignacion',
        entradas: { p_asignacion: { clob: JSON.stringify(asignacion) } },
      });
    },

    async cargarAsignacion(id) {
      const { p_resultado: texto, p_encontrado: encontrado } = await llamar({
        procedimiento: 'PKG_VACACIONES.cargar_asignacion',
        entradas: { p_id: id },
        salidas: { p_resultado: 'clob', p_encontrado: 'boolean' },
      });
      return encontrado ? JSON.parse(texto) : null;
    },

    async listarAsignaciones(legajo) {
      const { p_resultado: texto } = await llamar({
        procedimiento: 'PKG_VACACIONES.listar_asignaciones',
        entradas: { p_legajo: legajo == null ? null : Number(legajo) },
        salidas: { p_resultado: 'clob' },
      });
      return parsear(texto, []);
    },

    async revertirAsignacion(id, { autor, fechaHora }) {
      const { p_resultado: texto } = await llamar({
        procedimiento: 'PKG_VACACIONES.revertir_asignacion',
        entradas: { p_id: id, p_reversion: { clob: JSON.stringify({ autor: autor ?? null, fechaHora }) } },
        salidas: { p_resultado: 'clob' },
      });
      return texto ? JSON.parse(texto) : null;
    },
  };
}
