// feature 044 (T018) — Fábrica del adaptador Oracle de PresentismoRepository para el
// contrato de puertos (tests/contract/presentismo-ports.contract.test.js).
//
// SEGURIDAD: la limpieza BORRA los períodos que usa el contrato (202607 y 202608).
// Por eso solo se activa con DB_EMPLEADOS_PRUEBAS=1 (además de DB_EMPLEADOS_*): nunca por
// accidente contra una base con datos reales. Si falta algo, devuelve { omitir: motivo }
// y el contrato se saltea el caso `oracle` sin fallar (la suite de CI no tiene base).

const PERIODOS_DE_PRUEBA = ['202607', '202608'];

export async function crearFabricaOracle(env = process.env) {
  if (env.DB_EMPLEADOS_PRUEBAS !== '1') {
    return { omitir: 'definir DB_EMPLEADOS_PRUEBAS=1 y DB_EMPLEADOS_* (el contrato borra los períodos 202607/202608)' };
  }

  let configModulo;
  try {
    configModulo = await import('../../src/db/config-empleados.js');
  } catch {
    return { omitir: 'src/db/config-empleados.js todavía no existe' };
  }
  let config;
  try {
    config = configModulo.readDbEmpleadosConfig(env);
  } catch (err) {
    return { omitir: err.message };
  }

  let repoModulo;
  try {
    repoModulo = await import('../../src/db/oracle-presentismo-repository.js');
  } catch {
    return { omitir: 'adaptador Oracle de presentismo todavía no implementado (US3, T048)' };
  }

  const { crearPool } = await import('../../src/db/pool.js');
  const pool = crearPool({ config });

  async function limpiar() {
    await pool.ejecutar(async (conn) => {
      for (const periodo of PERIODOS_DE_PRUEBA) {
        // Sin FK entre las tablas del estado del período (ver db/ddl/01_periodos.sql): se borra cada una.
        for (const tabla of ['TM_CORRECCIONES', 'TM_PAUSAS', 'TM_JUSTIFICACIONES', 'TM_INFORMES_CIERRE', 'TM_PERIODOS']) {
          await conn.execute(`DELETE FROM ${tabla} WHERE periodo = :p`, { p: periodo });
        }
      }
    });
  }

  // US6/T103: el contrato verifica listarPeriodos() completo, así que arranca desde la base de
  // pruebas VACÍA (otros archivos de la suite dejan sus períodos); prepararBase exige un esquema *PRUEBA*.
  const { prepararBase, cerrarBasePruebas } = await import('./base-pruebas.js');
  await prepararBase();
  await limpiar();
  const fabrica = async () => ({
    repo: repoModulo.createOraclePresentismoRepository({ pool }),
    cleanup: limpiar,
  });
  fabrica.cerrar = async () => {
    await pool.cerrar();
    await cerrarBasePruebas();
  };
  return { fabrica };
}
