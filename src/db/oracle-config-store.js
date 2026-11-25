import { llamarPackage } from './llamar-package.js';
import { BaseNoDisponibleError, ConflictoConcurrenciaError } from './errores.js';
import { registrarErrorDeBase } from './contexto-solicitud.js';
import {
  CLAVES_CONFIGURACION,
  ConfiguracionFaltanteError,
  crearObjetosDeDominio,
  parsearDocumento,
} from '../config/config-store-comun.js';

// feature 044 (US4, research.md R6) — ConfigStore sobre PKG_CONFIGURACION (TM_CONFIGURACION).
//
// El dominio y la ACL leen configuración de forma SÍNCRONA; la base es asíncrona. Por eso el store
// guarda un SNAPSHOT en memoria por clave y lo refresca:
//   (a) al inicio de cada request web (`refrescar()`: un SELECT liviano de los 5 tokens; solo se
//       relee el documento cuya clave cambió),
//   (b) tras cada guardado propio.
// Un guardado hecho por otro proceso se ve en el request siguiente.
//
// Base caída: `refrescar()` lanza `BaseNoDisponibleError` (→ 503) y el snapshot queda INVALIDADO
// hasta el próximo refresco exitoso; ningún getter sirve configuración vieja (R14).

const sinDatos = () => new BaseNoDisponibleError('conexion');

export function createOracleConfigStore({ pool }) {
  const llamar = (llamada) => pool.ejecutar((conn, driver) => llamarPackage(conn, driver, llamada));

  // clave → { token, valor, parseado } | { token, valor, error }
  const snapshot = new Map();
  let vigente = false;

  function actual(clave) {
    if (!vigente) throw sinDatos();
    const entrada = snapshot.get(clave);
    if (!entrada) {
      if (clave === 'roles' || clave === 'servicio') return parsearDocumento(clave, null); // defaults
      throw new ConfiguracionFaltanteError(clave);
    }
    if (entrada.error) throw entrada.error;
    return entrada.parseado;
  }

  function anotar(clave, token, valor) {
    try {
      snapshot.set(clave, { token, valor, parseado: parsearDocumento(clave, valor) });
    } catch (error) {
      // Documento guardado inválido (no debería pasar: se valida antes de guardar). Se informa al
      // usarlo, sin romper el resto de la configuración.
      snapshot.set(clave, { token, valor, error });
    }
  }

  async function leerDocumento(clave) {
    const { p_resultado: texto, p_encontrado: encontrado } = await llamar({
      procedimiento: 'PKG_CONFIGURACION.obtener',
      entradas: { p_clave: clave },
      salidas: { p_resultado: 'clob', p_encontrado: 'boolean' },
    });
    return encontrado ? JSON.parse(texto) : null;
  }

  async function refrescar() {
    try {
      const { p_resultado: texto } = await llamar({
        procedimiento: 'PKG_CONFIGURACION.tokens',
        salidas: { p_resultado: 'clob' },
      });
      const tokens = texto ? JSON.parse(texto) : {};
      for (const clave of CLAVES_CONFIGURACION) {
        const token = tokens[clave] ?? null;
        if (token === null) {
          snapshot.delete(clave);
          continue;
        }
        if (snapshot.get(clave)?.token === token) continue;
        // eslint-disable-next-line no-await-in-loop
        const doc = await leerDocumento(clave);
        if (doc === null) snapshot.delete(clave);
        else anotar(clave, doc.token, doc.valor);
      }
      vigente = true;
    } catch (err) {
      vigente = false;
      throw err;
    }
  }

  return {
    ...crearObjetosDeDominio(actual),

    get modoResumenPeriodo() {
      return actual('servicio').resumenPeriodo;
    },

    refrescar,

    async obtener(clave) {
      if (!CLAVES_CONFIGURACION.includes(clave)) throw new Error(`clave de configuración desconocida "${clave}"`);
      const doc = await leerDocumento(clave);
      if (doc === null) {
        snapshot.delete(clave);
        return { valor: null, token: null };
      }
      anotar(clave, doc.token, doc.valor);
      return { valor: doc.valor, token: doc.token };
    },

    async guardar(clave, valor, token, usuario = null) {
      const { p_resultado: texto, p_conflicto: conflicto } = await llamar({
        procedimiento: 'PKG_CONFIGURACION.guardar',
        entradas: {
          p_clave: clave,
          p_valor: { clob: JSON.stringify(valor) },
          p_esperado_token: token ?? null,
          p_usuario: usuario ?? null,
        },
        salidas: { p_resultado: 'clob', p_conflicto: 'boolean' },
      });
      if (conflicto) {
        const err = new ConflictoConcurrenciaError('Otro usuario modificó esta configuración. Recargala y repetí el cambio.');
        registrarErrorDeBase(err);
        throw err;
      }
      const nuevo = JSON.parse(texto).token;
      anotar(clave, nuevo, valor);
      return { token: nuevo };
    },
  };
}
