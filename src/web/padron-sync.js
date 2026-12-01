import { readOracleRosterConfig } from '../db/oracle-roster-config.js';
import { createOracleRosterRepository } from '../db/oracle-roster-repository.js';
import { createOracleEmployeeCategoryProvider } from '../presentismo/adapters/oracle-employee-category-provider.js';
import { mesActualPeriodo } from '../presentismo/domain/calendario-mes.js';

// fix vacaciones — sincroniza el padrón desde Oracle/RRHH (solo lectura, Principio II) y lo persiste
// como snapshot del período EN CURSO, mismo criterio que `sincronizar-padron` del CLI
// (src/cli/calcular-presentismo.js): RRHH solo expone el padrón activo AHORA, nunca el de un período
// pasado, así que siempre se escribe el snapshot del `mesActualPeriodo()`. Se usa tanto al iniciar un
// período nuevo (calendario-handlers.js, best-effort) como desde el botón manual de "Sincronizar
// padrón" (página Configuración).
//
// feature 044: el snapshot se guarda con `padron.guardarSnapshot` (TM_PADRON* de `db_empleados`); el
// padrón de RRHH sigue siendo otra fuente, de solo lectura y con otras credenciales.
export function crearSincronizadorPadron({
  padron,
  env = process.env,
  connectionFactory,
  now = () => new Date(),
}) {
  if (!padron) throw new Error('crearSincronizadorPadron: falta el padrón de destino');
  const destino = padron;
  return async function sincronizarPadronOracle() {
    const oracleConfig = readOracleRosterConfig(env);
    const repository = createOracleRosterRepository(
      connectionFactory ? { config: oracleConfig, connectionFactory } : { config: oracleConfig },
    );
    const provider = createOracleEmployeeCategoryProvider({ repository });

    const activos = await provider.listar();
    if (activos.length === 0) {
      throw new Error('el padrón Oracle no devolvió legajos activos; no se sobrescribe el snapshot.');
    }

    const periodo = mesActualPeriodo(now());
    const datos = await destino.guardarSnapshot({ periodo, empleados: activos, vista: oracleConfig.vistaPadron });
    return { periodo, ...datos };
  };
}
