import { createFilePresentismoRepository } from '../presentismo/adapters/file-presentismo-repository.js';
import { createFileVacacionesRepository } from '../presentismo/adapters/file-vacaciones-repository.js';
import { createArchiveFichadasProvider } from '../presentismo/adapters/archive-fichadas-provider.js';
import { createFilePadronCategoryProvider } from '../presentismo/adapters/file-padron-category-provider.js';
import { registrarFichadas } from '../presentismo/adapters/file-fichadas-archive.js';
import { createLocalFileActiveEmployeesProvider } from '../roster/local-file-active-employees-provider.js';
import { readDbEmpleadosConfig } from './config-empleados.js';
import { crearPool } from './pool.js';
import { createOracleFichadasRepository } from './oracle-fichadas-repository.js';

// feature 044 (plan.md, research.md R11) — Fábrica de persistencia: único punto que decide
// qué adaptadores usa cada proceso (web, servicio de fichadas, CLI) según
// PRESENTISMO_PERSISTENCIA=archivo|oracle.
//
// TRANSITORIA: el selector existe solo hasta el corte (US6, T092), para poder comparar
// resultados entre ambos adaptadores (SC-004) y volver atrás cambiando una variable
// mientras los archivos siguen intactos. NO hay doble escritura. Default: `archivo`.
//
// Devuelve los puertos del dominio sin cambios (src/presentismo/ports/index.js) más
// `fichadasWriter` (escritura de fichadas para el sink del servicio) y `cerrar()` (cierre
// ordenado del pool; no-op en `archivo`):
//   { repo, vacacionesRepo, fichadasProvider, fichadasWriter, categoryProvider,
//     activeEmployeesProvider, cerrar }
//
// ENTREGA INCREMENTAL (tasks.md): en modo `oracle`, cada historia pasa a Oracle los puertos
// que le corresponden y el resto sigue en archivo hasta entonces. Hoy (US1): FICHADAS en
// Oracle; estado del período, padrón y vacaciones en archivo (US3).
//
// `fichadasWriter.registrarPeriodo({ periodo, fichadas, now? })` →
//   Promise<{ agregadas, duplicadas, total }>  (dedupe por rawHex).

const VALORES = ['archivo', 'oracle'];
const REPO_DIR_POR_DEFECTO = './data/presentismo';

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
  };
}

export function crearPersistencia({ env = process.env, now = () => new Date() } = {}) {
  const solicitado = (env.PRESENTISMO_PERSISTENCIA ?? '').trim().toLowerCase() || 'archivo';
  if (!VALORES.includes(solicitado)) {
    throw new Error(
      `PRESENTISMO_PERSISTENCIA inválido "${env.PRESENTISMO_PERSISTENCIA}" (valores válidos: ${VALORES.join(', ')})`,
    );
  }

  if (solicitado === 'oracle') {
    // Fail-fast: sin DB_EMPLEADOS_* completas no se arranca (nombra las faltantes, sin valores).
    // El pool es perezoso: crear la persistencia NO abre conexiones (el servicio y la web
    // arrancan aunque la base esté caída).
    const pool = crearPool({ config: readDbEmpleadosConfig(env) });
    const fichadas = createOracleFichadasRepository({ pool });
    return {
      ...crearPersistenciaArchivo(env, { now }),
      fichadasProvider: fichadas,
      fichadasWriter: fichadas,
      cerrar: () => pool.cerrar(),
    };
  }

  return crearPersistenciaArchivo(env, { now });
}
