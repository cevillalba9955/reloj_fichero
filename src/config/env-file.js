import { readFileSync, existsSync, writeFileSync, renameSync } from 'node:fs';
import { CAMPOS_SERVICIO } from './parametros-servicio.js';

// feature 014 (contracts/env-config.schema.md) — Lectura/escritura de los
// parámetros de `.env` editables desde la página de Configuración. Preserva
// comentarios y cualquier otra clave del archivo (RRHH_ORACLE_*, rutas de
// archivos/directorios — fuera de alcance, FR-014), y solo gestiona las
// claves de `CAMPOS`. Escritura atómica (archivo temporal + rename) para no
// dejar el `.env` a medio escribir ante un fallo de disco (FR-015).

function fail(campo, msg) {
  const err = new Error(`env-file: "${campo}": ${msg}`);
  err.campo = campo;
  throw err;
}

function parseBooleano(valor) {
  return valor === true || valor === 'true' || valor === '1';
}

// feature 044 (US4, T065): la validación de cada parámetro vive en `parametros-servicio.js` (puro,
// compartido con el ConfigStore y el arranque del servicio). Acá solo se mapea campo camelCase ↔
// clave del `.env` y se parsea el texto crudo. `FICHADAS_CONTROL_PORT` sigue siendo del entorno
// (excepción de arranque, FR-004) y ya no se edita desde la página.
function validarConCampo(campo, clave) {
  return (v) => {
    try {
      CAMPOS_SERVICIO[campo].validar(v);
    } catch (err) {
      fail(clave, err.message.replace(/^"[^"]*":\s*/, ''));
    }
  };
}

const numeroO = (campo) => (raw) => (raw !== undefined ? Number(raw) : CAMPOS_SERVICIO[campo].default);

const PARSEAR_POR_CAMPO = {
  host: (raw) => raw ?? '',
  port: numeroO('port'),
  timeoutMs: numeroO('timeoutMs'),
  tickIntervalMs: numeroO('tickIntervalMs'),
  statusIntervalMs: numeroO('statusIntervalMs'),
  entradaHora: (raw) => raw ?? CAMPOS_SERVICIO.entradaHora.default,
  entradaDuracion: numeroO('entradaDuracion'),
  fullHandshake: (raw) => parseBooleano(raw ?? false),
  resumenPeriodo: (raw) => (raw ? raw.toUpperCase() : CAMPOS_SERVICIO.resumenPeriodo.default),
};

// Cada clave del `.env`: `default`, `parsear` (string crudo → valor tipado) y `validar` (valor
// tipado recibido → lanza si es inválido; nunca se escribe si alguna validación falla, FR-004).
const CAMPOS = {
  ...Object.fromEntries(Object.entries(CAMPOS_SERVICIO).map(([campo, def]) => [
    def.variableLegada,
    { default: def.default, parsear: PARSEAR_POR_CAMPO[campo], validar: validarConCampo(campo, def.variableLegada) },
  ])),
  FICHADAS_CONTROL_PORT: {
    default: null,
    parsear: (raw) => (raw !== undefined && raw !== '' ? Number(raw) : null),
    validar: (v) => {
      if (v === null || v === undefined) return;
      const n = Number(v);
      if (!Number.isInteger(n)) fail('FICHADAS_CONTROL_PORT', `debe ser un entero (recibido "${v}")`);
      if (n < 1 || n > 65535) fail('FICHADAS_CONTROL_PORT', `debe estar entre 1 y 65535 (recibido ${n})`);
    },
  },
};

function formatearValor(campo, valor) {
  if (campo === 'FICHADAS_FULL_HANDSHAKE') return valor ? 'true' : 'false';
  if (campo === 'FICHADAS_CONTROL_PORT' && (valor === null || valor === undefined)) return '';
  return String(valor);
}

// Mapa clave → { indice, valorCrudo } de la última línea activa (no
// comentada) `CLAVE=valor` de cada clave (si el archivo repite una clave,
// Node se queda con la última al cargar `--env-file-if-exists`).
function leerClavesActivas(lineas) {
  const claves = new Map();
  lineas.forEach((linea, indice) => {
    const m = /^([A-Za-z_][A-Za-z0-9_]*)=(.*)$/.exec(linea);
    if (!m) return;
    claves.set(m[1], { indice, valorCrudo: m[2] });
  });
  return claves;
}

// Lee del `.env` los valores actuales de todas las claves gestionadas, con
// sus defaults si faltan. Archivo inexistente = todos los defaults.
export function leerParametrosEditables(rutaEnv) {
  const contenido = existsSync(rutaEnv) ? readFileSync(rutaEnv, 'utf8') : '';
  const claves = leerClavesActivas(contenido.split(/\r?\n/));
  const resultado = {};
  for (const [campo, def] of Object.entries(CAMPOS)) {
    resultado[campo] = def.parsear(claves.get(campo)?.valorCrudo);
  }
  return resultado;
}

// Valida y escribe `cambios` (subconjunto parcial de las claves gestionadas)
// en el `.env`, preservando el resto del archivo (comentarios, otras
// claves). Si algún campo de `cambios` es inválido, NO escribe nada (rechazo
// atómico) y lanza el error correspondiente (`err.campo` identifica cuál).
export function escribirParametrosEditables(rutaEnv, cambios) {
  for (const [campo, valor] of Object.entries(cambios)) {
    const def = CAMPOS[campo];
    if (!def) fail(campo, 'no es un parámetro editable desde la página de Configuración');
    def.validar(valor);
  }

  const contenido = existsSync(rutaEnv) ? readFileSync(rutaEnv, 'utf8') : '';
  const lineas = contenido === '' ? [] : contenido.split(/\r?\n/);
  const claves = leerClavesActivas(lineas);

  for (const [campo, valor] of Object.entries(cambios)) {
    const linea = `${campo}=${formatearValor(campo, valor)}`;
    const activa = claves.get(campo);
    if (activa) {
      lineas[activa.indice] = linea;
    } else {
      lineas.push(linea);
    }
  }

  const salida = lineas.length > 0 ? `${lineas.join('\n')}\n` : '';
  const rutaTmp = `${rutaEnv}.tmp-${process.pid}-${Date.now()}`;
  writeFileSync(rutaTmp, salida, 'utf8');
  renameSync(rutaTmp, rutaEnv);
}
