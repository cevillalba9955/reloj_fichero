import { readDbEmpleadosConfig } from './config-empleados.js';
import { crearPool } from './pool.js';
import { createOracleFichadasRepository } from './oracle-fichadas-repository.js';
import { createOraclePresentismoRepository } from './oracle-presentismo-repository.js';
import { createOracleVacacionesRepository } from './oracle-vacaciones-repository.js';
import { createOraclePadronRepository } from './oracle-padron-repository.js';
import { createOracleConfigStore } from './oracle-config-store.js';

// feature 044 (plan.md, research.md R11) — Fábrica de persistencia: único punto que arma los
// adaptadores de DB_EMPLEADOS para cada proceso (web, servicio de fichadas, CLI). Desde la US6 el
// almacenamiento es SOLO Oracle: el selector transitorio PRESENTISMO_PERSISTENCIA y los adaptadores
// de archivo se retiraron (los archivos JSON ya no se leen ni se escriben, FR-003).
//
// Devuelve los puertos del dominio sin cambios (src/presentismo/ports/index.js) más:
//   - `fichadasWriter`: escritura de fichadas para el sink del servicio,
//   - `padron`: snapshot del padrón por período (ver abajo),
//   - `crearConfigStore()`: configuración funcional, roles y parámetros del servicio,
//   - `cerrar()`: cierre ordenado del pool.
//   { repo, vacacionesRepo, fichadasProvider, fichadasWriter, categoryProvider,
//     activeEmployeesProvider, padron, crearConfigStore, cerrar }
//
// `fichadasWriter.registrarPeriodo({ periodo, fichadas })` → Promise<{ agregadas, duplicadas, total }>.
//
// `padron`:
//   existeSnapshot(periodo)                       → Promise<boolean>
//   leerSnapshot(periodo)                         → Promise<[{ legajo, nombre, codigoCategoria, fechaIngreso }]>  ([] si no existe)
//   guardarSnapshot({ periodo, empleados, vista })→ Promise<{ generadoEn, vista, empleados }>
//   categoryProviderDePeriodo(periodo)            → EmployeeCategoryProvider fijado a ese período
//
// Crear la persistencia NO abre conexiones (el pool es perezoso): el servicio y la web arrancan
// aunque la base esté caída. Sin DB_EMPLEADOS_* completas falla de inmediato (nombra las faltantes,
// sin valores).

export function crearPersistencia({ env = process.env, now = () => new Date() } = {}) {
  const pool = crearPool({ config: readDbEmpleadosConfig(env) });
  const fichadas = createOracleFichadasRepository({ pool });
  const padron = createOraclePadronRepository({ pool, now });
  return {
    pool,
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
