import { fetchConRol } from '../utils/rol-apex.js';
import { API_BASE } from './base.js';

// feature 014 — Cliente de datos de la página "Configuración". Único acceso
// a datos de la UI: habla solo con la API `/api` (Principio I). Mismo patrón
// que resumen-periodo-client.js / fichadas-hoy-client.js.
//
// feature 044 (US4) — Concurrencia optimista por documento (`servicio`,
// `motivos-ausencia`, `categorias`): cada lectura guarda el `token` que trae
// la respuesta y cada escritura lo envía en `?token=`; la respuesta de la
// escritura trae el token nuevo. Si otro usuario guardó antes (409
// CONFLICTO_CONCURRENCIA) o falta el token (412 TOKEN_REQUERIDO), el error
// sale con `conflicto: true` y el mensaje "Otro usuario modificó esta
// configuración…": el componente lo muestra y recarga el documento.

export const MENSAJE_CONFLICTO =
  'Otro usuario modificó esta configuración. Se recargaron los datos: revisalos y repetí el cambio.';

const CODIGOS_CONFLICTO = new Set(['CONFLICTO_CONCURRENCIA', 'TOKEN_REQUERIDO']);

const DOC_RELOJ = 'servicio';
const DOC_MOTIVOS = 'motivos-ausencia';
const DOC_CATEGORIAS = 'categorias';

export function crearClienteConfiguracion({ fetchImpl, base = API_BASE } = {}) {
  const doFetch = fetchImpl ?? fetchConRol;
  const tokens = {};

  async function pedir(path, opciones) {
    const res = await doFetch(`${base}${path}`, opciones);
    const body = await res.json().catch(() => null);
    if (!res.ok) {
      const codigo = body?.error?.codigo ?? null;
      const conflicto = CODIGOS_CONFLICTO.has(codigo);
      const err = new Error(conflicto ? MENSAJE_CONFLICTO : (body?.error?.mensaje ?? `HTTP ${res.status}`));
      err.status = res.status;
      err.codigo = codigo;
      err.conflicto = conflicto;
      throw err;
    }
    return body;
  }

  // Anota el token del documento y lo quita del cuerpo (los componentes ven la forma de siempre).
  function conToken(documento, body) {
    if (body && typeof body === 'object' && 'token' in body) {
      const { token, ...resto } = body;
      tokens[documento] = token;
      return resto;
    }
    return body;
  }

  const leer = (documento, path) => pedir(path).then((body) => conToken(documento, body));

  function escribir(documento, method, path, cuerpo) {
    const token = tokens[documento];
    const url = token ? `${path}?token=${encodeURIComponent(token)}` : path;
    const opciones = { method };
    if (cuerpo !== undefined) {
      opciones.headers = { 'Content-Type': 'application/json' };
      opciones.body = JSON.stringify(cuerpo);
    }
    return pedir(url, opciones).then((body) => conToken(documento, body));
  }

  function conCuerpo(method) {
    return (path, cuerpo) =>
      pedir(path, {
        method,
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(cuerpo),
      });
  }

  const post = conCuerpo('POST');

  return {
    // Reloj y servicio (US1, US4)
    obtenerReloj: () => leer(DOC_RELOJ, '/configuracion/reloj'),
    guardarReloj: (cambios) => escribir(DOC_RELOJ, 'PUT', '/configuracion/reloj', cambios),
    probarConexionReloj: (host, port) => post('/configuracion/reloj/probar-conexion', { host, port }),

    // Memoria del reloj (issue #39)
    obtenerMemoriaReloj: () => pedir('/configuracion/reloj/memoria'),
    limpiarMemoriaReloj: () => post('/configuracion/reloj/limpiar-memoria', {}),

    // Motivos de ausencia (US2)
    obtenerMotivos: () => leer(DOC_MOTIVOS, '/configuracion/motivos-ausencia'),
    crearMotivo: (motivo) => escribir(DOC_MOTIVOS, 'POST', '/configuracion/motivos-ausencia', motivo),
    editarMotivo: (id, cambios) =>
      escribir(DOC_MOTIVOS, 'PUT', `/configuracion/motivos-ausencia/${encodeURIComponent(id)}`, cambios),

    // Categorías, modalidades y esquema semanal (US3)
    obtenerCategorias: () => leer(DOC_CATEGORIAS, '/configuracion/categorias'),
    guardarEsquemaSemanal: (dias) =>
      escribir(DOC_CATEGORIAS, 'PUT', '/configuracion/categorias/esquema-semanal', { dias }),
    crearModalidad: (modalidad) => escribir(DOC_CATEGORIAS, 'POST', '/configuracion/categorias/modalidades', modalidad),
    editarModalidad: (nombre, cambios) =>
      escribir(DOC_CATEGORIAS, 'PUT', `/configuracion/categorias/modalidades/${encodeURIComponent(nombre)}`, cambios),
    eliminarModalidad: (nombre) =>
      escribir(DOC_CATEGORIAS, 'DELETE', `/configuracion/categorias/modalidades/${encodeURIComponent(nombre)}`),
    crearCategoria: (categoria) => escribir(DOC_CATEGORIAS, 'POST', '/configuracion/categorias/categorias', categoria),
    editarCategoria: (codigo, cambios) =>
      escribir(DOC_CATEGORIAS, 'PUT', `/configuracion/categorias/categorias/${encodeURIComponent(codigo)}`, cambios),

    // fix vacaciones — botón manual de sincronización del padrón desde Oracle.
    sincronizarPadron: () => post('/padron/sincronizar', {}),
  };
}
