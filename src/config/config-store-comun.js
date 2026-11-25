import { parseCategoriasConfig } from '../presentismo/config/categorias-config.js';
import { parseMotivosAusenciaConfig } from '../presentismo/config/motivos-ausencia-config.js';
import { parseVacacionesConfig } from '../presentismo/config/vacaciones-config.js';
import { parseRolesConfig } from './roles-config.js';
import { normalizarParametros } from './parametros-servicio.js';

// feature 044 (US4, research.md R6) — Piezas comunes de los ConfigStore (archivo y Oracle).
//
// Un ConfigStore expone:
//   refrescar()                          → Promise<void>  (al inicio de cada request web)
//   categoriasConfig, motivosAusenciaConfig, vacacionesConfig, rolesConfig
//                                        → los MISMOS objetos síncronos que consumen el dominio y la ACL
//   modoResumenPeriodo                   → 'MENSUAL' | 'QUINCENAL'
//   obtener(clave)                       → Promise<{ valor, token }>  (valor = documento crudo, o null)
//   guardar(clave, valor, token, usuario)→ Promise<{ token }>  (TokenRequeridoError / ConflictoConcurrenciaError)

export const CLAVES_CONFIGURACION = Object.freeze(['categorias', 'motivos-ausencia', 'vacaciones', 'roles', 'servicio']);

export class ConfiguracionFaltanteError extends Error {
  constructor(clave) {
    super(
      `Falta la configuración "${clave}" en la base de datos. Cargala con la migración de archivos `
      + 'o con la configuración inicial (npm run db:sembrar).',
    );
    this.name = 'ConfiguracionFaltanteError';
    this.clave = clave;
  }
}

/** Documento crudo → objeto parseado de la clave (lanza si el documento es inválido). */
export function parsearDocumento(clave, valor) {
  switch (clave) {
    case 'categorias': return parseCategoriasConfig(valor);
    case 'motivos-ausencia': return parseMotivosAusenciaConfig(valor);
    case 'vacaciones': return parseVacacionesConfig(valor);
    case 'roles': return parseRolesConfig(valor ?? {});
    case 'servicio': return normalizarParametros(valor);
    default: throw new Error(`clave de configuración desconocida "${clave}"`);
  }
}

/**
 * Arma los objetos síncronos que consume el dominio a partir de `actual(clave)`, que devuelve la
 * configuración PARSEADA vigente de esa clave (o lanza si no está disponible). Cada acceso consulta
 * `actual`, así un refresco del store se ve en el acceso siguiente.
 *
 * `esquemaSemanal` es una VISTA (has + iteración) y no un Set fijo: el servicio la captura al
 * construirse, cuando el store todavía puede no haberse cargado.
 */
export function crearObjetosDeDominio(actual) {
  const esquema = () => actual('categorias').esquemaSemanal;
  const esquemaSemanal = {
    has: (dia) => esquema().has(dia),
    get size() {
      return esquema().size;
    },
    [Symbol.iterator]: () => esquema()[Symbol.iterator](),
  };
  return {
    categoriasConfig: {
      esquemaSemanal,
      get modalidades() {
        return actual('categorias').modalidades;
      },
      get categorias() {
        return actual('categorias').categorias;
      },
      resolverModalidadPorCategoria: (codigo) => actual('categorias').resolverModalidadPorCategoria(codigo),
    },
    motivosAusenciaConfig: {
      listarActivos: () => actual('motivos-ausencia').listarActivos(),
      resolverMotivoActivo: (id) => actual('motivos-ausencia').resolverMotivoActivo(id),
    },
    vacacionesConfig: {
      get incrementoAnual() {
        return actual('vacaciones').incrementoAnual;
      },
      get escalaAntiguedad() {
        return actual('vacaciones').escalaAntiguedad;
      },
    },
    rolesConfig: {
      get rolPorDefecto() {
        return actual('roles').rolPorDefecto;
      },
      mapear: (rolOrigen) => actual('roles').mapear(rolOrigen),
    },
  };
}
