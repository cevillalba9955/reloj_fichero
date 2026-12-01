// Pruebas de PKG_CONFIGURACION y del ConfigStore de Oracle contra una base REAL (feature 044, US4,
// T059). Cubre: alta sin token, token obligatorio si la clave existe (-20143), conflicto (dos
// pestañas y DOS escritores simultáneos con barrera), `tokens`, `ck_config_clave` / shape guard,
// acentos, y el refresco del store (solo relee la clave que cambió).
//
// BORRA y recrea las filas de TM_CONFIGURACION: guarda lo que había al empezar y lo restaura al final.
// Uso: node --env-file=.env.db-dev --import ./scripts/_conexion.js scripts/probar-pkg-configuracion.js
import { readDbEmpleadosConfig } from '../src/db/config-empleados.js';
import { crearPool } from '../src/db/pool.js';
import { llamarPackage } from '../src/db/llamar-package.js';
import { createOracleConfigStore } from '../src/db/oracle-config-store.js';
import { ConflictoConcurrenciaError, TokenRequeridoError, FormaInvalidaError } from '../src/db/errores.js';
import { crearRunner } from './_prueba.js';

const { check, seccion, rechaza, resumen } = crearRunner();

const pool = crearPool({ config: readDbEmpleadosConfig(process.env) });
const llamar = (llamada) => pool.ejecutar((conn, driver) => llamarPackage(conn, driver, llamada));

const guardar = (clave, valor, token, usuario = 'PRUEBA') => llamar({
  procedimiento: 'PKG_CONFIGURACION.guardar',
  entradas: { p_clave: clave, p_valor: { clob: typeof valor === 'string' ? valor : JSON.stringify(valor) }, p_esperado_token: token, p_usuario: usuario },
  salidas: { p_resultado: 'clob', p_conflicto: 'boolean' },
});
const obtener = async (clave) => {
  const r = await llamar({
    procedimiento: 'PKG_CONFIGURACION.obtener',
    entradas: { p_clave: clave },
    salidas: { p_resultado: 'clob', p_encontrado: 'boolean' },
  });
  return r.p_encontrado ? JSON.parse(r.p_resultado) : null;
};
const tokens = async () => JSON.parse((await llamar({ procedimiento: 'PKG_CONFIGURACION.tokens', salidas: { p_resultado: 'clob' } })).p_resultado);

// Respaldo de lo que haya (la base de desarrollo puede tener configuración migrada).
const respaldo = await pool.ejecutar(async (conn, driver) => {
  const r = await conn.execute(
    'SELECT clave, valor, actualizado_por FROM tm_configuracion',
    [],
    { outFormat: driver.OUT_FORMAT_OBJECT, fetchInfo: { VALOR: { type: driver.STRING } } },
  );
  return r.rows;
});
const limpiar = () => pool.ejecutar((conn) => conn.execute('DELETE FROM tm_configuracion'));

const ROLES = { rolPorDefecto: 'lector', mapeo: { RRHH_ADMIN: 'configurador', 'Jefe de Depósito ñ': 'editor' } };

try {
  await limpiar();

  seccion('alta, lectura y token');
  check('clave sin fila → no encontrada', (await obtener('roles')) === null);
  const alta = await guardar('roles', ROLES, null);
  const t1 = JSON.parse(alta.p_resultado).token;
  check('alta SIN token funciona y devuelve token', !alta.p_conflicto && /^\d{4}-\d\d-\d\dT/.test(t1), t1);
  const leido = await obtener('roles');
  check('lectura idéntica (acentos y ñ incluidos)', JSON.stringify(leido.valor) === JSON.stringify(ROLES), JSON.stringify(leido.valor));
  check('el token leído es el del alta', leido.token === t1);
  const actualizadoPor = await pool.ejecutar(async (conn) => (await conn.execute("SELECT actualizado_por FROM tm_configuracion WHERE clave = 'roles'")).rows[0][0]);
  check('queda el usuario que guardó (actualizado_por)', actualizadoPor === 'PRUEBA');

  seccion('token obligatorio y conflicto');
  const errSinToken = await rechaza(() => guardar('roles', ROLES, null), TokenRequeridoError);
  check('clave existente SIN token → TokenRequeridoError (-20143)', errSinToken instanceof TokenRequeridoError, errSinToken?.message);
  const ok = await guardar('roles', { ...ROLES, rolPorDefecto: 'editor' }, t1);
  const t2 = JSON.parse(ok.p_resultado).token;
  check('con el token vigente se actualiza y cambia el token', !ok.p_conflicto && t2 !== t1);
  const viejo = await guardar('roles', { ...ROLES, rolPorDefecto: 'configurador' }, t1);
  check('con el token viejo → p_conflicto y no escribe', viejo.p_conflicto === true && (await obtener('roles')).valor.rolPorDefecto === 'editor');

  seccion('shape guard y ck_config_clave');
  const errClave = await rechaza(() => guardar('inventada', {}, null), FormaInvalidaError);
  check('clave desconocida → FormaInvalidaError (-20141)', errClave instanceof FormaInvalidaError, errClave?.message);
  const errJson = await rechaza(() => guardar('vacaciones', '{no es json', null), FormaInvalidaError);
  check('documento que no es JSON → FormaInvalidaError', errJson instanceof FormaInvalidaError, errJson?.message);
  const errArray = await rechaza(() => guardar('vacaciones', '[1,2]', null), FormaInvalidaError);
  check('documento que no es objeto → FormaInvalidaError', errArray instanceof FormaInvalidaError, errArray?.message);
  let errCheck = null;
  try {
    await pool.ejecutar((conn) => conn.execute("INSERT INTO tm_configuracion (clave, valor) VALUES ('otra', '{}')"));
  } catch (err) {
    errCheck = err;
  }
  check('ck_config_clave rechaza un INSERT directo con clave desconocida', errCheck !== null && /ORA-02290|CK_CONFIG_CLAVE/i.test(String(errCheck.message)), errCheck?.message);

  seccion('tokens');
  await guardar('servicio', { host: '10.0.0.5', port: 5005 }, null);
  const tk = await tokens();
  check('tokens devuelve solo las claves existentes', Object.keys(tk).sort().join(',') === 'roles,servicio', JSON.stringify(tk));
  check('el token de roles coincide con el de obtener', tk.roles === (await obtener('roles')).token);

  seccion('dos escritores simultáneos (barrera)');
  const base = await obtener('servicio');
  const ESCRITORES = 4;
  const resultados = await Promise.allSettled(Array.from({ length: ESCRITORES }, (_, i) => guardar('servicio', { host: `10.0.0.${10 + i}` }, base.token)));
  const exitos = resultados.filter((r) => r.status === 'fulfilled' && !r.value.p_conflicto).length;
  const conflictos = resultados.filter((r) => r.status === 'fulfilled' && r.value.p_conflicto).length;
  check(`de ${ESCRITORES} escritores con el mismo token gana exactamente uno`, exitos === 1 && conflictos === ESCRITORES - 1, `${exitos} éxitos, ${conflictos} conflictos`);

  seccion('ConfigStore de Oracle');
  const store = createOracleConfigStore({ pool });
  await store.refrescar();
  check('getters síncronos tras refrescar', store.rolesConfig.mapear('Jefe de Depósito ñ') === 'editor' && store.rolesConfig.rolPorDefecto === 'editor');
  const { token: tRoles } = await store.obtener('roles');
  // Otra "pestaña" (otro store) guarda antes.
  const otro = createOracleConfigStore({ pool });
  await otro.refrescar();
  await otro.guardar('roles', { ...ROLES, rolPorDefecto: 'lector' }, (await otro.obtener('roles')).token, 'OTRO');
  const errStore = await rechaza(() => store.guardar('roles', ROLES, tRoles), ConflictoConcurrenciaError);
  check('store: guardar con token vencido → ConflictoConcurrenciaError', errStore instanceof ConflictoConcurrenciaError, errStore?.message);
  await store.refrescar();
  check('store: tras refrescar ve el guardado del otro', store.rolesConfig.rolPorDefecto === 'lector');
} finally {
  // Restaurar lo que había.
  await limpiar();
  for (const fila of respaldo) {
    // eslint-disable-next-line no-await-in-loop
    await pool.ejecutar((conn) => conn.execute(
      'INSERT INTO tm_configuracion (clave, valor, actualizado_por) VALUES (:c, :v, :u)',
      { c: fila.CLAVE, v: fila.VALOR, u: fila.ACTUALIZADO_POR },
    ));
  }
  await pool.cerrar();
}

process.exitCode = resumen();
