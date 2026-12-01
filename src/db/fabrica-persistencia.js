import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { createFilePresentismoRepository } from '../presentismo/adapters/file-presentismo-repository.js';
import { createFileVacacionesRepository } from '../presentismo/adapters/file-vacaciones-repository.js';
import { createArchiveFichadasProvider } from '../presentismo/adapters/archive-fichadas-provider.js';
import {
  createFilePadronCategoryProvider,
  leerSnapshotPadron,
  guardarSnapshotPadron,
} from '../presentismo/adapters/file-padron-category-provider.js';
import { registrarFichadas } from '../presentismo/adapters/file-fichadas-archive.js';
import { rutaCarpetaPeriodo, ARCHIVO_PADRON } from '../presentismo/domain/periodo-storage.js';
import { createLocalFileActiveEmployeesProvider } from '../roster/local-file-active-employees-provider.js';
import { readDbEmpleadosConfig } from './config-empleados.js';
import { crearPool } from './pool.js';
import { createOracleFichadasRepository } from './oracle-fichadas-repository.js';
import { createOraclePresentismoRepository } from './oracle-presentismo-repository.js';
import { createOracleVacacionesRepository } from './oracle-vacaciones-repository.js';
import { createOraclePadronRepository } from './oracle-padron-repository.js';
import { createOracleConfigStore } from './oracle-config-store.js';
import { createArchivoConfigStore } from '../config/archivo-config-store.js';

// feature 044 (plan.md, research.md R11) — Fábrica de persistencia: único punto que decide
// qué adaptadores usa cada proceso (web, servicio de fichadas, CLI) según
// PRESENTISMO_PERSISTENCIA=archivo|oracle.
//
// TRANSITORIA: el selector existe solo hasta el corte (US6, T092), para poder comparar
// resultados entre ambos adaptadores (SC-004) y volver atrás cambiando una variable
// mientras los archivos siguen intactos. NO hay doble escritura. Default: `archivo`.
//
// Devuelve los puertos del dominio sin cambios (src/presentismo/ports/index.js) más:
//   - `fichadasWriter`: escritura de fichadas para el sink del servicio,
//   - `padron`: snapshot del padrón por período (ver abajo), para que handlers y CLI no armen rutas
//     de archivo,
//   - `cerrar()`: cierre ordenado del pool (no-op en `archivo`).
//   { repo, vacacionesRepo, fichadasProvider, fichadasWriter, categoryProvider,
//     activeEmployeesProvider, padron, crearConfigStore, cerrar }
//
// `crearConfigStore({ rutas, modoResumenPeriodo })` (US4): configuración funcional, roles y parámetros
// del servicio (ver src/config/config-store-comun.js). En `archivo` usa `rutas` (config/*.json y
// `.env`); en `oracle` los ignora y lee TM_CONFIGURACION.
//
// `fichadasWriter.registrarPeriodo({ periodo, fichadas, now? })` →
//   Promise<{ agregadas, duplicadas, total }>  (dedupe por rawHex).
//
// `padron` (mismo contrato en ambos modos):
//   existeSnapshot(periodo)                       → Promise<boolean>
//   leerSnapshot(periodo)                         → Promise<[{ legajo, nombre, codigoCategoria, fechaIngreso }]>  ([] si no existe)
//   guardarSnapshot({ periodo, empleados, vista })→ Promise<{ generadoEn, vista, empleados: [{ legajo, categoria, nombre, fechaIngreso }] }>
//   categoryProviderDePeriodo(periodo)            → EmployeeCategoryProvider fijado a ese período

const VALORES = ['archivo', 'oracle'];
const REPO_DIR_POR_DEFECTO = './data/presentismo';

// Snapshot del padrón sobre archivos (`P<periodo>/padron.json`). Exportado: padron-sync lo usa cuando
// no se le inyecta un `padron` (compatibilidad con quienes pasan solo `repoDir`).
export function crearPadronArchivo({ repoDir, now = () => new Date() }) {
  const rutaDe = (periodo) => join(rutaCarpetaPeriodo(repoDir, periodo), ARCHIVO_PADRON);
  return {
    async existeSnapshot(periodo) {
      return existsSync(rutaDe(periodo));
    },
    async leerSnapshot(periodo) {
      return leerSnapshotPadron({ filePath: rutaDe(periodo) });
    },
    async guardarSnapshot({ periodo, empleados, vista = null }) {
      return guardarSnapshotPadron({ filePath: rutaDe(periodo), empleados, vista });
    },
    categoryProviderDePeriodo(periodo) {
      return createFilePadronCategoryProvider({ repoDir, now, periodo });
    },
  };
}

function crearPersistenciaArchivo(env, { now }) {
  const repoDir = env.PRESENTISMO_REPO_DIR || REPO_DIR_POR_DEFECTO;
  return {
    cerrar: async () => {},
    repo: createFilePresentismoRepository({ repoDir }),
    vacacionesRepo: createFileVacacionesRepository({ repoDir }),
    fichadasProvider: createArchiveFichadasProvider({ repoDir }),
    fichadasWriter: {
      async registrarPeriodo({ periodo, fichadas, now: ahora = now }) {
        return registrarFichadas({ repoDir, periodo, fichadas, now: ahora });
      },
    },
    categoryProvider: createFilePadronCategoryProvider({ repoDir, now }),
    activeEmployeesProvider: createLocalFileActiveEmployeesProvider({ repoDir, now }),
    padron: crearPadronArchivo({ repoDir, now }),
    crearConfigStore: ({ rutas, modoResumenPeriodo } = {}) => createArchivoConfigStore({ rutas, modoResumenPeriodo }),
  };
}

function crearPersistenciaOracle(env, { now }) {
  // Fail-fast: sin DB_EMPLEADOS_* completas no se arranca (nombra las faltantes, sin valores).
  // El pool es perezoso: crear la persistencia NO abre conexiones (el servicio y la web arrancan
  // aunque la base esté caída).
  const pool = crearPool({ config: readDbEmpleadosConfig(env) });
  const fichadas = createOracleFichadasRepository({ pool });
  const padron = createOraclePadronRepository({ pool, now });
  return {
    cerrar: () => pool.cerrar(),
    repo: createOraclePresentismoRepository({ pool }),
    vacacionesRepo: createOracleVacacionesRepository({ pool }),
    fichadasProvider: fichadas,
    fichadasWriter: fichadas,
    // El mismo adaptador es el provider de categorías y el de empleados activos del período en curso.
    categoryProvider: padron,
    activeEmployeesProvider: padron,
    padron: {
      existeSnapshot: (periodo) => padron.existeSnapshot(periodo),
      leerSnapshot: (periodo) => padron.leerSnapshot(periodo),
      guardarSnapshot: (datos) => padron.guardarSnapshot(datos),
      categoryProviderDePeriodo: (periodo) => createOraclePadronRepository({ pool, now, periodo }),
    },
    crearConfigStore: () => createOracleConfigStore({ pool }),
  };
}

export function crearPersistencia({ env = process.env, now = () => new Date() } = {}) {
  const solicitado = (env.PRESENTISMO_PERSISTENCIA ?? '').trim().toLowerCase() || 'archivo';
  if (!VALORES.includes(solicitado)) {
    throw new Error(
      `PRESENTISMO_PERSISTENCIA inválido "${env.PRESENTISMO_PERSISTENCIA}" (valores válidos: ${VALORES.join(', ')})`,
    );
  }
  return solicitado === 'oracle' ? crearPersistenciaOracle(env, { now }) : crearPersistenciaArchivo(env, { now });
}
