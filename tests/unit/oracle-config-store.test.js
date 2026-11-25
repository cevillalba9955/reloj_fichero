import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createOracleConfigStore } from '../../src/db/oracle-config-store.js';
import { ejecutarEnContexto, errorDeBase } from '../../src/db/contexto-solicitud.js';
import { BaseNoDisponibleError, ConflictoConcurrenciaError } from '../../src/db/errores.js';
import { ConfiguracionFaltanteError } from '../../src/config/config-store-comun.js';

// feature 044 (US4, T058) — ConfigStore sobre PKG_CONFIGURACION con conexión falsa: getters
// SÍNCRONOS tras refrescar(), relectura solo de la clave cuyo token cambió, escritura con token,
// conflicto y base caída (sin servir configuración vieja).

const driver = { BIND_OUT: 'OUT', DB_TYPE_CLOB: 'CLOB', DB_TYPE_VARCHAR: 'VARCHAR', DB_TYPE_NUMBER: 'NUMBER' };

const CATEGORIAS = {
  esquemaSemanal: ['lunes', 'martes'],
  modalidades: {
    mensual: {
      tipo: 'Mensual',
      aperturaOficial: '07:00',
      cierreOficial: '16:00',
      margenAperturaMin: 30,
      margenCierreMin: 30,
      ventanaApertura: ['05:00', '12:00'],
      ventanaCierre: ['12:00', '23:59'],
    },
  },
  categorias: { ADMIN: { modalidad: 'mensual' } },
};
const MOTIVOS = { motivos: [{ id: 'enfermedad', etiqueta: 'Enfermedad', tipoPago: 'Paga', activo: true }] };
const VACACIONES = { incrementoAnual: { mes: 10, dia: 1 }, escalaAntiguedad: [{ aniosMinimos: 0, dias: 14 }, { aniosMinimos: 5, dias: 21 }] };
const ROLES = { rolPorDefecto: 'lector', mapeo: { RRHH_ADMIN: 'configurador' } };

// Base falsa en memoria: { clave: { valor, token } }.
function baseFalsa(inicial = {}) {
  const filas = new Map(Object.entries(inicial));
  const llamadas = [];
  let caida = false;
  let version = 100;
  const pool = {
    ejecutar: async (fn) => {
      if (caida) throw new BaseNoDisponibleError('conexion');
      return fn({
        execute: async (sql, binds) => {
          const proc = /(PKG_[A-Z_]+\.[a-z_]+)\(/.exec(sql)[1];
          llamadas.push({ proc, binds });
          if (proc === 'PKG_CONFIGURACION.tokens') {
            return { outBinds: { p_resultado: JSON.stringify(Object.fromEntries([...filas].map(([k, v]) => [k, v.token]))) } };
          }
          if (proc === 'PKG_CONFIGURACION.obtener') {
            const f = filas.get(binds.p_clave);
            return { outBinds: f ? { p_resultado: JSON.stringify(f), p_encontrado: 1 } : { p_resultado: null, p_encontrado: 0 } };
          }
          if (proc === 'PKG_CONFIGURACION.guardar') {
            const f = filas.get(binds.p_clave);
            if (f && f.token !== binds.p_esperado_token) return { outBinds: { p_resultado: null, p_conflicto: 1 } };
            version += 1;
            const token = `T${version}`;
            filas.set(binds.p_clave, { valor: JSON.parse(binds.p_valor.val), token });
            return { outBinds: { p_resultado: JSON.stringify({ token }), p_conflicto: 0 } };
          }
          throw new Error(`proc inesperado ${proc}`);
        },
      }, driver);
    },
  };
  return {
    pool,
    filas,
    llamadas,
    leidas: () => llamadas.filter((l) => l.proc === 'PKG_CONFIGURACION.obtener').map((l) => l.binds.p_clave),
    caer: (v = true) => { caida = v; },
    // Otro proceso guarda directamente.
    externo: (clave, valor) => { version += 1; filas.set(clave, { valor, token: `T${version}` }); },
  };
}

const completa = () => baseFalsa({
  categorias: { valor: CATEGORIAS, token: 'C1' },
  'motivos-ausencia': { valor: MOTIVOS, token: 'M1' },
  vacaciones: { valor: VACACIONES, token: 'V1' },
  roles: { valor: ROLES, token: 'R1' },
  servicio: { valor: { host: '10.0.0.5', resumenPeriodo: 'QUINCENAL' }, token: 'S1' },
});

test('antes de refrescar, los getters NO sirven nada (base no consultada todavía)', () => {
  const store = createOracleConfigStore({ pool: completa().pool });
  assert.throws(() => store.rolesConfig.mapear('RRHH_ADMIN'), BaseNoDisponibleError);
  // la vista de esquemaSemanal se puede capturar sin cargar (el servicio la toma al construirse)
  const vista = store.categoriasConfig.esquemaSemanal;
  assert.ok(vista);
});

test('tras refrescar(), getters síncronos con la misma interfaz que el modo archivo', async () => {
  const store = createOracleConfigStore({ pool: completa().pool });
  const vista = store.categoriasConfig.esquemaSemanal; // capturada ANTES de cargar
  await store.refrescar();
  assert.equal(store.categoriasConfig.resolverModalidadPorCategoria('ADMIN').tipo, 'Mensual');
  assert.ok(store.categoriasConfig.modalidades.has('mensual'));
  assert.ok(store.categoriasConfig.categorias.has('ADMIN'));
  assert.equal(vista.has(1), true, 'lunes');
  assert.equal(vista.has(3), false, 'miércoles');
  assert.deepEqual([...vista].sort(), [1, 2]);
  assert.equal(store.motivosAusenciaConfig.resolverMotivoActivo('enfermedad').etiqueta, 'Enfermedad');
  assert.equal(store.motivosAusenciaConfig.listarActivos().length, 1);
  assert.deepEqual(store.vacacionesConfig.incrementoAnual, { mes: 10, dia: 1 });
  assert.equal(store.vacacionesConfig.escalaAntiguedad.length, 2);
  assert.equal(store.rolesConfig.mapear('RRHH_ADMIN'), 'configurador');
  assert.equal(store.rolesConfig.rolPorDefecto, 'lector');
  assert.equal(store.modoResumenPeriodo, 'QUINCENAL');
});

test('refrescar() relee SOLO las claves cuyo token cambió', async () => {
  const base = completa();
  const store = createOracleConfigStore({ pool: base.pool });
  await store.refrescar();
  assert.equal(base.leidas().length, 5);

  await store.refrescar();
  assert.equal(base.leidas().length, 5, 'sin cambios: solo el SELECT de tokens');

  base.externo('roles', { rolPorDefecto: 'editor', mapeo: {} });
  await store.refrescar();
  assert.deepEqual(base.leidas().slice(5), ['roles'], 'solo se relee la clave que cambió');
  assert.equal(store.rolesConfig.mapear('cualquiera'), 'editor', 'el guardado de otro proceso se ve en el request siguiente');
});

test('claves ausentes: roles y servicio caen a sus defaults; categorías faltante es un error claro', async () => {
  const store = createOracleConfigStore({ pool: baseFalsa().pool });
  await store.refrescar();
  assert.equal(store.rolesConfig.mapear('X'), store.rolesConfig.rolPorDefecto);
  assert.equal(store.modoResumenPeriodo, 'MENSUAL');
  assert.throws(() => store.categoriasConfig.resolverModalidadPorCategoria('ADMIN'), ConfiguracionFaltanteError);
});

test('obtener devuelve documento + token; guardar envía el token y deja el snapshot al día', async () => {
  const base = completa();
  const store = createOracleConfigStore({ pool: base.pool });
  await store.refrescar();
  const { valor, token } = await store.obtener('roles');
  assert.deepEqual(valor, ROLES);
  assert.equal(token, 'R1');

  const r = await store.guardar('roles', { rolPorDefecto: 'editor', mapeo: {} }, token, 'RRHH_ADMIN');
  const g = base.llamadas.find((l) => l.proc === 'PKG_CONFIGURACION.guardar').binds;
  assert.equal(g.p_esperado_token, 'R1');
  assert.equal(g.p_usuario, 'RRHH_ADMIN');
  assert.notEqual(r.token, 'R1');
  assert.equal(store.rolesConfig.rolPorDefecto, 'editor', 'sin esperar otro refresco');

  const antes = base.leidas().length;
  await store.refrescar();
  assert.equal(base.leidas().length, antes, 'el token propio ya estaba anotado: no relee');
});

test('obtener de una clave sin fila → { valor: null, token: null } (el primer guardado es un alta)', async () => {
  const store = createOracleConfigStore({ pool: baseFalsa().pool });
  assert.deepEqual(await store.obtener('servicio'), { valor: null, token: null });
  const { token } = await store.guardar('servicio', { host: 'x' }, null);
  assert.ok(token);
});

test('guardar con token vencido → ConflictoConcurrenciaError registrado en el contexto (409) y no se pisa', async () => {
  const base = completa();
  const store = createOracleConfigStore({ pool: base.pool });
  await ejecutarEnContexto(async () => {
    const { token } = await store.obtener('motivos-ausencia');
    base.externo('motivos-ausencia', { motivos: [] });
    await assert.rejects(() => store.guardar('motivos-ausencia', MOTIVOS, token), ConflictoConcurrenciaError);
    assert.ok(errorDeBase() instanceof ConflictoConcurrenciaError);
  });
  assert.deepEqual(base.filas.get('motivos-ausencia').valor, { motivos: [] }, 'se conserva lo del otro usuario');
});

test('base caída: refrescar lanza BaseNoDisponibleError y los getters dejan de servir el snapshot viejo', async () => {
  const base = completa();
  const store = createOracleConfigStore({ pool: base.pool });
  await store.refrescar();
  assert.equal(store.rolesConfig.mapear('RRHH_ADMIN'), 'configurador');

  base.caer();
  await assert.rejects(() => store.refrescar(), BaseNoDisponibleError);
  assert.throws(() => store.rolesConfig.mapear('RRHH_ADMIN'), BaseNoDisponibleError);
  assert.throws(() => store.modoResumenPeriodo, BaseNoDisponibleError);

  base.caer(false);
  await store.refrescar();
  assert.equal(store.rolesConfig.mapear('RRHH_ADMIN'), 'configurador', 'vuelve a servir tras un refresco exitoso');
});
