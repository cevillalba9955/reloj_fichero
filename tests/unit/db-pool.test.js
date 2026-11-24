import { test } from 'node:test';
import assert from 'node:assert/strict';
import { crearPool } from '../../src/db/pool.js';
import { BaseNoDisponibleError, TokenRequeridoError } from '../../src/db/errores.js';
import { ejecutarEnContexto, errorDeBase } from '../../src/db/contexto-solicitud.js';

// feature 044 (T012) — Pool perezoso de node-oracledb: ejecutar(fn) hace commit
// o rollback, cierra la conexión, traduce errores y no cachea una creación fallida.

const config = { user: 'db_empleados', password: 'secreto-xyz', connectString: 'oracle.local:1522/FREEPDB1', poolMin: 1, poolMax: 4, callTimeoutMs: 5000 };

function driverFalso({ falloCrear = null, falloConexion = null } = {}) {
  const log = { createPool: 0, commit: 0, rollback: 0, close: 0, poolClose: 0, opciones: null };
  const conn = {
    commit: async () => { log.commit += 1; },
    rollback: async () => { log.rollback += 1; },
    close: async () => { log.close += 1; },
  };
  const pool = {
    getConnection: async () => {
      if (falloConexion) throw falloConexion;
      return conn;
    },
    close: async () => { log.poolClose += 1; },
  };
  const driver = {
    createPool: async (opciones) => {
      log.createPool += 1;
      log.opciones = opciones;
      if (falloCrear) throw falloCrear;
      return pool;
    },
  };
  return { driver, log, conn };
}

const ora = (num, msg) => Object.assign(new Error(`ORA-${String(num).padStart(5, '0')}: ${msg}`), { errorNum: num });

test('no crea el pool hasta el primer uso', async () => {
  const { driver, log } = driverFalso();
  const pool = crearPool({ config, cargarDriver: async () => driver });
  assert.equal(log.createPool, 0);
  await pool.ejecutar(async () => 1);
  assert.equal(log.createPool, 1);
});

test('ejecutar: devuelve el valor, hace commit, cierra la conexión y pasa conn y driver a fn', async () => {
  const { driver, log, conn } = driverFalso();
  const pool = crearPool({ config, cargarDriver: async () => driver });
  const valor = await pool.ejecutar(async (c, d) => {
    assert.equal(c, conn);
    assert.equal(d, driver);
    return 42;
  });
  assert.equal(valor, 42);
  assert.deepEqual([log.commit, log.rollback, log.close], [1, 0, 1]);
});

test('el pool se crea con las opciones de la config y la conexión recibe callTimeout', async () => {
  const { driver, log, conn } = driverFalso();
  const pool = crearPool({ config, cargarDriver: async () => driver });
  await pool.ejecutar(async () => {});
  assert.equal(log.opciones.user, 'db_empleados');
  assert.equal(log.opciones.connectString, 'oracle.local:1522/FREEPDB1');
  assert.equal(log.opciones.poolMin, 1);
  assert.equal(log.opciones.poolMax, 4);
  assert.equal(conn.callTimeout, 5000);
});

test('error en fn: rollback sin commit, cierra la conexión y traduce el error', async () => {
  const { driver, log } = driverFalso();
  const pool = crearPool({ config, cargarDriver: async () => driver });
  await assert.rejects(
    () => pool.ejecutar(async () => { throw ora(20103, JSON.stringify({ error: 'token', mensaje: 'falta token' })); }),
    (err) => err instanceof TokenRequeridoError,
  );
  assert.deepEqual([log.commit, log.rollback, log.close], [0, 1, 1]);
});

test('si el rollback falla, igual cierra la conexión y reporta el error original', async () => {
  const { driver, log, conn } = driverFalso();
  conn.rollback = async () => { throw new Error('rollback roto'); };
  const pool = crearPool({ config, cargarDriver: async () => driver });
  await assert.rejects(() => pool.ejecutar(async () => { throw new RangeError('original'); }), (err) => err instanceof RangeError && err.message === 'original');
  assert.equal(log.close, 1);
});

test('creación del pool fallida → BaseNoDisponibleError y NO se cachea el fallo', async () => {
  let fallar = true;
  const { driver, log } = driverFalso();
  const original = driver.createPool;
  driver.createPool = async (o) => {
    if (fallar) { log.createPool += 1; throw ora(12541, 'TNS:no listener'); }
    return original(o);
  };
  const pool = crearPool({ config, cargarDriver: async () => driver });
  await assert.rejects(() => pool.ejecutar(async () => 1), (err) => err instanceof BaseNoDisponibleError);
  fallar = false;
  assert.equal(await pool.ejecutar(async () => 7), 7);
});

test('getConnection fallida → BaseNoDisponibleError', async () => {
  const { driver } = driverFalso({ falloConexion: ora(12541, 'TNS:no listener') });
  const pool = crearPool({ config, cargarDriver: async () => driver });
  await assert.rejects(() => pool.ejecutar(async () => 1), (err) => err instanceof BaseNoDisponibleError && err.categoria === 'conexion');
});

test('llamadas concurrentes comparten un único createPool', async () => {
  const { driver, log } = driverFalso();
  const pool = crearPool({ config, cargarDriver: async () => driver });
  await Promise.all([pool.ejecutar(async () => 1), pool.ejecutar(async () => 2), pool.ejecutar(async () => 3)]);
  assert.equal(log.createPool, 1);
});

test('el error de base queda registrado en el contexto del request (el router lo prioriza)', async () => {
  const { driver } = driverFalso({ falloConexion: ora(12541, 'TNS:no listener') });
  const pool = crearPool({ config, cargarDriver: async () => driver });
  await ejecutarEnContexto(async () => {
    await assert.rejects(() => pool.ejecutar(async () => 1));
    assert.ok(errorDeBase() instanceof BaseNoDisponibleError);
  });
});

test('un error de forma no se registra como error de base', async () => {
  const { driver } = driverFalso();
  const pool = crearPool({ config, cargarDriver: async () => driver });
  await ejecutarEnContexto(async () => {
    await assert.rejects(() => pool.ejecutar(async () => { throw ora(20101, JSON.stringify({ error: 'forma', mensaje: 'x' })); }));
    assert.equal(errorDeBase(), null);
  });
});

test('cerrar(): cierra el pool; sin pool creado no falla; es idempotente', async () => {
  const sinUso = crearPool({ config, cargarDriver: async () => driverFalso().driver });
  await sinUso.cerrar();

  const { driver, log } = driverFalso();
  const pool = crearPool({ config, cargarDriver: async () => driver });
  await pool.ejecutar(async () => 1);
  await pool.cerrar();
  await pool.cerrar();
  assert.equal(log.poolClose, 1);
});

test('el error de conexión no filtra la contraseña ni la cadena de conexión', async () => {
  const { driver } = driverFalso({ falloConexion: ora(1017, 'invalid credential db_empleados/secreto-xyz@oracle.local:1522/FREEPDB1') });
  const pool = crearPool({ config, cargarDriver: async () => driver });
  await assert.rejects(() => pool.ejecutar(async () => 1), (err) => {
    assert.ok(!err.message.includes('secreto-xyz'));
    assert.ok(!err.message.includes('oracle.local'));
    return true;
  });
});
