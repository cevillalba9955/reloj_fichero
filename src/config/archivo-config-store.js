import { createHash } from 'node:crypto';
import { existsSync, readFileSync, renameSync, statSync, writeFileSync } from 'node:fs';
import { ConflictoConcurrenciaError, TokenRequeridoError } from '../db/errores.js';
import { leerParametrosEditables, escribirParametrosEditables } from './env-file.js';
import { NOMBRES_CAMPOS_SERVICIO, variableLegadaDe } from './parametros-servicio.js';
import { CLAVES_CONFIGURACION, crearObjetosDeDominio, parsearDocumento } from './config-store-comun.js';

// feature 044 (US4) — ConfigStore sobre los archivos de siempre (config/*.json y `.env`), para el
// modo TRANSITORIO `PRESENTISMO_PERSISTENCIA=archivo` (se retira en US6). Misma interfaz que el
// store de Oracle, así los handlers de Configuración y el frontend son uno solo.
//
// - Cada acceso del dominio relee el archivo si cambió (mtime/tamaño), igual que la relectura "en
//   caliente" de la feature 014.
// - Token = hash del contenido vigente. Con documento existente el token es obligatorio (412) y
//   uno distinto del vigente es conflicto (409), como en la base.
// - `servicio` vive en el `.env` (claves FICHADAS_*); `modoResumenPeriodo` sale del entorno del
//   proceso al arrancar (como antes: un cambio en `.env` rige tras reiniciar).

const hash = (texto) => createHash('sha256').update(texto).digest('hex').slice(0, 32);

function escribirAtomico(ruta, contenido) {
  const tmp = `${ruta}.tmp-${process.pid}-${Date.now()}`;
  writeFileSync(tmp, contenido, 'utf8');
  renameSync(tmp, ruta);
}

export function createArchivoConfigStore({ rutas, modoResumenPeriodo = 'MENSUAL' }) {
  // rutas: { categorias, 'motivos-ausencia', vacaciones, roles, servicio (= .env) }
  const cache = new Map(); // clave → { firma, parseado }

  function leerTexto(clave) {
    const ruta = rutas[clave];
    if (clave === 'servicio') {
      const valor = servicioDesdeEnv();
      return existsSync(ruta) ? JSON.stringify(valor) : null;
    }
    try {
      return readFileSync(ruta, 'utf8');
    } catch {
      return null;
    }
  }

  function servicioDesdeEnv() {
    const env = leerParametrosEditables(rutas.servicio);
    return Object.fromEntries(NOMBRES_CAMPOS_SERVICIO.map((c) => [c, env[variableLegadaDe(c)]]));
  }

  function firma(ruta) {
    try {
      const s = statSync(ruta);
      return `${s.mtimeMs}:${s.size}`;
    } catch {
      return 'ausente';
    }
  }

  function actual(clave) {
    const f = firma(rutas[clave]);
    const enCache = cache.get(clave);
    if (enCache && enCache.firma === f) return enCache.parseado;
    const texto = leerTexto(clave);
    let valor = null;
    if (texto !== null) {
      try {
        valor = JSON.parse(texto);
      } catch {
        if (clave !== 'roles') throw new Error(`el archivo "${rutas[clave]}" no es JSON válido`);
      }
    } else if (clave !== 'roles' && clave !== 'servicio') {
      throw new Error(`no se pudo leer el archivo de configuración "${rutas[clave]}"`);
    }
    const parseado = parsearDocumento(clave, valor);
    cache.set(clave, { firma: f, parseado });
    return parseado;
  }

  return {
    ...crearObjetosDeDominio(actual),
    modoResumenPeriodo,

    async refrescar() {},

    async obtener(clave) {
      if (!CLAVES_CONFIGURACION.includes(clave)) throw new Error(`clave de configuración desconocida "${clave}"`);
      const texto = leerTexto(clave);
      if (texto === null) return { valor: null, token: null };
      return { valor: JSON.parse(texto), token: hash(texto) };
    },

    async guardar(clave, valor, token) {
      const texto = leerTexto(clave);
      if (texto !== null) {
        if (!token) throw new TokenRequeridoError(`Falta el token de la configuración "${clave}": cargala antes de guardarla`);
        if (token !== hash(texto)) {
          throw new ConflictoConcurrenciaError('Otro usuario modificó esta configuración. Recargala y repetí el cambio.');
        }
      }
      if (clave === 'servicio') {
        // Solo las claves que cambian: el `.env` puede no tener alguna (p. ej. host) y no se
        // escribe un default que el usuario no tocó.
        const vigente = servicioDesdeEnv();
        const cambios = Object.fromEntries(
          NOMBRES_CAMPOS_SERVICIO.filter((c) => valor[c] !== undefined && valor[c] !== vigente[c])
            .map((c) => [variableLegadaDe(c), valor[c]]),
        );
        escribirParametrosEditables(rutas.servicio, cambios);
      } else {
        escribirAtomico(rutas[clave], `${JSON.stringify(valor, null, 2)}\n`);
      }
      cache.delete(clave);
      return { token: hash(leerTexto(clave)) };
    },
  };
}
