import { llamarPackage } from './llamar-package.js';
import { FormaInvalidaError } from './errores.js';
import { leerConCache, invalidarCache } from './contexto-solicitud.js';
import { convertirFichadasADominio } from '../presentismo/adapters/fichadas-dominio.js';

// feature 044 (US1, contracts/repositorios-js.md) — Adaptador Oracle de las fichadas del
// reloj, sobre PKG_FICHADAS. Constitución, Principio II: todo SQL/llamada a package vive en
// `src/db/`. Implementa:
//   - `FichadasProvider` (puerto del dominio): `obtenerFichadasDelMes(legajo, periodo)`, con la
//     MISMA conversión que el adaptador de archivo (nunca expone `rawHex` al dominio).
//   - `fichadasWriter` (lo usa el sink del servicio): `registrarPeriodo({ periodo, fichadas })`
//     → `{ agregadas, duplicadas, total }`; dedupe por rawHex en la base.
//   - `listarPeriodo(periodo, legajo?)`: fichadas crudas CON rawHex, para la importación,
//     la migración y su verificación.
// Los errores de base salen traducidos (`src/db/errores.js`), sin credenciales ni rawHex.
//
// T103 — CACHÉ DEL REQUEST: dentro de un request web, `obtenerFichadasDelMes` trae las fichadas del
// período COMPLETO una vez y `convertirFichadasADominio` filtra por legajo (es la misma conversión
// que recibía todo el período en el adaptador de archivo). `registrarPeriodo` invalida el período.

const PERIODO = /^\d{4}(0[1-9]|1[0-2])$/;

function exigirPeriodo(periodo) {
  if (typeof periodo !== 'string' || !PERIODO.test(periodo)) {
    throw new FormaInvalidaError(`Período inválido "${periodo}" (se espera YYYYMM)`, 'periodo');
  }
}

// Solo los campos que se persisten (los registros parseados traen más: constantes del
// protocolo, anomalía, etc.). `periodo` lo fija el llamador (el sink agrupa por período).
function aFilaPersistente(periodo, f) {
  return {
    periodo,
    legajo: f.legajo ?? null,
    fecha: f.fecha ?? null,
    hora: f.hora ?? null,
    metodo: f.metodo ?? null,
    rawHex: f.rawHex ?? null,
  };
}

const parsear = (texto) => (texto ? JSON.parse(texto) : []);

export function createOracleFichadasRepository({ pool }) {
  async function listarPeriodo(periodo, legajo = null) {
    exigirPeriodo(periodo);
    const { p_resultado: texto } = await pool.ejecutar((conn, driver) => llamarPackage(conn, driver, {
      procedimiento: 'PKG_FICHADAS.listar_periodo',
      entradas: { p_periodo: periodo, p_legajo: legajo },
      salidas: { p_resultado: 'clob' },
    }));
    return parsear(texto);
  }

  return {
    async registrarPeriodo({ periodo, fichadas }) {
      exigirPeriodo(periodo);
      invalidarCache(`fichadas:${periodo}`);
      const lote = fichadas.map((f) => aFilaPersistente(periodo, f));
      const { p_resultado: texto } = await pool.ejecutar((conn, driver) => llamarPackage(conn, driver, {
        procedimiento: 'PKG_FICHADAS.registrar',
        entradas: { p_fichadas: { clob: JSON.stringify(lote) }, p_periodo: periodo },
        salidas: { p_resultado: 'clob' },
      }));
      const { agregadas, duplicadas, total } = JSON.parse(texto);
      return { agregadas, duplicadas, total };
    },

    listarPeriodo,

    async obtenerFichadasDelMes(legajo, periodo) {
      exigirPeriodo(periodo);
      const todas = await leerConCache(`fichadas:${periodo}`, () => listarPeriodo(periodo, null));
      return convertirFichadasADominio(todas, legajo, periodo); // filtra por legajo; objetos nuevos
    },
  };
}
