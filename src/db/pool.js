import { BaseNoDisponibleError, traducirErrorOracle } from './errores.js';
import { registrarErrorDeBase } from './contexto-solicitud.js';

// feature 044 (contracts/repositorios-js.md) — Pool de conexiones de node-oracledb (modo
// thin) hacia el esquema propio `DB_EMPLEADOS`. Constitución, Principio II: esta capa
// (`src/db/`) es la única que habla con el driver.
//
// - PEREZOSO: el pool se crea recién en el primer uso, así el servicio de fichadas y la web
//   arrancan aunque la base esté caída (R14). Una creación fallida NO se cachea: el próximo
//   uso reintenta.
// - `ejecutar(fn)`: toma una conexión, corre `fn(conexion, driver)` y hace COMMIT si termina
//   bien o ROLLBACK si lanza (la transacción es del llamador, no de los packages); siempre
//   devuelve la conexión al pool. Los errores salen traducidos a clases tipadas
//   (src/db/errores.js), sin usuario, contraseña ni cadena de conexión (Principio V).
// - `import('oracledb')` es dinámico para que la suite de tests (que inyecta `cargarDriver`)
//   no dependa del driver ni de una base disponible.

async function cargarOracledb() {
  return (await import('oracledb')).default;
}

// Un fallo al crear el pool o pedir una conexión es, para el resto del sistema, "la base no
// está disponible": si el error no se pudo clasificar mejor, se informa como `conexion`.
function comoBaseNoDisponible(err) {
  const traducido = traducirErrorOracle(err);
  return traducido instanceof BaseNoDisponibleError ? traducido : new BaseNoDisponibleError('conexion');
}

// Todo error que sale del pool queda registrado en el contexto del request (si hay uno): el router
// lo prioriza aunque un handler lo envuelva en otro error (src/db/contexto-solicitud.js).
function notificar(err) {
  registrarErrorDeBase(err);
  return err;
}

export function crearPool({ config, cargarDriver = cargarOracledb }) {
  let driver = null;
  let poolPromise = null;

  function obtenerPool() {
    if (!poolPromise) {
      poolPromise = (async () => {
        driver = await cargarDriver();
        try {
          return await driver.createPool({
            user: config.user,
            password: config.password,
            connectString: config.connectString,
            poolMin: config.poolMin,
            poolMax: config.poolMax,
            queueTimeout: config.callTimeoutMs,
          });
        } catch (err) {
          throw comoBaseNoDisponible(err);
        }
      })().catch((err) => {
        poolPromise = null; // no cachear el fallo
        throw notificar(err);
      });
    }
    return poolPromise;
  }

  async function ejecutar(fn) {
    const pool = await obtenerPool();
    let conexion;
    try {
      conexion = await pool.getConnection();
    } catch (err) {
      throw notificar(comoBaseNoDisponible(err));
    }
    try {
      conexion.callTimeout = config.callTimeoutMs;
      const valor = await fn(conexion, driver);
      await conexion.commit();
      return valor;
    } catch (err) {
      try {
        await conexion.rollback();
      } catch {
        // el error original es el que importa
      }
      throw notificar(traducirErrorOracle(err));
    } finally {
      try {
        await conexion.close();
      } catch {
        // devolver la conexión nunca debe tapar el resultado
      }
    }
  }

  async function cerrar() {
    if (!poolPromise) return;
    const pendiente = poolPromise;
    poolPromise = null;
    const pool = await pendiente.catch(() => null);
    if (pool) {
      try {
        await pool.close(10);
      } catch {
        // cierre ordenado best-effort
      }
    }
  }

  return { ejecutar, cerrar };
}
