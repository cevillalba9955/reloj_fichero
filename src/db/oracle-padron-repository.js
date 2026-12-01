import { llamarPackage } from './llamar-package.js';
import { FormaInvalidaError } from './errores.js';
import { construirMapa } from '../presentismo/adapters/padron-dominio.js';
import { mesActualPeriodo } from '../presentismo/domain/calendario-mes.js';
import { RosterNoDisponibleError } from '../roster/active-employees-provider.js';

// feature 044 (US3) — Adaptador Oracle del snapshot del padrón por período, sobre PKG_PADRON.
// Reemplaza a `file-padron-category-provider` y a `local-file-active-employees-provider`: es a la vez
//   - `EmployeeCategoryProvider` (`obtenerCategoria`, `listar`),
//   - proveedor de empleados activos (`getActiveEmployees`, mismo contrato que el de archivo),
//   - lectura/escritura del snapshot de un período (`leerSnapshot`, `existeSnapshot`, `guardarSnapshot`).
//
// Es la COPIA LOCAL del padrón (sin conexión a RRHH, que es otra fuente de solo lectura con otras
// credenciales). Como el período no llega por el puerto, cada llamada resuelve el MES EN CURSO
// (`mesActualPeriodo(now())`), evaluado en cada invocación (nunca fijo al arrancar: la web es de
// larga vida); `periodo` fija el provider a un período (informe de cierre, FR-005 de la 018).
//
// CACHÉ con TTL por período: el dominio llama a `obtenerCategoria` una vez por legajo (~500 por
// pantalla); sin caché serían ~500 consultas. El snapshot cambia solo al sincronizar el padrón
// (esta misma instancia invalida su caché al guardar; otra instancia lo ve al vencer el TTL).

const PERIODO = /^\d{4}(0[1-9]|1[0-2])$/;
const TTL_POR_DEFECTO_MS = 30_000;

function exigirPeriodo(periodo) {
  if (typeof periodo !== 'string' || !PERIODO.test(periodo)) {
    throw new FormaInvalidaError(`Período inválido "${periodo}" (se espera YYYYMM)`, 'periodo');
  }
}

const aEntrada = ({ legajo, categoria, nombre, fechaIngreso }) => ({ legajo, categoria, nombre, fechaIngreso });
const ordenado = (mapa) =>
  [...mapa.entries()]
    .map(([legajo, { codigoCategoria, nombre, fechaIngreso }]) => ({ legajo, codigoCategoria, nombre, fechaIngreso }))
    .sort((a, b) => a.legajo - b.legajo);

export function createOraclePadronRepository({ pool, now = () => new Date(), periodo = null, ttlMs = TTL_POR_DEFECTO_MS }) {
  const llamar = (llamada) => pool.ejecutar((conn, driver) => llamarPackage(conn, driver, llamada));
  const cache = new Map(); // periodo -> { vence, snapshot | null, mapa | null }

  // Snapshot crudo del período (o null si no existe), con caché por TTL.
  async function cargar(periodoX) {
    exigirPeriodo(periodoX);
    const guardado = cache.get(periodoX);
    if (guardado && guardado.vence > Date.now()) return guardado;

    const { p_resultado: texto, p_encontrado: encontrado } = await llamar({
      procedimiento: 'PKG_PADRON.obtener_snapshot',
      entradas: { p_periodo: periodoX },
      salidas: { p_resultado: 'clob', p_encontrado: 'boolean' },
    });
    const snapshot = encontrado ? JSON.parse(texto) : null;
    const entrada = {
      vence: Date.now() + ttlMs,
      snapshot,
      mapa: snapshot ? construirMapa(snapshot.empleados ?? []) : null,
    };
    cache.set(periodoX, entrada);
    return entrada;
  }

  const periodoActual = () => periodo ?? mesActualPeriodo(now());

  // Mapa del período en curso; error accionable (mismo criterio que el adaptador de archivo) si falta.
  async function mapaDelPeriodoActual() {
    const p = periodoActual();
    const { mapa } = await cargar(p);
    if (!mapa) {
      throw new Error(
        `no hay snapshot del padrón para el período ${p}; generalo con \`sincronizar-padron\` (o usá --padron oracle).`,
      );
    }
    return mapa;
  }

  return {
    // --- EmployeeCategoryProvider ------------------------------------------
    async obtenerCategoria(legajo) {
      const mapa = await mapaDelPeriodoActual();
      return { legajo, codigoCategoria: mapa.get(Number(legajo))?.codigoCategoria ?? null };
    },

    async listar() {
      return ordenado(await mapaDelPeriodoActual());
    },

    // --- Empleados activos (mismo contrato que `local-file-active-employees-provider`) -------------
    async getActiveEmployees() {
      const p = periodoActual();
      const { mapa } = await cargar(p);
      if (!mapa) {
        throw new RosterNoDisponibleError(`No hay snapshot del padrón para el período ${p} en la base de datos`);
      }
      if (mapa.size === 0) {
        throw new RosterNoDisponibleError(`El snapshot del padrón del período ${p} no contiene ningún legajo activo válido`);
      }
      return ordenado(mapa).map(({ legajo, fechaIngreso }) => ({ legajo, activo: true, fechaIngreso }));
    },

    // --- Snapshot de un período -------------------------------------------
    /** `[{ legajo, nombre, codigoCategoria, fechaIngreso }]` ordenado por legajo; `[]` si no existe. */
    async leerSnapshot(periodoX) {
      const { mapa } = await cargar(periodoX);
      return mapa ? ordenado(mapa) : [];
    },

    async existeSnapshot(periodoX) {
      return (await cargar(periodoX)).snapshot !== null;
    },

    /**
     * Reemplaza el snapshot del período (todo o nada). `empleados` es la lista normalizada de un provider
     * (`[{ legajo, codigoCategoria, nombre?, fechaIngreso? }]`). Devuelve la misma forma que el archivo:
     * `{ generadoEn, vista, empleados: [{ legajo, categoria, nombre, fechaIngreso }] }`.
     */
    async guardarSnapshot({ periodo: periodoX, empleados, vista = null }) {
      exigirPeriodo(periodoX);
      const normalizados = ordenado(
        construirMapa(empleados.map((e) => ({ legajo: e.legajo, categoria: e.codigoCategoria, nombre: e.nombre, fechaIngreso: e.fechaIngreso }))),
      ).map(({ legajo, codigoCategoria, nombre, fechaIngreso }) => aEntrada({ legajo, categoria: codigoCategoria, nombre, fechaIngreso }));
      const { p_resultado: texto } = await llamar({
        procedimiento: 'PKG_PADRON.reemplazar_snapshot',
        entradas: { p_periodo: periodoX, p_vista: vista, p_empleados: { clob: JSON.stringify(normalizados) } },
        salidas: { p_resultado: 'clob' },
      });
      cache.delete(periodoX);
      return { generadoEn: JSON.parse(texto).generadoEn, vista, empleados: normalizados };
    },
  };
}
