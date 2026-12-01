import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createOraclePresentismoRepository } from '../../src/db/oracle-presentismo-repository.js';
import { ejecutarEnContexto } from '../../src/db/contexto-solicitud.js';
import { BaseNoDisponibleError, ConflictoConcurrenciaError, FormaInvalidaError } from '../../src/db/errores.js';
import { assertCumplePuerto } from '../../src/presentismo/ports/index.js';

// feature 044 (US3, T034) — PresentismoRepository sobre Oracle con una conexión falsa: mapeo de
// los métodos del puerto a PKG_PRESENTISMO, token de concurrencia optimista transportado por el
// contexto del request, validaciones previas (motivo) y errores.

const driver = { BIND_OUT: 'OUT', DB_TYPE_CLOB: 'CLOB', DB_TYPE_VARCHAR: 'VARCHAR', DB_TYPE_NUMBER: 'NUMBER' };

// Pool falso: `respuestas[procedimiento](binds)` devuelve los outBinds; cada llamada queda en `llamadas`.
function poolFalso(respuestas = {}) {
  const llamadas = [];
  return {
    llamadas,
    ultima: (proc) => [...llamadas].reverse().find((l) => l.proc === proc),
    ejecutar: async (fn) => fn({
      execute: async (sql, binds) => {
        const proc = /(PKG_[A-Z_]+\.[a-z_]+)\(/.exec(sql)[1];
        llamadas.push({ proc, sql, binds });
        const responder = respuestas[proc];
        return { outBinds: responder ? responder(binds) : {} };
      },
    }, driver),
  };
}

const crear = (respuestas) => {
  const pool = poolFalso(respuestas);
  return { pool, repo: createOraclePresentismoRepository({ pool }) };
};

const CAL = { periodo: '202607', dias: [{ fecha: '2026-07-01' }], cerrado: false };

test('cumple el puerto PresentismoRepository', () => {
  assert.ok(assertCumplePuerto('PresentismoRepository', crear().repo));
});

test('cargarCalendario: devuelve el calendario; null si no existe', async () => {
  const { repo } = crear({
    'PKG_PRESENTISMO.cargar_calendario': (b) => (b.p_periodo === '202607'
      ? { p_resultado: JSON.stringify({ calendario: CAL, token: 'T1' }), p_encontrado: 1 }
      : { p_resultado: null, p_encontrado: 0 }),
  });
  assert.deepEqual(await repo.cargarCalendario('202607'), CAL);
  assert.equal(await repo.cargarCalendario('202608'), null);
});

test('un período con formato inválido falla antes de llamar a la base', async () => {
  const { repo, pool } = crear();
  await assert.rejects(() => repo.cargarCalendario('2026-07'), (e) => e instanceof FormaInvalidaError);
  await assert.rejects(() => repo.guardarCalendario({ periodo: 'xx', dias: [] }), (e) => e instanceof FormaInvalidaError);
  assert.equal(pool.llamadas.length, 0);
});

test('guardarCalendario envía el token de la carga del MISMO request, aunque el objeto sea nuevo', async () => {
  const { repo, pool } = crear({
    'PKG_PRESENTISMO.cargar_calendario': () => ({ p_resultado: JSON.stringify({ calendario: CAL, token: 'T1' }), p_encontrado: 1 }),
    'PKG_PRESENTISMO.guardar_calendario': () => ({ p_resultado: JSON.stringify({ token: 'T2' }), p_conflicto: 0 }),
  });
  await ejecutarEnContexto(async () => {
    const actual = await repo.cargarCalendario('202607');
    // El dominio reconstruye el calendario: con spread o directamente un objeto nuevo.
    await repo.guardarCalendario({ ...actual, cerrado: true });
    assert.equal(pool.ultima('PKG_PRESENTISMO.guardar_calendario').binds.p_esperado_token, 'T1');
    // Un segundo guardado del mismo request usa el token que devolvió el primero (no se auto-conflictúa).
    await repo.guardarCalendario({ periodo: '202607', dias: [], cerrado: false });
    assert.equal(pool.ultima('PKG_PRESENTISMO.guardar_calendario').binds.p_esperado_token, 'T2');
  });
  const enviado = JSON.parse(pool.ultima('PKG_PRESENTISMO.guardar_calendario').binds.p_calendario.val);
  assert.equal(enviado.periodo, '202607');
  assert.ok(!('token' in enviado) && !('__token' in enviado), 'el token nunca se persiste dentro del calendario');
});

test('calendario nuevo (sin carga previa): sin token esperado; el token devuelto queda anotado', async () => {
  const { repo, pool } = crear({
    'PKG_PRESENTISMO.guardar_calendario': () => ({ p_resultado: JSON.stringify({ token: 'N1' }), p_conflicto: 0 }),
  });
  await ejecutarEnContexto(async () => {
    await repo.guardarCalendario(CAL);
    assert.equal(pool.ultima('PKG_PRESENTISMO.guardar_calendario').binds.p_esperado_token, null);
    await repo.guardarCalendario(CAL);
    assert.equal(pool.ultima('PKG_PRESENTISMO.guardar_calendario').binds.p_esperado_token, 'N1');
  });
});

test('conflicto del package → ConflictoConcurrenciaError y el token no avanza', async () => {
  const { repo, pool } = crear({
    'PKG_PRESENTISMO.cargar_calendario': () => ({ p_resultado: JSON.stringify({ calendario: CAL, token: 'VIEJO' }), p_encontrado: 1 }),
    'PKG_PRESENTISMO.guardar_calendario': () => ({ p_resultado: null, p_conflicto: 1 }),
  });
  await ejecutarEnContexto(async () => {
    const actual = await repo.cargarCalendario('202607');
    await assert.rejects(() => repo.guardarCalendario(actual), (e) => e instanceof ConflictoConcurrenciaError);
    await assert.rejects(() => repo.guardarCalendario(actual), (e) => e instanceof ConflictoConcurrenciaError);
    assert.equal(pool.ultima('PKG_PRESENTISMO.guardar_calendario').binds.p_esperado_token, 'VIEJO');
  });
});

test('requests concurrentes: cada uno guarda con SU token', async () => {
  let n = 0;
  const { repo, pool } = crear({
    'PKG_PRESENTISMO.cargar_calendario': () => { n += 1; return { p_resultado: JSON.stringify({ calendario: CAL, token: `T${n}` }), p_encontrado: 1 }; },
    'PKG_PRESENTISMO.guardar_calendario': () => ({ p_resultado: JSON.stringify({ token: 'X' }), p_conflicto: 0 }),
  });
  const pausa = (ms) => new Promise((r) => setTimeout(r, ms));
  await Promise.all([
    ejecutarEnContexto(async () => { const c = await repo.cargarCalendario('202607'); await pausa(15); await repo.guardarCalendario(c); }),
    ejecutarEnContexto(async () => { await pausa(5); const c = await repo.cargarCalendario('202607'); await repo.guardarCalendario(c); }),
  ]);
  const tokens = pool.llamadas.filter((l) => l.proc === 'PKG_PRESENTISMO.guardar_calendario').map((l) => l.binds.p_esperado_token).sort();
  assert.deepEqual(tokens, ['T1', 'T2']);
});

test('listarPeriodos devuelve YYYYMM ascendentes', async () => {
  const { repo } = crear({ 'PKG_PRESENTISMO.listar_periodos': () => ({ p_resultado: '["202606","202607"]' }) });
  assert.deepEqual(await repo.listarPeriodos(), ['202606', '202607']);
});

test('correcciones: alta (vigente), lectura filtrada por legajo y reversión', async () => {
  const { repo, pool } = crear({
    'PKG_PRESENTISMO.listar_correcciones': () => ({ p_resultado: '[{"legajo":1,"fecha":"2026-07-10","vigente":true,"valorCorregido":480}]' }),
    'PKG_PRESENTISMO.revertir_correccion': () => ({ p_encontrada: 1 }),
  });
  await repo.guardarCorreccion({ periodo: '202607', legajo: 1, fecha: '2026-07-10', valorCorregido: 480, motivo: 'olvido' });
  const enviada = JSON.parse(pool.ultima('PKG_PRESENTISMO.guardar_correccion').binds.p_correccion.val);
  assert.equal(enviada.vigente, true);
  assert.equal(enviada.motivo, 'olvido');
  assert.equal(enviada.valorCorregido, 480);

  const lista = await repo.listarCorrecciones('202607', 1);
  assert.equal(lista.length, 1);
  assert.equal(await repo.listarCorrecciones('202607', 2).then((l) => l.length), 0, 'filtro por legajo en memoria');
  // T103: siempre se consulta el período completo (p_legajo NULL) y se filtra en JS.
  assert.equal(pool.ultima('PKG_PRESENTISMO.listar_correcciones').binds.p_legajo, null);
  await repo.listarCorrecciones('202607');
  assert.equal(pool.ultima('PKG_PRESENTISMO.listar_correcciones').binds.p_legajo, null);

  await repo.revertirCorreccion('202607', 1, '2026-07-10');
  const rev = pool.ultima('PKG_PRESENTISMO.revertir_correccion').binds;
  assert.deepEqual([rev.p_periodo, rev.p_legajo, rev.p_fecha], ['202607', 1, '2026-07-10']);
});

test('rechaza corrección, pausa y justificación sin motivo ANTES de llamar a la base', async () => {
  const { repo, pool } = crear();
  await assert.rejects(() => repo.guardarCorreccion({ periodo: '202607', legajo: 1, fecha: '2026-07-01', valorCorregido: 1, motivo: '' }), /motivo no vacío/);
  await assert.rejects(() => repo.guardarPausa({ periodo: '202607', legajo: 1, fecha: '2026-07-01', desde: 1, hasta: 2, motivo: '  ' }), /motivo no vacío/);
  await assert.rejects(() => repo.guardarJustificacion({ periodo: '202607', legajo: 1, fecha: '2026-07-01', motivoId: '' }), /motivoId/);
  assert.equal(pool.llamadas.length, 0);
});

test('pausas: devuelve el id del package y revierte por id', async () => {
  const { repo, pool } = crear({
    'PKG_PRESENTISMO.guardar_pausa': () => ({ p_id: 'pausa-1-2026-07-13-7' }),
    'PKG_PRESENTISMO.revertir_pausa': () => ({ p_encontrada: 1 }),
  });
  const id = await repo.guardarPausa({ periodo: '202607', legajo: 1, fecha: '2026-07-13', desde: 720, hasta: 780, motivo: 'corte' });
  assert.equal(id, 'pausa-1-2026-07-13-7');
  assert.equal(JSON.parse(pool.ultima('PKG_PRESENTISMO.guardar_pausa').binds.p_pausa.val).vigente, true);
  await repo.revertirPausa('202607', id);
  assert.equal(pool.ultima('PKG_PRESENTISMO.revertir_pausa').binds.p_id, id);
});

test('justificaciones: alta, y reversión con autor/fechaHora devolviendo boolean', async () => {
  const { repo, pool } = crear({
    'PKG_PRESENTISMO.revertir_justificacion': (b) => ({ p_encontrada: b.p_fecha === '2026-07-10' ? 1 : 0 }),
    'PKG_PRESENTISMO.listar_justificaciones': () => ({ p_resultado: null }),
  });
  await repo.guardarJustificacion({ periodo: '202607', legajo: 1234, fecha: '2026-07-10', motivoId: 'vacaciones', tipoPago: 'Paga' });
  assert.equal(JSON.parse(pool.ultima('PKG_PRESENTISMO.guardar_justificacion').binds.p_justificacion.val).vigente, true);

  assert.equal(await repo.revertirJustificacion('202607', 1234, '2026-07-10', { autor: 'b', fechaHora: '2026-07-11T00:00:00.000Z' }), true);
  const reversion = JSON.parse(pool.ultima('PKG_PRESENTISMO.revertir_justificacion').binds.p_reversion.val);
  assert.deepEqual(reversion, { autor: 'b', fechaHora: '2026-07-11T00:00:00.000Z' });

  assert.equal(await repo.revertirJustificacion('202607', 1234, '2026-07-99', { autor: 'c' }), false);
  const sinFecha = JSON.parse(pool.ultima('PKG_PRESENTISMO.revertir_justificacion').binds.p_reversion.val);
  assert.equal(sinFecha.autor, 'c');
  assert.match(sinFecha.fechaHora, /^\d{4}-\d{2}-\d{2}T/, 'sin fechaHora usa la actual');

  assert.deepEqual(await repo.listarJustificaciones('202607', 1234), [], 'null de la base = lista vacía');
});

test('informe de cierre: guarda por tramo y carga el mapa (null si no se emitió)', async () => {
  const { repo, pool } = crear({
    'PKG_PRESENTISMO.cargar_informe_cierre': (b) => (b.p_periodo === '202607'
      ? { p_resultado: '{"Mes":{"filas":[]},"Q1":{"filas":[]}}', p_encontrado: 1 }
      : { p_resultado: null, p_encontrado: 0 }),
  });
  await repo.guardarInformeCierre('202607', 'Q1', { filas: [1, 2], obsoleto: false });
  const g = pool.ultima('PKG_PRESENTISMO.guardar_informe_cierre').binds;
  assert.deepEqual([g.p_periodo, g.p_tramo], ['202607', 'Q1']);
  assert.deepEqual(JSON.parse(g.p_entrada.val), { filas: [1, 2], obsoleto: false });
  assert.deepEqual(Object.keys(await repo.cargarInformeCierre('202607')), ['Mes', 'Q1']);
  assert.equal(await repo.cargarInformeCierre('202608'), null);
});

test('un error de la base se propaga sin cambios', async () => {
  const caida = new BaseNoDisponibleError('conexion');
  const repo = createOraclePresentismoRepository({ pool: { ejecutar: async () => { throw caida; } } });
  await assert.rejects(() => repo.listarPeriodos(), (e) => e === caida);
});

// T103 — caché del request: una lectura por período (todos los legajos) y filtro en memoria.
test('caché del request: listar por legajo consulta el período UNA vez; una escritura invalida', async () => {
  const filas = [
    { legajo: 1, fecha: '2026-07-10', vigente: true, valorCorregido: 480 },
    { legajo: 2, fecha: '2026-07-11', vigente: true, valorCorregido: 300 },
  ];
  const { repo, pool } = crear({
    'PKG_PRESENTISMO.listar_correcciones': () => ({ p_resultado: JSON.stringify(filas) }),
    'PKG_PRESENTISMO.cargar_calendario': () => ({ p_resultado: JSON.stringify({ calendario: CAL, token: 'T1' }), p_encontrado: 1 }),
  });
  const consultas = (proc) => pool.llamadas.filter((l) => l.proc === proc).length;
  await ejecutarEnContexto(async () => {
    assert.deepEqual((await repo.listarCorrecciones('202607', 1)).map((c) => c.legajo), [1]);
    assert.deepEqual((await repo.listarCorrecciones('202607', 2)).map((c) => c.legajo), [2]);
    assert.equal((await repo.listarCorrecciones('202607')).length, 2);
    assert.equal(consultas('PKG_PRESENTISMO.listar_correcciones'), 1, 'una sola consulta para todos los legajos');

    await repo.guardarCorreccion({ periodo: '202607', legajo: 1, fecha: '2026-07-12', valorCorregido: 1, motivo: 'x' });
    await repo.listarCorrecciones('202607', 1);
    assert.equal(consultas('PKG_PRESENTISMO.listar_correcciones'), 2, 'tras escribir, la lectura siguiente va a la base');

    const cal = await repo.cargarCalendario('202607');
    cal.dias.push({ fecha: 'modificado' });
    const otra = await repo.cargarCalendario('202607');
    assert.equal(otra.dias.length, 1, 'cada lectura es una copia: modificar una no toca la cacheada');
    assert.equal(consultas('PKG_PRESENTISMO.cargar_calendario'), 1);
  });
  // Fuera de un request (CLI, servicio de fichadas): sin caché.
  await repo.listarCorrecciones('202607', 1);
  await repo.listarCorrecciones('202607', 2);
  assert.equal(consultas('PKG_PRESENTISMO.listar_correcciones'), 4);
});
