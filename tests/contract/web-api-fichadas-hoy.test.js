import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import {
  crearEntornoFichadasHoy,
  fechaDelMes,
  fechaDelMesSiguiente,
  mesActualPeriodo,
} from '../helpers/fichadas-hoy-entorno.js';
import { omitirSinBase, cerrarBasePruebas } from '../helpers/base-pruebas.js';

// feature 044 (US6): corre contra la base de pruebas (npm run test:db); sin base se saltea.
after(cerrarBasePruebas);

// T008 (feature 010, US1) — Contrato de GET /api/fichadas-hoy.
// Ver specs/010-fichadas-hoy/contracts/web-api.md y data-model.md
// (VistaFichadasHoy / FilaFichadaHoy).

const PADRON = [
  { legajo: 1, categoria: 'ADMIN', nombre: 'Ana Pérez' },
  { legajo: 9, categoria: 'CATEGORIA_INEXISTENTE', nombre: 'Zoe Anomalía' },
];

// Día 1: siempre <= hoy, así la fecha es navegable cualquiera sea el día en que
// corra la suite (iteración 2 valida FECHA_FUERA_DE_RANGO sobre fechas futuras).
const FECHA = fechaDelMes(1);

test('GET /api/fichadas-hoy → 200 con la forma de VistaFichadasHoy', { skip: omitirSinBase }, async () => {
  const e = await crearEntornoFichadasHoy({
    padron: PADRON,
    clasificaciones: { [FECHA]: 'Laborable' },
    fichadas: [{ legajo: 1, fecha: FECHA, hora: '07:05:00' }],
  });
  try {
    const res = await fetch(`${e.base}/api/fichadas-hoy?fecha=${FECHA}`);
    assert.equal(res.status, 200);
    const v = await res.json();

    assert.equal(v.fecha, FECHA);
    assert.equal(v.periodo, mesActualPeriodo());
    assert.equal(v.diaClasificacion, 'Laborable');
    assert.ok(Array.isArray(v.empleados));
    assert.equal(v.empleados.length, 2);

    // Forma de FilaFichadaHoy (data-model.md).
    for (const fila of v.empleados) {
      for (const campo of [
        'legajo', 'nombre', 'entrada', 'salida', 'horasTrabajadas',
        'situacion', 'correccionVigente', 'pausas', 'anomalias',
      ]) {
        assert.ok(campo in fila, `cada fila debe incluir "${campo}"`);
      }
    }

    const fila1 = v.empleados.find((f) => f.legajo === 1);
    assert.equal(fila1.nombre, 'Ana Pérez');
    assert.equal(fila1.entrada, '07:05', 'horas en HH:MM, nunca minutos crudos');
    assert.equal(fila1.salida, null);
    assert.equal(fila1.situacion, 'PRESENTE');

    // Principio V / FR-015: sin rawHex ni datos biométricos en la respuesta.
    assert.ok(!/rawHex|template|huella/i.test(JSON.stringify(v)));
  } finally {
    await e.close();
  }
});

test('GET /api/fichadas-hoy — legajo sin categoría configurada → fila ANOMALIA (FR-014)', { skip: omitirSinBase }, async () => {
  const e = await crearEntornoFichadasHoy({
    padron: PADRON,
    clasificaciones: { [FECHA]: 'Laborable' },
  });
  try {
    const res = await fetch(`${e.base}/api/fichadas-hoy?fecha=${FECHA}`);
    assert.equal(res.status, 200);
    const v = await res.json();
    const fila9 = v.empleados.find((f) => f.legajo === 9);
    assert.equal(fila9.situacion, 'ANOMALIA');
    assert.ok(fila9.anomalias.length > 0, 'la anomalía se explica en texto');
    assert.equal(fila9.entrada, null);
    assert.equal(fila9.horasTrabajadas, 0);
  } finally {
    await e.close();
  }
});

test('GET /api/fichadas-hoy — padrón vacío → 200 con empleados []', { skip: omitirSinBase }, async () => {
  const e = await crearEntornoFichadasHoy({
    padron: [],
    clasificaciones: { [FECHA]: 'Laborable' },
  });
  try {
    const res = await fetch(`${e.base}/api/fichadas-hoy?fecha=${FECHA}`);
    assert.equal(res.status, 200);
    const v = await res.json();
    assert.deepEqual(v.empleados, []);
  } finally {
    await e.close();
  }
});

test('GET /api/fichadas-hoy — ?fecha mal formada → 400 FECHA_INVALIDA', { skip: omitirSinBase }, async () => {
  const e = await crearEntornoFichadasHoy({ padron: PADRON });
  try {
    const res = await fetch(`${e.base}/api/fichadas-hoy?fecha=16-07-2026`);
    assert.equal(res.status, 400);
    assert.equal((await res.json()).error.codigo, 'FECHA_INVALIDA');
  } finally {
    await e.close();
  }
});

// ---------------------------------------------------------------------------
// T018 (US2) — POST /api/fichadas-hoy/correcciones.
// ---------------------------------------------------------------------------

function postJson(base, path, payload) {
  return fetch(`${base}${path}`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(payload),
  });
}

test('POST correcciones — sin motivo → 400 CORRECCION_INVALIDA y nada se persiste', { skip: omitirSinBase }, async () => {
  const e = await crearEntornoFichadasHoy({
    padron: PADRON,
    clasificaciones: { [FECHA]: 'Laborable' },
  });
  try {
    const res = await postJson(e.base, '/api/fichadas-hoy/correcciones', {
      legajo: 1, fecha: FECHA, entrada: '08:15', autor: 'admin', motivo: '   ',
    });
    assert.equal(res.status, 400);
    assert.equal((await res.json()).error.codigo, 'CORRECCION_INVALIDA');

    const v = await (await fetch(`${e.base}/api/fichadas-hoy?fecha=${FECHA}`)).json();
    assert.equal(v.empleados.find((f) => f.legajo === 1).correccionVigente, false);
  } finally {
    await e.close();
  }
});

test('POST correcciones — hora con formato inválido → 400 CORRECCION_INVALIDA', { skip: omitirSinBase }, async () => {
  const e = await crearEntornoFichadasHoy({
    padron: PADRON,
    clasificaciones: { [FECHA]: 'Laborable' },
  });
  try {
    const res = await postJson(e.base, '/api/fichadas-hoy/correcciones', {
      legajo: 1, fecha: FECHA, entrada: '8h15', autor: 'admin', motivo: 'fichada perdida',
    });
    assert.equal(res.status, 400);
    assert.equal((await res.json()).error.codigo, 'CORRECCION_INVALIDA');
  } finally {
    await e.close();
  }
});

test('POST correcciones — sin entrada, salida ni total → 400 CORRECCION_INVALIDA', { skip: omitirSinBase }, async () => {
  const e = await crearEntornoFichadasHoy({
    padron: PADRON,
    clasificaciones: { [FECHA]: 'Laborable' },
  });
  try {
    const res = await postJson(e.base, '/api/fichadas-hoy/correcciones', {
      legajo: 1, fecha: FECHA, autor: 'admin', motivo: 'sin cambios',
    });
    assert.equal(res.status, 400);
    assert.equal((await res.json()).error.codigo, 'CORRECCION_INVALIDA');
  } finally {
    await e.close();
  }
});

test('POST correcciones — legajo sin categoría → 409 EMPLEADO_SIN_CATEGORIA', { skip: omitirSinBase }, async () => {
  const e = await crearEntornoFichadasHoy({
    padron: PADRON,
    clasificaciones: { [FECHA]: 'Laborable' },
  });
  try {
    const res = await postJson(e.base, '/api/fichadas-hoy/correcciones', {
      legajo: 9, fecha: FECHA, entrada: '08:15', autor: 'admin', motivo: 'no corresponde',
    });
    assert.equal(res.status, 409);
    assert.equal((await res.json()).error.codigo, 'EMPLEADO_SIN_CATEGORIA');
  } finally {
    await e.close();
  }
});

// ---------------------------------------------------------------------------
// T030 (US3) — POST /api/fichadas-hoy/pausas y /retiros-anticipados.
// ---------------------------------------------------------------------------

test('POST pausas — sin motivo → 400 PAUSA_INVALIDA', { skip: omitirSinBase }, async () => {
  const e = await crearEntornoFichadasHoy({
    padron: PADRON,
    clasificaciones: { [FECHA]: 'Laborable' },
  });
  try {
    const res = await postJson(e.base, '/api/fichadas-hoy/pausas', {
      legajo: 1, fecha: FECHA, desde: '12:00', hasta: '13:00', autor: 'admin',
    });
    assert.equal(res.status, 400);
    assert.equal((await res.json()).error.codigo, 'PAUSA_INVALIDA');
  } finally {
    await e.close();
  }
});

test('POST pausas — desde >= hasta → 400 PAUSA_INVALIDA', { skip: omitirSinBase }, async () => {
  const e = await crearEntornoFichadasHoy({
    padron: PADRON,
    clasificaciones: { [FECHA]: 'Laborable' },
  });
  try {
    const res = await postJson(e.base, '/api/fichadas-hoy/pausas', {
      legajo: 1, fecha: FECHA, desde: '13:00', hasta: '12:00', autor: 'admin', motivo: 'corte',
    });
    assert.equal(res.status, 400);
    assert.equal((await res.json()).error.codigo, 'PAUSA_INVALIDA');
  } finally {
    await e.close();
  }
});

test('POST pausas — éxito → 200 con la fila recalculada y la pausa listada', { skip: omitirSinBase }, async () => {
  const e = await crearEntornoFichadasHoy({
    padron: PADRON,
    clasificaciones: { [FECHA]: 'Laborable' },
    fichadas: [
      { legajo: 1, fecha: FECHA, hora: '07:05:00' },
      { legajo: 1, fecha: FECHA, hora: '15:58:00' },
    ],
  });
  try {
    const res = await postJson(e.base, '/api/fichadas-hoy/pausas', {
      legajo: 1, fecha: FECHA, desde: '12:00', hasta: '13:00', autor: 'admin',
      motivo: 'Corte de mediodía no fichado',
    });
    assert.equal(res.status, 200);
    const fila = await res.json();
    assert.equal(fila.horasTrabajadas, 480, '9:00 menos 1:00 de pausa');
    assert.deepEqual(fila.pausas, [
      { desde: '12:00', hasta: '13:00', tipo: 'intermedia', motivo: 'Corte de mediodía no fichado' },
    ]);
  } finally {
    await e.close();
  }
});

test('POST retiros-anticipados — sin motivo → 400 RETIRO_INVALIDO', { skip: omitirSinBase }, async () => {
  const e = await crearEntornoFichadasHoy({
    padron: PADRON,
    clasificaciones: { [FECHA]: 'Laborable' },
  });
  try {
    const res = await postJson(e.base, '/api/fichadas-hoy/retiros-anticipados', {
      legajo: 1, fecha: FECHA, hora: '14:30', autor: 'admin', motivo: '',
    });
    assert.equal(res.status, 400);
    assert.equal((await res.json()).error.codigo, 'RETIRO_INVALIDO');
  } finally {
    await e.close();
  }
});

test('POST retiros-anticipados — hora posterior al cierre oficial → 400 RETIRO_INVALIDO', { skip: omitirSinBase }, async () => {
  const e = await crearEntornoFichadasHoy({
    padron: PADRON,
    clasificaciones: { [FECHA]: 'Laborable' },
  });
  try {
    // Modalidad 'mensual': cierre 16:00. 17:00 no es un retiro "anticipado".
    const res = await postJson(e.base, '/api/fichadas-hoy/retiros-anticipados', {
      legajo: 1, fecha: FECHA, hora: '17:00', autor: 'admin', motivo: 'se fue después',
    });
    assert.equal(res.status, 400);
    assert.equal((await res.json()).error.codigo, 'RETIRO_INVALIDO');
  } finally {
    await e.close();
  }
});

test('POST retiros-anticipados — éxito → 200 con situacion RETIRO_ANTICIPADO', { skip: omitirSinBase }, async () => {
  const e = await crearEntornoFichadasHoy({
    padron: PADRON,
    clasificaciones: { [FECHA]: 'Laborable' },
    fichadas: [{ legajo: 1, fecha: FECHA, hora: '07:05:00' }],
  });
  try {
    const res = await postJson(e.base, '/api/fichadas-hoy/retiros-anticipados', {
      legajo: 1, fecha: FECHA, hora: '14:30', autor: 'admin@utn', motivo: 'Turno médico autorizado',
    });
    assert.equal(res.status, 200);
    const fila = await res.json();
    assert.equal(fila.situacion, 'RETIRO_ANTICIPADO');
    assert.equal(fila.pausas.length, 1);
    assert.equal(fila.pausas[0].tipo, 'retiro_anticipado');
    assert.equal(fila.pausas[0].desde, '14:30');
    assert.equal(fila.pausas[0].hasta, '16:00', 'hasta = cierre oficial de la modalidad');
  } finally {
    await e.close();
  }
});

// ---------------------------------------------------------------------------
// T042 (US4) — POST /api/fichadas-hoy/consultar-reloj.
// ---------------------------------------------------------------------------

// Fake del servidor de control local del servicio de fichadas (POST /tick).
function controlFake(respuesta) {
  return new Promise((resolve) => {
    const server = createServer((req, res) => {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify(respuesta));
    });
    server.listen(0, '127.0.0.1', () =>
      resolve({ url: `http://127.0.0.1:${server.address().port}`, close: () => server.close() }),
    );
  });
}

test('POST consultar-reloj — control local responde ok → 200 con la vista actualizada', { skip: omitirSinBase }, async () => {
  const control = await controlFake({ resultado: 'ok', fichadasNuevas: 0, detail: null });
  const e = await crearEntornoFichadasHoy({
    padron: PADRON,
    envExtra: { FICHADAS_CONTROL_URL: control.url },
  });
  try {
    const res = await fetch(`${e.base}/api/fichadas-hoy/consultar-reloj`, { method: 'POST' });
    assert.equal(res.status, 200);
    const body = await res.json();
    assert.equal(body.resultado, 'ok');
    assert.equal(body.fichadasNuevas, 0);
    assert.ok(Array.isArray(body.vista?.empleados), 'incluye la VistaFichadasHoy recalculada');
  } finally {
    await e.close();
    control.close();
  }
});

test('POST consultar-reloj — control local caído → 502 ERROR_CONSULTANDO_RELOJ', { skip: omitirSinBase }, async () => {
  // Puerto sin nada escuchando: se reserva y se cierra antes de usarlo.
  const libre = await controlFake({});
  libre.close();
  const e = await crearEntornoFichadasHoy({
    padron: PADRON,
    envExtra: { FICHADAS_CONTROL_URL: libre.url },
  });
  try {
    const res = await fetch(`${e.base}/api/fichadas-hoy/consultar-reloj`, { method: 'POST' });
    assert.equal(res.status, 502);
    assert.equal((await res.json()).error.codigo, 'ERROR_CONSULTANDO_RELOJ');
  } finally {
    await e.close();
  }
});

test('POST consultar-reloj — el ciclo del reloj falló (resultado "error") → 502', { skip: omitirSinBase }, async () => {
  const control = await controlFake({ resultado: 'error', fichadasNuevas: 0, detail: 'timeout' });
  const e = await crearEntornoFichadasHoy({
    padron: PADRON,
    envExtra: { FICHADAS_CONTROL_URL: control.url },
  });
  try {
    const res = await fetch(`${e.base}/api/fichadas-hoy/consultar-reloj`, { method: 'POST' });
    assert.equal(res.status, 502);
    assert.equal((await res.json()).error.codigo, 'ERROR_CONSULTANDO_RELOJ');
  } finally {
    await e.close();
    control.close();
  }
});

// ---------------------------------------------------------------------------
// T058/T059 (US5, iteración 2) — Navegación de días previos Y futuros: el GET
// con ?fecha= es contrato oficial y es de solo lectura, así que permite
// cualquier día (previo o futuro) de un período con calendario generado
// ("período de liquidación abierto", research.md §6); solo un período SIN
// calendario → 400 FECHA_FUERA_DE_RANGO. Los POST de edición (corregir/
// pausar/retirar) siguen rechazando un día futuro además de uno sin
// calendario: no tiene sentido editar una fichada que todavía no ocurrió.
// ---------------------------------------------------------------------------

// 'YYYY-MM-DD' a `delta` días de hoy (reloj real del sistema, UTC-safe).
function fechaRelativa(delta) {
  const n = new Date();
  return new Date(Date.UTC(n.getFullYear(), n.getMonth(), n.getDate() + delta))
    .toISOString()
    .slice(0, 10);
}

// Día 15 del mes ANTERIOR: el entorno solo genera calendario del mes actual,
// así que este período no está "abierto".
function fechaMesSinCalendario() {
  const n = new Date();
  return new Date(Date.UTC(n.getFullYear(), n.getMonth() - 1, 15)).toISOString().slice(0, 10);
}

test('GET sin ?fecha → 200 con navegacion { esHoy: true }; ofrece "siguiente" si ese día tiene calendario', { skip: omitirSinBase }, async () => {
  // incluirMesSiguiente evita que el resultado dependa de en qué día del mes
  // corre la suite: "mañana" siempre tiene calendario generado.
  const e = await crearEntornoFichadasHoy({ padron: PADRON, incluirMesSiguiente: true });
  try {
    const res = await fetch(`${e.base}/api/fichadas-hoy`);
    assert.equal(res.status, 200);
    const v = await res.json();
    assert.ok(v.navegacion, 'la vista incluye el bloque navegacion');
    assert.equal(v.navegacion.esHoy, true);
    assert.equal(v.navegacion.siguiente, fechaRelativa(1), 'un día futuro es navegable si su período tiene calendario');
  } finally {
    await e.close();
  }
});

test('GET ?fecha= de un día previo navegable → 200 con navegacion coherente', { skip: omitirSinBase }, async () => {
  const e = await crearEntornoFichadasHoy({
    padron: PADRON,
    clasificaciones: { [FECHA]: 'Laborable' },
  });
  try {
    const res = await fetch(`${e.base}/api/fichadas-hoy?fecha=${FECHA}`);
    assert.equal(res.status, 200);
    const v = await res.json();
    assert.equal(v.fecha, FECHA);
    // esHoy solo si la suite corre justo el día 1 del mes.
    assert.equal(v.navegacion.esHoy, FECHA === fechaRelativa(0));
    assert.equal(v.navegacion.anterior, null, 'el día 1 del único período con calendario no ofrece anterior');
  } finally {
    await e.close();
  }
});

test('GET ?fecha= futura de un período con calendario generado → 200 (navegar/ver no es editar)', { skip: omitirSinBase }, async () => {
  const e = await crearEntornoFichadasHoy({ padron: PADRON, incluirMesSiguiente: true });
  try {
    const fechaFutura = fechaDelMesSiguiente(1);
    const res = await fetch(`${e.base}/api/fichadas-hoy?fecha=${fechaFutura}`);
    assert.equal(res.status, 200);
    const v = await res.json();
    assert.equal(v.fecha, fechaFutura);
    assert.equal(v.navegacion.esHoy, false);
  } finally {
    await e.close();
  }
});

test('GET ?fecha= de un período sin calendario → 400 FECHA_FUERA_DE_RANGO', { skip: omitirSinBase }, async () => {
  const e = await crearEntornoFichadasHoy({ padron: PADRON });
  try {
    const res = await fetch(`${e.base}/api/fichadas-hoy?fecha=${fechaMesSinCalendario()}`);
    assert.equal(res.status, 400);
    assert.equal((await res.json()).error.codigo, 'FECHA_FUERA_DE_RANGO');
  } finally {
    await e.close();
  }
});

test('POST correcciones/pausas/retiros — fecha futura (aunque su período tenga calendario) o de período sin calendario → 400 FECHA_FUERA_DE_RANGO', { skip: omitirSinBase }, async () => {
  const e = await crearEntornoFichadasHoy({
    padron: PADRON,
    clasificaciones: { [FECHA]: 'Laborable' },
    incluirMesSiguiente: true, // la fecha futura usada abajo SÍ tiene calendario: aísla que el rechazo es por ser futura, no por período sin generar.
  });
  try {
    const casos = [
      ['/api/fichadas-hoy/correcciones', { entrada: '08:15' }],
      ['/api/fichadas-hoy/pausas', { desde: '12:00', hasta: '13:00' }],
      ['/api/fichadas-hoy/retiros-anticipados', { hora: '14:30' }],
    ];
    for (const [path, extra] of casos) {
      for (const fecha of [fechaDelMesSiguiente(1), fechaMesSinCalendario()]) {
        const res = await postJson(e.base, path, {
          legajo: 1, fecha, autor: 'admin', motivo: 'motivo válido', ...extra,
        });
        assert.equal(res.status, 400, `${path} con fecha ${fecha}`);
        assert.equal((await res.json()).error.codigo, 'FECHA_FUERA_DE_RANGO', `${path} con fecha ${fecha}`);
      }
    }
  } finally {
    await e.close();
  }
});

test('POST correcciones — éxito → 200 con la FilaFichadaHoy recalculada', { skip: omitirSinBase }, async () => {
  const e = await crearEntornoFichadasHoy({
    padron: PADRON,
    clasificaciones: { [FECHA]: 'Laborable' },
    fichadas: [{ legajo: 1, fecha: FECHA, hora: '08:10:00' }], // TARDE
  });
  try {
    const res = await postJson(e.base, '/api/fichadas-hoy/correcciones', {
      legajo: 1, fecha: FECHA, entrada: '07:05', autor: 'admin@utn',
      motivo: 'fichada de entrada perdida por corte de red del reloj',
    });
    assert.equal(res.status, 200);
    const fila = await res.json();
    assert.equal(fila.legajo, 1);
    assert.equal(fila.entrada, '07:05', 'muestra la hora corregida, no la fichada');
    assert.equal(fila.correccionVigente, true);
    assert.equal(fila.situacion, 'PRESENTE', 'la situación se recalcula');
  } finally {
    await e.close();
  }
});

// 013-reestructurar-data-periodos (US3, FR-006) — un período cerrado rechaza
// la corrección con 409 PERIODO_CERRADO en vez de aplicar el cambio.
test('POST correcciones sobre un período cerrado → 409 PERIODO_CERRADO', { skip: omitirSinBase }, async () => {
  const e = await crearEntornoFichadasHoy({
    padron: PADRON,
    clasificaciones: { [FECHA]: 'Laborable' },
    fichadas: [{ legajo: 1, fecha: FECHA, hora: '08:10:00' }],
  });
  try {
    const cierre = await postJson(e.base, `/api/calendarios/${e.periodo}/cerrar`, { autor: 'x' });
    assert.equal(cierre.status, 200);

    const res = await postJson(e.base, '/api/fichadas-hoy/correcciones', {
      legajo: 1, fecha: FECHA, entrada: '07:05', autor: 'admin@utn', motivo: 'motivo',
    });
    assert.equal(res.status, 409);
    const body = await res.json();
    assert.equal(body.error.codigo, 'PERIODO_CERRADO');
  } finally {
    await e.close();
  }
});
