import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import {
  generarCalendario,
  periodoAnterior,
  periodoSiguiente,
} from '../../src/presentismo/domain/calendario-mes.js';
import { omitirSinBase, prepararBase, levantarApp, cerrarBasePruebas, persistenciaPruebas } from '../helpers/base-pruebas.js';

// feature 044 (US6): corre contra la base de pruebas (npm run test:db); sin base se saltea.

const ESQUEMA = new Set([1, 2, 3, 4, 5]);
let app;
let base;

function mesActual() {
  const n = new Date();
  return `${String(n.getFullYear()).padStart(4, '0')}${String(n.getMonth() + 1).padStart(2, '0')}`;
}

before(async () => {
  if (omitirSinBase) return;
  // Base vacía: se prueba desde el estado sin ningún calendario (semilla).
  await prepararBase();
  app = await levantarApp();
  base = app.base;
});

after(async () => {
  if (omitirSinBase) return;
  await app?.cerrar();
  await cerrarBasePruebas();
});

async function generar(periodo) {
  return fetch(`${base}/api/calendarios/${periodo}/generar`, { method: 'POST' });
}
async function lista() {
  return (await fetch(`${base}/api/calendarios`)).json();
}

// T009 (US1) — semilla y extensión contigua hacia atrás (backfill).
test('semilla: repo vacío ofrece solo el mes actual como generable', { skip: omitirSinBase }, async () => {
  const l = await lista();
  assert.deepEqual(l.periodos, []);
  assert.equal(l.ultimo, null);
  assert.deepEqual(l.generables, [mesActual()], 'único generable = mes semilla');
});

test('flujo feliz: generar semilla y luego backfill mes-1 extiende la secuencia', { skip: omitirSinBase }, async () => {
  const semilla = mesActual();
  // Generar la semilla (mes actual).
  let res = await generar(semilla);
  assert.equal(res.status, 200);
  let l = await lista();
  assert.deepEqual(l.periodos, [semilla]);

  // Backfill del mes anterior (contiguo hacia atrás).
  const anterior = periodoAnterior(semilla);
  res = await generar(anterior);
  assert.equal(res.status, 200);
  l = await lista();
  assert.deepEqual(l.periodos, [anterior, semilla], 'secuencia contigua sin huecos');
  // La nueva frontera hacia atrás es mes-2; hacia adelante mes+1, aunque es
  // futuro, sigue siendo generable (sin tope superior, corrección 2026-07-17).
  assert.ok(l.generables.includes(periodoAnterior(anterior)));
  assert.ok(l.generables.includes(periodoSiguiente(semilla)), 'mes+1 futuro es generable');
});

// T015 (US2) — impedir saltos y validar backfill; la secuencia queda intacta.
test('saltar un mes hacia atrás es rechazado y no altera la secuencia', { skip: omitirSinBase }, async () => {
  const l0 = await lista();
  const min = l0.periodos[0];
  const salto = periodoAnterior(periodoAnterior(min)); // min-2: deja un hueco
  const res = await generar(salto);
  assert.equal(res.status, 409);
  assert.equal((await res.json()).error.codigo, 'PERIODO_NO_CONTIGUO');
  const l1 = await lista();
  assert.deepEqual(l1.periodos, l0.periodos, 'la secuencia no cambió');
});

// Corrección 2026-07-17: ya no hay tope de mes futuro (research.md D4); un
// período futuro contiguo se genera igual que cualquier otro.
test('generar un mes futuro contiguo (max+1) ya no es rechazado', { skip: omitirSinBase }, async () => {
  const l0 = await lista();
  const max = l0.periodos[l0.periodos.length - 1];
  const futuroContiguo = periodoSiguiente(max);
  const res = await generar(futuroContiguo);
  assert.equal(res.status, 200);
  const l1 = await lista();
  assert.deepEqual(l1.periodos, [...l0.periodos, futuroContiguo], 'la secuencia se extiende hacia adelante sin tope');
});
