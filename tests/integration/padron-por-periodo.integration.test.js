import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { createOraclePadronRepository } from '../../src/db/oracle-padron-repository.js';
import { createCalcularPresentismoService } from '../../src/presentismo/service/calcular-presentismo-service.js';
import { parseCategoriasConfig } from '../../src/presentismo/config/categorias-config.js';
import { mesActualPeriodo } from '../../src/presentismo/domain/calendario-mes.js';
import { omitirSinBase, prepararBase, cerrarBasePruebas } from '../helpers/base-pruebas.js';

// 013-reestructurar-data-periodos (US2, quickstart.md Escenario 2): cada período tiene su propio
// padrón, creado al generar su calendario; toda sincronización posterior escribe siempre sobre el mes
// en curso (reloj real al momento de sincronizar), nunca sobre un período pasado.
// feature 044 (US6): sobre la base de pruebas (TM_PADRON*); sin base se saltea.

after(cerrarBasePruebas);

function config() {
  return parseCategoriasConfig({
    esquemaSemanal: ['lunes', 'martes', 'miercoles', 'jueves', 'viernes'],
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
  });
}

// Misma regla que la sincronización real (src/web/padron-sync.js): el snapshot va SIEMPRE al mes
// en curso según el reloj.
async function sincronizarPadron({ pool, now, empleados }) {
  const periodo = mesActualPeriodo(now());
  await createOraclePadronRepository({ pool, now }).guardarSnapshot({ periodo, empleados });
  return periodo;
}

async function entorno() {
  const p = await prepararBase();
  const svc = createCalcularPresentismoService({ repo: p.repo, categoriasConfig: config() });
  const padron = createOraclePadronRepository({ pool: p.pool });
  return { p, svc, padron };
}

test('[US2] cada período generado tiene su propio padrón', { skip: omitirSinBase }, async () => {
  const { svc, padron } = await entorno();
  await svc.generarCalendario('202608'); // mes en curso simulado
  await svc.generarCalendario('202607'); // mes pasado

  // FR-003: se crea (simulando el paso del CLI/handler) el padrón propio de cada período, con la
  // nómina vigente en ese instante.
  await padron.guardarSnapshot({ periodo: '202608', empleados: [{ legajo: 1, codigoCategoria: 'ADMIN' }] });
  await padron.guardarSnapshot({ periodo: '202607', empleados: [{ legajo: 2, codigoCategoria: 'ADMIN' }] });

  assert.ok(await padron.existeSnapshot('202608'));
  assert.ok(await padron.existeSnapshot('202607'));
  assert.deepEqual((await padron.leerSnapshot('202608')).map((e) => e.legajo), [1]);
  assert.deepEqual((await padron.leerSnapshot('202607')).map((e) => e.legajo), [2]);
});

test('[US2] sincronizar el padrón actualiza el mes en curso; un período pasado no cambia (SC-002)', { skip: omitirSinBase }, async () => {
  const { p, svc, padron } = await entorno();
  await svc.generarCalendario('202607');
  await svc.generarCalendario('202608');
  await padron.guardarSnapshot({ periodo: '202607', empleados: [{ legajo: 2, codigoCategoria: 'ADMIN' }] });
  await padron.guardarSnapshot({ periodo: '202608', empleados: [{ legajo: 1, codigoCategoria: 'ADMIN' }] });

  const p607Antes = JSON.stringify(await padron.leerSnapshot('202607'));

  // "Ahora" es agosto 2026 (202608): sincronizar debe escribir sobre 202608.
  const nowAgosto = () => new Date(2026, 7, 15);
  const periodoSincronizado = await sincronizarPadron({
    pool: p.pool,
    now: nowAgosto,
    empleados: [{ legajo: 1, codigoCategoria: 'ADMIN' }, { legajo: 9, codigoCategoria: 'ADMIN' }],
  });
  assert.equal(periodoSincronizado, '202608');

  assert.equal(JSON.stringify(await padron.leerSnapshot('202607')), p607Antes, 'el padrón de 202607 no cambió');

  const provider = createOraclePadronRepository({ pool: p.pool, now: nowAgosto });
  assert.deepEqual(await provider.listar(), [
    { legajo: 1, codigoCategoria: 'ADMIN', nombre: null, fechaIngreso: null },
    { legajo: 9, codigoCategoria: 'ADMIN', nombre: null, fechaIngreso: null },
  ]);
});

test('[US2] el reloj avanza a un mes nuevo → sincronizar crea/actualiza ESE período sin tocar los anteriores', { skip: omitirSinBase }, async () => {
  const { p, svc, padron } = await entorno();
  await svc.generarCalendario('202607');
  await svc.generarCalendario('202608');
  await padron.guardarSnapshot({ periodo: '202607', empleados: [{ legajo: 2, codigoCategoria: 'ADMIN' }] });
  await sincronizarPadron({ pool: p.pool, now: () => new Date(2026, 7, 1), empleados: [{ legajo: 1, codigoCategoria: 'ADMIN' }] });

  assert.equal(await padron.existeSnapshot('202609'), false, 'todavía no existe septiembre');

  // El reloj real "avanza" a septiembre (202609): sincronizar de nuevo.
  const periodoSincronizado = await sincronizarPadron({
    pool: p.pool,
    now: () => new Date(2026, 8, 1),
    empleados: [{ legajo: 1, codigoCategoria: 'ADMIN' }],
  });
  assert.equal(periodoSincronizado, '202609');

  // Instancia nueva: `padron` cachea (TTL) que septiembre no existía; la web sincroniza con la misma
  // instancia que lee, así que allá el caché se invalida solo.
  const fresco = createOraclePadronRepository({ pool: p.pool });
  assert.ok(await fresco.existeSnapshot('202609'), 'se creó el padrón de 202609');
  // 202607 y 202608 siguen intactos.
  assert.deepEqual((await padron.leerSnapshot('202607')).map((e) => e.legajo), [2]);
  assert.deepEqual((await padron.leerSnapshot('202608')).map((e) => e.legajo), [1]);
  assert.ok(await p.repo.cargarCalendario('202607'), '202607 sigue existiendo, sin alterar');
});
