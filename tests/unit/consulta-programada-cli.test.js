import { test } from 'node:test';
import assert from 'node:assert/strict';
import { parseCliArgs, InvalidArgsError, createRosterProvider } from '../../src/cli/consulta-programada.js';
import { ConfiguracionPadronInvalidaError } from '../../src/db/oracle-roster-config.js';

// Los tests pasan `env` explícito (normalmente `{}`) para ser herméticos.
// feature 044 (US4/US6): los parámetros editables salen del documento `servicio` de la base
// (`servicioBase`) con precedencia argumento CLI > base > default; las FICHADAS_* de esos
// parámetros ya no se leen (solo generan un aviso si difieren).

test('parseCliArgs: exige host (ni --host ni en la configuración de la base)', () => {
  assert.throws(() => parseCliArgs([], {}), InvalidArgsError);
  assert.throws(() => parseCliArgs([], {}, { servicioBase: { port: 5005 } }), /página Configuración/);
});

test('parseCliArgs: aplica los defaults de FR-002 y del adapter placeholder del padrón', () => {
  const options = parseCliArgs(['--host', '192.168.1.82'], {});
  assert.equal(options.host, '192.168.1.82');
  assert.equal(options.port, 5005);
  assert.equal(options.padron, 'archivo');
  assert.equal(options.logDir, './logs');
  assert.equal(options.timeoutMs, 5000);
  assert.equal(options.tickIntervalMs, 5 * 60 * 1000);
  assert.equal(options.statusIntervalMs, 60 * 1000);
  assert.equal(options.fullHandshake, false);
  assert.deepEqual(options.checkpoints, {
    entrada: { horaEsperada: '07:00', duracionMinutos: 30 },
  });
});

test('parseCliArgs: permite sobreescribir la hora y la duración de la ventana de entrada por CLI', () => {
  const options = parseCliArgs([
    '--host', '192.168.1.82',
    '--entrada-hora', '08:00',
    '--entrada-duracion', '15',
  ], {});
  assert.deepEqual(options.checkpoints, {
    entrada: { horaEsperada: '08:00', duracionMinutos: 15 },
  });
});

test('parseCliArgs: rechaza --entrada-duracion no numérico', () => {
  assert.throws(
    () => parseCliArgs(['--host', '192.168.1.82', '--entrada-duracion', 'abc'], {}),
    InvalidArgsError
  );
});

test('parseCliArgs: rechaza --port no numérico', () => {
  assert.throws(() => parseCliArgs(['--host', '192.168.1.82', '--port', 'abc'], {}), InvalidArgsError);
});

// ---- Parámetros desde la base (documento `servicio`, feature 044) ----

test('parseCliArgs: toma host y parámetros del documento servicio de la base cuando no se pasan por CLI', () => {
  const servicioBase = {
    host: '10.0.0.5',
    port: 6000,
    timeoutMs: 8000,
    tickIntervalMs: 120000,
    statusIntervalMs: 30000,
    entradaHora: '06:30',
    entradaDuracion: 10,
  };
  const options = parseCliArgs([], { FICHADAS_LOG_DIR: './otros-logs' }, { servicioBase });
  assert.equal(options.host, '10.0.0.5');
  assert.equal(options.port, 6000);
  assert.equal(options.timeoutMs, 8000);
  assert.equal(options.tickIntervalMs, 120000);
  assert.equal(options.statusIntervalMs, 30000);
  assert.equal(options.logDir, './otros-logs', 'el directorio de logs sigue en el entorno (arranque)');
  assert.deepEqual(options.checkpoints, {
    entrada: { horaEsperada: '06:30', duracionMinutos: 10 },
  });
});

test('parseCliArgs: el argumento CLI tiene precedencia sobre la base', () => {
  const servicioBase = { host: '10.0.0.5', port: 6000, entradaHora: '06:30' };
  const options = parseCliArgs(['--host', '192.168.1.82', '--port', '7000', '--entrada-hora', '09:00'], {}, { servicioBase });
  assert.equal(options.host, '192.168.1.82', 'la IP del CLI gana');
  assert.equal(options.port, 7000, 'el puerto del CLI gana');
  assert.equal(options.checkpoints.entrada.horaEsperada, '09:00', 'la hora del CLI gana');
});

test('parseCliArgs: las FICHADAS_* del entorno ya no se usan; si difieren, avisan', () => {
  const options = parseCliArgs([], { FICHADAS_HOST: '10.9.9.9', FICHADAS_PORT: '6000' }, { servicioBase: { host: '10.0.0.5' } });
  assert.equal(options.host, '10.0.0.5', 'rige la base, no el .env viejo');
  assert.equal(options.port, 5005, 'FICHADAS_PORT no se lee: default');
  assert.equal(options.avisos.length, 2);
  assert.ok(options.avisos.every((a) => /ya no se usa/.test(a)));
  assert.throws(() => parseCliArgs([], { FICHADAS_HOST: '10.0.0.9' }), InvalidArgsError, 'FICHADAS_HOST ya no satisface el requerido');
});

test('parseCliArgs: un campo vacío o nulo en la base cae al default', () => {
  const options = parseCliArgs(['--host', '1.2.3.4'], {}, { servicioBase: { port: null, entradaHora: '' } });
  assert.equal(options.port, 5005);
  assert.equal(options.checkpoints.entrada.horaEsperada, '07:00');
});

test('parseCliArgs: valida los valores de la base (no numérico, puerto <= 0)', () => {
  assert.throws(() => parseCliArgs(['--host', '1.2.3.4'], {}, { servicioBase: { tickIntervalMs: 'xx' } }), InvalidArgsError);
  assert.throws(() => parseCliArgs(['--host', '1.2.3.4'], {}, { servicioBase: { port: 0 } }), InvalidArgsError);
});

test('parseCliArgs: fullHandshake sale de la base o de --full-handshake', () => {
  assert.equal(parseCliArgs(['--host', '1.2.3.4'], {}, { servicioBase: { fullHandshake: true } }).fullHandshake, true);
  assert.equal(parseCliArgs(['--host', '1.2.3.4', '--full-handshake'], {}).fullHandshake, true);
  assert.equal(parseCliArgs(['--host', '1.2.3.4'], { FICHADAS_FULL_HANDSHAKE: 'true' }).fullHandshake, false, 'la variable ya no se lee');
  assert.equal(parseCliArgs(['--host', '1.2.3.4'], {}).fullHandshake, false);
});

test('parseCliArgs: --tick-interval-ms por CLI se expone y valida', () => {
  const options = parseCliArgs(['--host', '1.2.3.4', '--tick-interval-ms', '90000'], {});
  assert.equal(options.tickIntervalMs, 90000);
  assert.throws(() => parseCliArgs(['--host', '1.2.3.4', '--tick-interval-ms', '-5'], {}), InvalidArgsError);
});

// ---- US3 / FR-013: selección del origen del padrón por configuración ----

test('parseCliArgs: --padron por defecto es "archivo"', () => {
  assert.equal(parseCliArgs(['--host', '192.168.1.82'], {}).padron, 'archivo');
});

test('parseCliArgs: acepta --padron oracle y FICHADAS_PADRON=oracle', () => {
  assert.equal(parseCliArgs(['--host', '1.2.3.4', '--padron', 'oracle'], {}).padron, 'oracle');
  assert.equal(parseCliArgs(['--host', '1.2.3.4'], { FICHADAS_PADRON: 'oracle' }).padron, 'oracle');
});

test('parseCliArgs: rechaza un padron desconocido (CLI o env)', () => {
  assert.throws(() => parseCliArgs(['--host', '1.2.3.4', '--padron', 'postgres'], {}), InvalidArgsError);
  assert.throws(() => parseCliArgs(['--host', '1.2.3.4'], { FICHADAS_PADRON: 'mysql' }), InvalidArgsError);
});

test('createRosterProvider: modo archivo usa el padrón del período guardado en la base (FR-013)', () => {
  const options = parseCliArgs(['--host', '192.168.1.82', '--padron', 'archivo'], {});
  const padronDeLaBase = { async getActiveEmployees() { return []; } };
  assert.equal(createRosterProvider(options, { env: {}, activeEmployeesProvider: padronDeLaBase }), padronDeLaBase);
  assert.throws(() => createRosterProvider(options, { env: {} }), /requiere el padrón de la base/);
});

test('createRosterProvider: modo oracle con env incompleto → fail-fast sin exponer la password (FR-005)', () => {
  const options = parseCliArgs(['--host', '192.168.1.82', '--padron', 'oracle'], {});
  try {
    createRosterProvider(options, { env: { RRHH_ORACLE_PASSWORD: 'S3cr3tPassw0rd' } });
    assert.fail('debió fallar por configuración incompleta');
  } catch (err) {
    assert.ok(err instanceof ConfiguracionPadronInvalidaError);
    assert.match(err.message, /RRHH_ORACLE_USER/);
    assert.ok(!/S3cr3tPassw0rd/.test(err.message));
  }
});
