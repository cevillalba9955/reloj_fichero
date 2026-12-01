import { test } from 'node:test';
import assert from 'node:assert/strict';
import { parseCliArgs, leerServicioConReintento, InvalidArgsError } from '../../src/cli/consulta-programada.js';
import {
  resolverParametrosServicio,
  aplicarCambiosServicio,
  ParametroServicioInvalidoError,
  parametrosPorDefecto,
} from '../../src/config/parametros-servicio.js';
import { BaseNoDisponibleError } from '../../src/db/errores.js';

// feature 044 (US4, T061, research.md R7) — Parámetros del servicio de fichadas desde la base:
// precedencia argumento CLI > base > default, aviso si una FICHADAS_* del entorno difiere, y
// reintento (sin abortar) si la base no responde al arrancar.

const BASE = {
  host: '10.0.0.5',
  port: 5010,
  timeoutMs: 7000,
  tickIntervalMs: 120000,
  statusIntervalMs: 30000,
  entradaHora: '06:30',
  entradaDuracion: 40,
  fullHandshake: true,
  resumenPeriodo: 'QUINCENAL',
};

test('base > default: sin argumentos ni entorno, rigen los valores guardados en la base', () => {
  const o = parseCliArgs([], {}, { servicioBase: BASE });
  assert.equal(o.host, '10.0.0.5');
  assert.equal(o.port, 5010);
  assert.equal(o.timeoutMs, 7000);
  assert.equal(o.tickIntervalMs, 120000);
  assert.equal(o.statusIntervalMs, 30000);
  assert.equal(o.fullHandshake, true);
  assert.deepEqual(o.checkpoints.entrada, { horaEsperada: '06:30', duracionMinutos: 40 });
  assert.deepEqual(o.avisos, []);
});

test('argumento CLI > base', () => {
  const o = parseCliArgs(['--host', '192.168.1.9', '--port', '6000', '--entrada-hora', '08:00'], {}, { servicioBase: BASE });
  assert.equal(o.host, '192.168.1.9');
  assert.equal(o.port, 6000);
  assert.equal(o.checkpoints.entrada.horaEsperada, '08:00');
  assert.equal(o.timeoutMs, 7000, 'lo no pasado por argumento sigue saliendo de la base');
});

test('documento parcial o inexistente: completa con los defaults', () => {
  const o = parseCliArgs([], {}, { servicioBase: { host: '10.0.0.5' } });
  assert.equal(o.port, 5005);
  assert.equal(o.tickIntervalMs, 5 * 60 * 1000);
  assert.equal(o.fullHandshake, false);
  assert.throws(() => parseCliArgs([], {}, { servicioBase: null }), (err) => err instanceof InvalidArgsError && /página Configuración/.test(err.message));
});

test('las FICHADAS_* del entorno ya NO se usan en modo base; si difieren se avisa', () => {
  const env = { FICHADAS_HOST: '10.9.9.9', FICHADAS_PORT: '5010', FICHADAS_TIMEOUT_MS: '1' };
  const o = parseCliArgs([], env, { servicioBase: BASE });
  assert.equal(o.host, '10.0.0.5', 'se usa el de la base, no el del .env viejo');
  assert.equal(o.timeoutMs, 7000);
  assert.equal(o.avisos.length, 2, 'FICHADAS_PORT coincide con la base: sin aviso');
  assert.ok(o.avisos.some((a) => a.startsWith('FICHADAS_HOST=10.9.9.9')));
  assert.ok(o.avisos.some((a) => a.startsWith('FICHADAS_TIMEOUT_MS=1')));
});

test('sin servicioBase (documento inexistente): argumento > default; las FICHADAS_* ya no cuentan (US6)', () => {
  const o = parseCliArgs(['--host', '10.1.1.1', '--port', '6000'], { FICHADAS_HOST: '10.9.9.9', FICHADAS_TIMEOUT_MS: '9000' });
  assert.equal(o.host, '10.1.1.1');
  assert.equal(o.port, 6000);
  assert.equal(o.timeoutMs, 5000, 'FICHADAS_TIMEOUT_MS ya no se lee');
  assert.equal(o.avisos.length, 2, 'avisa por las dos variables que difieren');
});

test('resolverParametrosServicio: aviso de booleano y resumen en el formato del .env', () => {
  const { parametros, avisos } = resolverParametrosServicio({
    base: { fullHandshake: true, resumenPeriodo: 'QUINCENAL' },
    env: { FICHADAS_FULL_HANDSHAKE: 'true', PRESENTISMO_RESUMEN_PERIODO: 'mensual' },
  });
  assert.equal(parametros.fullHandshake, true);
  assert.equal(avisos.length, 1);
  assert.match(avisos[0], /^PRESENTISMO_RESUMEN_PERIODO=mensual/);
});

test('aplicarCambiosServicio: valida, rechaza controlPort y campos desconocidos sin aplicar nada', () => {
  const nuevo = aplicarCambiosServicio({ host: 'a' }, { port: 6000 });
  assert.deepEqual(nuevo, { ...parametrosPorDefecto(), host: 'a', port: 6000 });
  assert.throws(() => aplicarCambiosServicio({}, { controlPort: 5006 }), (e) => e instanceof ParametroServicioInvalidoError && /campo desconocido/.test(e.message));
  assert.throws(() => aplicarCambiosServicio({}, { port: 70000 }), ParametroServicioInvalidoError);
  assert.throws(() => aplicarCambiosServicio({}, { timeoutMs: 9000, entradaHora: '25:99' }), /entradaHora/);
});

test('leerServicioConReintento: si la base no responde avisa y reintenta, sin abortar', async () => {
  let intentos = 0;
  const esperas = [];
  const mensajes = [];
  const valor = await leerServicioConReintento({
    obtener: async () => {
      intentos += 1;
      if (intentos < 3) throw new BaseNoDisponibleError('conexion');
      return { valor: BASE, token: 'T' };
    },
    esperar: async (ms) => { esperas.push(ms); },
    print: (m) => mensajes.push(m),
    demoraMs: 5000,
  });
  assert.deepEqual(valor, BASE);
  assert.equal(intentos, 3);
  assert.deepEqual(esperas, [5000, 5000]);
  assert.equal(mensajes.length, 2);
  assert.ok(!mensajes.some((m) => /password|contraseña/i.test(m)));
});

test('leerServicioConReintento: un error que no es de conexión se propaga', async () => {
  await assert.rejects(
    () => leerServicioConReintento({ obtener: async () => { throw new Error('bug'); }, esperar: async () => {} }),
    /bug/,
  );
});
