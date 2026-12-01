import { parseHoraMinuto } from '../presentismo/domain/tiempo.js';

// feature 044 (US4, research.md R7) — Parámetros editables del servicio de fichadas: el documento
// `servicio` de TM_CONFIGURACION (antes, claves FICHADAS_*/PRESENTISMO_RESUMEN_PERIODO del `.env`).
// Módulo PURO (sin I/O): defaults, validación y precedencia. Lo usan la página Configuración (vía
// el ConfigStore), el arranque del servicio (`consulta-programada.js`) y la migración de archivos
// (para leer los parámetros de un `.env` viejo).
//
// `controlPort` NO está acá: es un puerto de proceso (excepción de arranque, FR-004) y queda en el
// entorno (FICHADAS_CONTROL_PORT).

export class ParametroServicioInvalidoError extends Error {
  constructor(campo, mensaje) {
    super(`"${campo}": ${mensaje}`);
    this.name = 'ParametroServicioInvalidoError';
    this.campo = campo;
  }
}

function fail(campo, msg) {
  throw new ParametroServicioInvalidoError(campo, msg);
}

function validarEntero(campo, valor, { min = -Infinity, max = Infinity } = {}) {
  const n = Number(valor);
  if (typeof valor === 'boolean' || valor === null || valor === '' || !Number.isInteger(n)) {
    fail(campo, `debe ser un entero (recibido "${valor}")`);
  }
  if (n < min || n > max) fail(campo, `debe estar entre ${min} y ${max} (recibido ${n})`);
}

const RESUMEN_PERIODO_VALORES = new Set(['MENSUAL', 'QUINCENAL']);

// Cada campo: `default`, `variableLegada` (la variable de entorno que lo fijaba antes; se usa para
// avisar si sigue definida y difiere, y para migrar un `.env` viejo) y `validar` (lanza si es inválido).
export const CAMPOS_SERVICIO = Object.freeze({
  host: {
    default: '',
    variableLegada: 'FICHADAS_HOST',
    validar: (v) => {
      if (typeof v !== 'string' || v.trim() === '') fail('host', 'no puede estar vacío');
    },
  },
  port: {
    default: 5005,
    variableLegada: 'FICHADAS_PORT',
    validar: (v) => validarEntero('port', v, { min: 1, max: 65535 }),
  },
  timeoutMs: {
    default: 5000,
    variableLegada: 'FICHADAS_TIMEOUT_MS',
    validar: (v) => validarEntero('timeoutMs', v, { min: 1 }),
  },
  tickIntervalMs: {
    default: 5 * 60 * 1000,
    variableLegada: 'FICHADAS_TICK_INTERVAL_MS',
    validar: (v) => validarEntero('tickIntervalMs', v, { min: 1 }),
  },
  statusIntervalMs: {
    default: 60 * 1000,
    variableLegada: 'FICHADAS_STATUS_INTERVAL_MS',
    validar: (v) => validarEntero('statusIntervalMs', v, { min: 1 }),
  },
  entradaHora: {
    default: '07:00',
    variableLegada: 'FICHADAS_ENTRADA_HORA',
    validar: (v) => {
      try {
        parseHoraMinuto(v);
      } catch {
        fail('entradaHora', `formato inválido "${v}" (se espera HH:MM)`);
      }
    },
  },
  entradaDuracion: {
    default: 30,
    variableLegada: 'FICHADAS_ENTRADA_DURACION',
    validar: (v) => validarEntero('entradaDuracion', v, { min: 0 }),
  },
  fullHandshake: {
    default: false,
    variableLegada: 'FICHADAS_FULL_HANDSHAKE',
    validar: (v) => {
      if (typeof v !== 'boolean') fail('fullHandshake', 'debe ser booleano');
    },
  },
  resumenPeriodo: {
    default: 'MENSUAL',
    variableLegada: 'PRESENTISMO_RESUMEN_PERIODO',
    validar: (v) => {
      if (!RESUMEN_PERIODO_VALORES.has(v)) fail('resumenPeriodo', `debe ser MENSUAL o QUINCENAL (recibido "${v}")`);
    },
  },
});

export const NOMBRES_CAMPOS_SERVICIO = Object.freeze(Object.keys(CAMPOS_SERVICIO));

/** Documento con todos los campos en su default. */
export function parametrosPorDefecto() {
  return Object.fromEntries(NOMBRES_CAMPOS_SERVICIO.map((c) => [c, CAMPOS_SERVICIO[c].default]));
}

/** Documento guardado (posiblemente parcial o `null`) completado con los defaults. Ignora claves desconocidas. */
export function normalizarParametros(guardado) {
  const base = parametrosPorDefecto();
  if (!guardado || typeof guardado !== 'object') return base;
  for (const campo of NOMBRES_CAMPOS_SERVICIO) {
    if (guardado[campo] !== undefined && guardado[campo] !== null) base[campo] = guardado[campo];
  }
  return base;
}

/**
 * Valida un cambio parcial (`{ campo: valor }`). Un campo desconocido (incluido `controlPort`) o un
 * valor inválido lanza `ParametroServicioInvalidoError` sin aplicar nada (rechazo atómico).
 */
export function validarCambiosServicio(cambios) {
  if (!cambios || typeof cambios !== 'object' || Array.isArray(cambios)) {
    throw new ParametroServicioInvalidoError('(cuerpo)', 'se espera un objeto con los parámetros a cambiar');
  }
  for (const [campo, valor] of Object.entries(cambios)) {
    const def = CAMPOS_SERVICIO[campo];
    if (!def) fail(campo, 'campo desconocido');
    def.validar(valor);
  }
}

/** Aplica un cambio parcial ya validado sobre el documento vigente y devuelve el documento nuevo completo. */
export function aplicarCambiosServicio(actual, cambios) {
  validarCambiosServicio(cambios);
  return { ...normalizarParametros(actual), ...cambios };
}

function valorDesdeTexto(campo, texto) {
  const def = CAMPOS_SERVICIO[campo];
  if (typeof def.default === 'number') return Number(texto);
  if (typeof def.default === 'boolean') return texto === 'true' || texto === '1';
  if (campo === 'resumenPeriodo') return texto.toUpperCase();
  return texto;
}

/**
 * Parámetros efectivos del servicio con precedencia **argumento CLI > base > default** (R7). Las
 * variables legadas (`FICHADAS_*`) ya no se usan; si siguen definidas y difieren del valor efectivo
 * se devuelve un aviso por cada una.
 *
 * @param {object} p
 * @param {object} [p.cli]   valores pasados por argumento (camelCase; `undefined` = no se pasó)
 * @param {object|null} [p.base]  documento `servicio` de la base (`null` si no existe)
 * @param {object} [p.env]   entorno (solo para los avisos)
 * @returns {{ parametros: object, avisos: string[] }}
 */
export function resolverParametrosServicio({ cli = {}, base = null, env = {} } = {}) {
  const deBase = normalizarParametros(base);
  const parametros = {};
  const avisos = [];
  for (const campo of NOMBRES_CAMPOS_SERVICIO) {
    const { variableLegada } = CAMPOS_SERVICIO[campo];
    const efectivo = cli[campo] !== undefined ? cli[campo] : deBase[campo];
    parametros[campo] = efectivo;
    const legado = env[variableLegada];
    if (legado !== undefined && legado !== '' && valorDesdeTexto(campo, legado) !== efectivo) {
      avisos.push(
        `${variableLegada}=${legado} del entorno ya no se usa: rige ${JSON.stringify(efectivo)} `
        + `(${cli[campo] !== undefined ? 'argumento' : 'configuración guardada en la base'}). `
        + 'Quitá la variable del .env y editá el valor desde la página Configuración.',
      );
    }
  }
  return { parametros, avisos };
}

/**
 * Parámetros a partir de variables legadas (`{ FICHADAS_HOST: '…', … }`, p. ej. un `.env` viejo):
 * cada campo toma su variable si está definida y no vacía, o su default. Sin validar (la migración
 * guarda lo que había).
 */
export function parametrosDesdeVariables(variables = {}) {
  const resultado = parametrosPorDefecto();
  for (const campo of NOMBRES_CAMPOS_SERVICIO) {
    const texto = variables[CAMPOS_SERVICIO[campo].variableLegada];
    if (texto !== undefined && texto !== '') resultado[campo] = valorDesdeTexto(campo, texto);
  }
  return resultado;
}

/** Variable de entorno legada de cada campo. */
export function variableLegadaDe(campo) {
  return CAMPOS_SERVICIO[campo]?.variableLegada ?? null;
}
