import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import {
  crearEntornoFichadasHoy,
  fechaDelMes,
  fechaDelMesSiguiente,
} from '../helpers/fichadas-hoy-entorno.js';
import { omitirSinBase, cerrarBasePruebas } from '../helpers/base-pruebas.js';

// feature 044 (US6): corre contra la base de pruebas (npm run test:db); sin base se saltea.
after(cerrarBasePruebas);

// T013/T022/T027 (feature 012) — Contrato de GET /api/motivos-ausencia,
// POST /api/justificaciones y DELETE /api/justificaciones. Ver
// specs/012-justificacion-ausencias/contracts/web-api.md.

const PADRON = [
  { legajo: 1, categoria: 'ADMIN', nombre: 'Ana Pérez' },
  { legajo: 9, categoria: 'CATEGORIA_INEXISTENTE', nombre: 'Zoe Anomalía' },
];

const FECHA_SIN_FICHADAS = fechaDelMes(3);
const FECHA_CON_FICHADAS = fechaDelMes(1);
const FECHA_NO_LABORABLE = fechaDelMes(4);
const FECHA_FUTURA = fechaDelMesSiguiente(2);

function entorno(extra = {}) {
  return crearEntornoFichadasHoy({
    padron: PADRON,
    clasificaciones: {
      [FECHA_SIN_FICHADAS]: 'Laborable',
      [FECHA_CON_FICHADAS]: 'Laborable',
      [FECHA_NO_LABORABLE]: 'No Laborable',
      [FECHA_FUTURA]: 'Laborable',
    },
    fichadas: [{ legajo: 1, fecha: FECHA_CON_FICHADAS, hora: '07:05:00' }],
    incluirMesSiguiente: true,
    ...extra,
  });
}

// spec 015 (FR-018): 'vacaciones' queda deshabilitado para nuevas cargas
// desde esta feature; el catálogo activo pasa de 9 a 8 motivos.
test('GET /api/motivos-ausencia → 200 con el catálogo de 8 motivos activos (FR-018: vacaciones deshabilitado)', { skip: omitirSinBase }, async () => {
  const e = await entorno();
  try {
    const res = await fetch(`${e.base}/api/motivos-ausencia`);
    assert.equal(res.status, 200);
    const { motivos } = await res.json();
    assert.equal(motivos.length, 8);
    assert.equal(motivos.find((m) => m.id === 'vacaciones'), undefined, 'FR-018: deshabilitado para nuevas cargas');
    const sinAviso = motivos.find((m) => m.id === 'sin_aviso');
    assert.equal(sinAviso.tipoPago, 'No paga');
  } finally {
    await e.close();
  }
});

test('POST /api/justificaciones — día único Sin fichadas → 200 registrada Paga', { skip: omitirSinBase }, async () => {
  const e = await entorno();
  try {
    const res = await fetch(`${e.base}/api/justificaciones`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ legajo: 1, fecha: FECHA_SIN_FICHADAS, motivoId: 'enfermedad', autor: 'rrhh' }),
    });
    assert.equal(res.status, 200);
    const body = await res.json();
    assert.equal(body.registradas.length, 1);
    assert.equal(body.registradas[0].tipoPago, 'Paga');
    assert.deepEqual(body.omitidas, []);
    assert.deepEqual(body.noAplicables, []);
  } finally {
    await e.close();
  }
});

// 013-reestructurar-data-periodos (US3, FR-006) — un período cerrado rechaza
// la Justificación con 409 PERIODO_CERRADO en vez de registrarla.
test('POST /api/justificaciones sobre un período cerrado → 409 PERIODO_CERRADO', { skip: omitirSinBase }, async () => {
  const e = await entorno();
  try {
    const cierre = await fetch(`${e.base}/api/calendarios/${e.periodo}/cerrar`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ autor: 'x' }),
    });
    assert.equal(cierre.status, 200);

    const res = await fetch(`${e.base}/api/justificaciones`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ legajo: 1, fecha: FECHA_SIN_FICHADAS, motivoId: 'enfermedad', autor: 'rrhh' }),
    });
    assert.equal(res.status, 409);
    const body = await res.json();
    assert.equal(body.error.codigo, 'PERIODO_CERRADO');
  } finally {
    await e.close();
  }
});

test('POST /api/justificaciones sin motivoId → 400 JUSTIFICACION_INVALIDA', { skip: omitirSinBase }, async () => {
  const e = await entorno();
  try {
    const res = await fetch(`${e.base}/api/justificaciones`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ legajo: 1, fecha: FECHA_SIN_FICHADAS }),
    });
    assert.equal(res.status, 400);
    assert.equal((await res.json()).error.codigo, 'JUSTIFICACION_INVALIDA');
  } finally {
    await e.close();
  }
});

test('POST /api/justificaciones con motivoId inexistente → 400 JUSTIFICACION_INVALIDA', { skip: omitirSinBase }, async () => {
  const e = await entorno();
  try {
    const res = await fetch(`${e.base}/api/justificaciones`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ legajo: 1, fecha: FECHA_SIN_FICHADAS, motivoId: 'no_existe' }),
    });
    assert.equal(res.status, 400);
    assert.equal((await res.json()).error.codigo, 'JUSTIFICACION_INVALIDA');
  } finally {
    await e.close();
  }
});

// Una licencia Paga completa el día también sobre un día con fichadas.
test('POST /api/justificaciones Paga sobre día único con fichadas → 200 registrada', { skip: omitirSinBase }, async () => {
  const e = await entorno();
  try {
    const res = await fetch(`${e.base}/api/justificaciones`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ legajo: 1, fecha: FECHA_CON_FICHADAS, motivoId: 'examen' }),
    });
    assert.equal(res.status, 200);
    assert.equal((await res.json()).registradas[0].tipoPago, 'Paga');
  } finally {
    await e.close();
  }
});

test('POST /api/justificaciones No paga sobre día único con fichadas → 409 JUSTIFICACION_NO_APLICABLE', { skip: omitirSinBase }, async () => {
  const e = await entorno();
  try {
    const res = await fetch(`${e.base}/api/justificaciones`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ legajo: 1, fecha: FECHA_CON_FICHADAS, motivoId: 'sin_aviso' }),
    });
    assert.equal(res.status, 409);
    assert.equal((await res.json()).error.codigo, 'JUSTIFICACION_NO_APLICABLE');
  } finally {
    await e.close();
  }
});

test('POST /api/justificaciones sobre día único No Laborable → 409 JUSTIFICACION_NO_APLICABLE', { skip: omitirSinBase }, async () => {
  const e = await entorno();
  try {
    const res = await fetch(`${e.base}/api/justificaciones`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ legajo: 1, fecha: FECHA_NO_LABORABLE, motivoId: 'examen' }),
    });
    assert.equal(res.status, 409);
    assert.equal((await res.json()).error.codigo, 'JUSTIFICACION_NO_APLICABLE');
  } finally {
    await e.close();
  }
});

test('POST /api/justificaciones — período sin calendario generado → 404 CALENDARIO_NO_GENERADO', { skip: omitirSinBase }, async () => {
  const e = await entorno();
  try {
    const res = await fetch(`${e.base}/api/justificaciones`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ legajo: 1, fecha: '2099-01-05', motivoId: 'examen' }),
    });
    assert.equal(res.status, 404);
    assert.equal((await res.json()).error.codigo, 'CALENDARIO_NO_GENERADO');
  } finally {
    await e.close();
  }
});

test('POST /api/justificaciones — legajo sin categoría configurada → 409 EMPLEADO_SIN_CATEGORIA', { skip: omitirSinBase }, async () => {
  const e = await entorno();
  try {
    const res = await fetch(`${e.base}/api/justificaciones`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ legajo: 9, fecha: FECHA_SIN_FICHADAS, motivoId: 'examen' }),
    });
    assert.equal(res.status, 409);
    assert.equal((await res.json()).error.codigo, 'EMPLEADO_SIN_CATEGORIA');
  } finally {
    await e.close();
  }
});

test('POST /api/justificaciones sobre un día futuro → 200 registrada (licencia planificada)', { skip: omitirSinBase }, async () => {
  const e = await entorno();
  try {
    const res = await fetch(`${e.base}/api/justificaciones`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ legajo: 1, fecha: FECHA_FUTURA, motivoId: 'examen' }),
    });
    assert.equal(res.status, 200);
    const body = await res.json();
    assert.equal(body.registradas[0].fecha, FECHA_FUTURA);
  } finally {
    await e.close();
  }
});

test('POST /api/justificaciones con rango → registra Laborables, omite No Laborable, informa no aplicables', { skip: omitirSinBase }, async () => {
  const e = await entorno();
  try {
    const res = await fetch(`${e.base}/api/justificaciones`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        legajo: 1,
        fecha: FECHA_SIN_FICHADAS,
        hasta: FECHA_NO_LABORABLE,
        motivoId: 'examen',
      }),
    });
    assert.equal(res.status, 200);
    const body = await res.json();
    assert.ok(body.registradas.length >= 1);
    assert.ok(body.omitidas.some((o) => o.fecha === FECHA_NO_LABORABLE && o.razon === 'NO_LABORABLE'));
  } finally {
    await e.close();
  }
});

test('POST /api/justificaciones — rango sin ningún día elegible → 409 RANGO_SIN_DIAS_ELEGIBLES', { skip: omitirSinBase }, async () => {
  const e = await entorno();
  try {
    const res = await fetch(`${e.base}/api/justificaciones`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        legajo: 1,
        fecha: FECHA_NO_LABORABLE,
        hasta: FECHA_NO_LABORABLE,
        motivoId: 'examen',
      }),
    });
    assert.equal(res.status, 409);
    assert.equal((await res.json()).error.codigo, 'RANGO_SIN_DIAS_ELEGIBLES');
  } finally {
    await e.close();
  }
});

test('DELETE /api/justificaciones revierte la vigente → 200; segunda vez → 404', { skip: omitirSinBase }, async () => {
  const e = await entorno();
  try {
    await fetch(`${e.base}/api/justificaciones`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ legajo: 1, fecha: FECHA_SIN_FICHADAS, motivoId: 'examen' }),
    });
    const res = await fetch(`${e.base}/api/justificaciones`, {
      method: 'DELETE',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ legajo: 1, fecha: FECHA_SIN_FICHADAS, autor: 'rrhh' }),
    });
    assert.equal(res.status, 200);
    assert.deepEqual(await res.json(), { fecha: FECHA_SIN_FICHADAS, revertida: true });

    const res2 = await fetch(`${e.base}/api/justificaciones`, {
      method: 'DELETE',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ legajo: 1, fecha: FECHA_SIN_FICHADAS }),
    });
    assert.equal(res2.status, 404);
    assert.equal((await res2.json()).error.codigo, 'JUSTIFICACION_NO_ENCONTRADA');
  } finally {
    await e.close();
  }
});

test('DELETE /api/justificaciones sin legajo/fecha → 400 JUSTIFICACION_INVALIDA', { skip: omitirSinBase }, async () => {
  const e = await entorno();
  try {
    const res = await fetch(`${e.base}/api/justificaciones`, {
      method: 'DELETE',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({}),
    });
    assert.equal(res.status, 400);
    assert.equal((await res.json()).error.codigo, 'JUSTIFICACION_INVALIDA');
  } finally {
    await e.close();
  }
});
