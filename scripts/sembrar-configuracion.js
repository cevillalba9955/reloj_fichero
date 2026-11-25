// Configuración inicial de una instalación NUEVA de DB_EMPLEADOS (feature 044, US5, T078).
// Carga en TM_CONFIGURACION, SOLO si la clave no existe, los documentos de partida:
//   categorias, motivos-ausencia, vacaciones, roles  ← config/*.example.json
//   servicio                                         ← defaults de src/config/parametros-servicio.js
//                                                      (host vacío: se completa en la página Configuración)
// Nunca pisa una clave existente: correrlo dos veces no cambia nada. Para una instalación que
// viene de archivos, la configuración la trae la migración (npm run db:migrar-archivos), no esto.
//
// Uso: npm run db:sembrar     (pide --confirmar-base si la base no es local, ver scripts/_conexion.js)
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { llamarPackage } from '../src/db/llamar-package.js';
import { TokenRequeridoError, ConflictoConcurrenciaError } from '../src/db/errores.js';
import { parsearDocumento } from '../src/config/config-store-comun.js';
import { parametrosPorDefecto } from '../src/config/parametros-servicio.js';

export const ORIGENES = Object.freeze({
  categorias: 'config/categorias.example.json',
  'motivos-ausencia': 'config/motivos-ausencia.example.json',
  vacaciones: 'config/vacaciones.example.json',
  roles: 'config/roles.example.json',
});

export const USUARIO_SEMBRADO = 'sembrado-inicial';

/** Documentos iniciales ya validados con los mismos validadores de la aplicación. Lanza si alguno es inválido. */
export function documentosIniciales({ raiz, leer = (r) => readFileSync(r, 'utf8') }) {
  const docs = {};
  for (const [clave, relativa] of Object.entries(ORIGENES)) {
    let valor;
    try {
      valor = JSON.parse(leer(join(raiz, relativa)));
    } catch (err) {
      throw new Error(`No se pudo leer ${relativa}: ${err.message}`);
    }
    try {
      parsearDocumento(clave, valor);
    } catch (err) {
      throw new Error(`${relativa} no es una configuración "${clave}" válida: ${err.message}`);
    }
    docs[clave] = valor;
  }
  docs.servicio = parametrosPorDefecto();
  return docs;
}

/**
 * Inserta cada documento cuya clave no exista. Valida TODO antes de escribir nada.
 * @returns {Promise<{ sembradas: string[], yaExistian: string[] }>}
 */
export async function sembrarConfiguracion({ pool, raiz, leer }) {
  const docs = documentosIniciales({ raiz, leer });
  const llamar = (llamada) => pool.ejecutar((conn, driver) => llamarPackage(conn, driver, llamada));
  const sembradas = [];
  const yaExistian = [];

  for (const [clave, valor] of Object.entries(docs)) {
    // eslint-disable-next-line no-await-in-loop
    const { p_encontrado: existe } = await llamar({
      procedimiento: 'PKG_CONFIGURACION.obtener',
      entradas: { p_clave: clave },
      salidas: { p_resultado: 'clob', p_encontrado: 'boolean' },
    });
    if (existe) {
      yaExistian.push(clave);
      continue;
    }
    try {
      // Sin token: el package solo da de alta; si otra corrida la creó entre medio, responde
      // "falta el token" (412) en vez de pisarla.
      // eslint-disable-next-line no-await-in-loop
      const { p_conflicto: conflicto } = await llamar({
        procedimiento: 'PKG_CONFIGURACION.guardar',
        entradas: {
          p_clave: clave,
          p_valor: { clob: JSON.stringify(valor) },
          p_esperado_token: null,
          p_usuario: USUARIO_SEMBRADO,
        },
        salidas: { p_resultado: 'clob', p_conflicto: 'boolean' },
      });
      if (conflicto) yaExistian.push(clave);
      else sembradas.push(clave);
    } catch (err) {
      if (err instanceof TokenRequeridoError || err instanceof ConflictoConcurrenciaError) yaExistian.push(clave);
      else throw err;
    }
  }
  return { sembradas, yaExistian };
}

async function main() {
  const { readDbEmpleadosConfig } = await import('../src/db/config-empleados.js');
  const { crearPool } = await import('../src/db/pool.js');
  const pool = crearPool({ config: readDbEmpleadosConfig(process.env) });
  try {
    const { sembradas, yaExistian } = await sembrarConfiguracion({ pool, raiz: join(import.meta.dirname, '..') });
    console.log(`\n  sembradas:    ${sembradas.length ? sembradas.join(', ') : '(ninguna)'}`);
    console.log(`  ya existían:  ${yaExistian.length ? yaExistian.join(', ') : '(ninguna)'}  (no se tocaron)`);
    if (sembradas.includes('servicio')) {
      console.log('\n  Falta la IP del reloj: cargala en la página Configuración › Reloj y servicio.');
    }
  } finally {
    await pool.cerrar();
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main().catch((err) => {
    console.error(err.message);
    process.exitCode = 1;
  });
}
