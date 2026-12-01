import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { crearApp } from '../../src/web/server.js';
import { crearPersistencia } from '../../src/db/fabrica-persistencia.js';
import { crearPool } from '../../src/db/pool.js';
import { readDbEmpleadosConfig } from '../../src/db/config-empleados.js';
import { Clasificacion, generarCalendario, mesActualPeriodo } from '../../src/presentismo/domain/calendario-mes.js';
import { rolesPermisivoPath } from '../helpers/acl-entorno.js';
import { sembrarConfiguracionOracle } from '../helpers/configuracion-oracle.js';

// feature 044 (US3, T057) — La WEB COMPLETA en modo Oracle contra una base REAL: períodos, padrón,
// justificaciones, cierre con informe, vacaciones, escritores simultáneos (sin actualizaciones
// perdidas) y base caída (503 con mensaje claro).
//
// Solo corre con DB_EMPLEADOS_PRUEBAS=1 y DB_EMPLEADOS_* (borra los períodos de prueba 202001/202002
// y, si lo creó, el padrón del mes en curso). Con `node --test` normal (CI, sin base) se saltea.
//   node --env-file=.env.db-dev --test tests/integration/web-oracle.integration.test.js

const hayBase = process.env.DB_EMPLEADOS_PRUEBAS === '1' && Boolean(process.env.DB_EMPLEADOS_CONNECT_STRING);
const omitir = hayBase ? false : 'requiere DB_EMPLEADOS_PRUEBAS=1 y DB_EMPLEADOS_* (base de desarrollo)';

const P1 = '202001'; // sembrado directo: abre la frontera para generar el siguiente
const P2 = '202002';
const LEGAJOS = [9000101, 9000102];
const MES_ACTUAL = mesActualPeriodo();
const ESQUEMA = new Set([1, 2, 3, 4, 5]);

let server;
let appPrincipal;
let base;
let persistencia;
let pool;
let creoPadronActual = false;
let restaurarConfiguracion = null;
const logDir = hayBase ? mkdtempSync(join(tmpdir(), 'web-oracle-log-')) : null;

function envWeb(extra = {}) {
  return {
    ...process.env,
    PRESENTISMO_PERSISTENCIA: 'oracle',
    PRESENTISMO_REPO_DIR: join(tmpdir(), 'web-oracle-no-se-usa'),
    PRESENTISMO_LOG_DIR: logDir,
    PRESENTISMO_CATEGORIAS_CONFIG: './config/categorias.json',
    ACL_ROLES_CONFIG: rolesPermisivoPath(),
    ...extra,
  };
}

async function limpiar() {
  await pool.ejecutar(async (conn) => {
    for (const periodo of [P1, P2]) {
      for (const tabla of ['TM_CORRECCIONES', 'TM_PAUSAS', 'TM_JUSTIFICACIONES', 'TM_INFORMES_CIERRE', 'TM_PERIODOS']) {
        await conn.execute(`DELETE FROM ${tabla} WHERE periodo = :p`, { p: periodo });
      }
      await conn.execute('DELETE FROM tm_padron_periodo WHERE periodo = :p', { p: periodo });
    }
    if (creoPadronActual) await conn.execute('DELETE FROM tm_padron_periodo WHERE periodo = :p', { p: MES_ACTUAL });
    for (const l of LEGAJOS) {
      await conn.execute('DELETE FROM tm_vacaciones_asignaciones WHERE legajo = :l', { l });
      await conn.execute('DELETE FROM tm_vacaciones_legajo WHERE legajo = :l', { l });
    }
  });
}

const json = async (res) => [res.status, await res.json()];
const post = (ruta, cuerpo = {}) => fetch(`${base}${ruta}`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(cuerpo) }).then(json);
const get = (ruta) => fetch(`${base}${ruta}`).then(json);

before(async () => {
  if (!hayBase) return;
  pool = crearPool({ config: readDbEmpleadosConfig(process.env) });
  persistencia = crearPersistencia({ env: envWeb() });
  // US4: en modo oracle la configuración (categorías, motivos, vacaciones, roles) sale de la base.
  restaurarConfiguracion = await sembrarConfiguracionOracle(pool);
  await limpiar();
  await persistencia.repo.guardarCalendario(generarCalendario(P1, ESQUEMA));
  // El padrón del MES EN CURSO es el que usan el provider de categorías y la frontera de generación.
  if (!(await persistencia.padron.existeSnapshot(MES_ACTUAL))) {
    creoPadronActual = true;
    await persistencia.padron.guardarSnapshot({
      periodo: MES_ACTUAL,
      empleados: LEGAJOS.map((legajo, i) => ({ legajo, codigoCategoria: 'PROD', nombre: `Prueba Ñandú ${i}`, fechaIngreso: '2015-03-02' })),
      vista: 'prueba-integracion',
    });
  }
  appPrincipal = crearApp({ env: envWeb() });
  server = createServer((req, res) => appPrincipal(req, res).catch((e) => { res.writeHead(500); res.end(String(e)); }));
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  base = `http://127.0.0.1:${server.address().port}`;
});

after(async () => {
  if (!hayBase) return;
  server?.close();
  await appPrincipal?.cerrar(); // la app tiene su propio pool de Oracle: sin cerrarlo el proceso no termina
  await limpiar();
  await restaurarConfiguracion?.();
  await persistencia.cerrar();
  await pool.cerrar();
  rmSync(logDir, { recursive: true, force: true });
});

test('períodos: generar el siguiente, leerlo y reclasificar un día (todo en Oracle)', { skip: omitir }, async () => {
  const [sListado, listado] = await get('/api/calendarios');
  assert.equal(sListado, 200);
  assert.ok(listado.periodos.includes(P1));

  const [sGenerar, vista] = await post(`/api/calendarios/${P2}/generar`);
  assert.equal(sGenerar, 200, JSON.stringify(vista));
  assert.equal(vista.periodo, P2);

  assert.ok(await persistencia.padron.existeSnapshot(P2), 'al generar un período se crea su snapshot de padrón');
  assert.ok((await persistencia.padron.leerSnapshot(P2)).length >= LEGAJOS.length);

  const [sRecl, recl] = await post(`/api/calendarios/${P2}/reclasificar`, { fecha: '2020-02-03', clasificacion: Clasificacion.FERIADO, autor: 'prueba' });
  assert.equal(sRecl, 200, JSON.stringify(recl));
  const guardado = await persistencia.repo.cargarCalendario(P2);
  assert.equal(guardado.dias.find((d) => d.fecha === '2020-02-03').clasificacion, Clasificacion.FERIADO);
  assert.equal(guardado.dias.find((d) => d.fecha === '2020-02-03').reclasificadoManual, true);
});

test('escritores simultáneos sobre el mismo calendario: nunca se pierde una actualización', { skip: omitir }, async (t) => {
  const dias = ['2020-02-04', '2020-02-05', '2020-02-06', '2020-02-07', '2020-02-10', '2020-02-11'];
  const respuestas = await Promise.all(dias.map((fecha) => post(`/api/calendarios/${P2}/reclasificar`, { fecha, clasificacion: Clasificacion.NO_LABORABLE, autor: 'concurrente' })));
  const estados = respuestas.map(([status]) => status);
  t.diagnostic(`estados HTTP de los ${dias.length} escritores simultáneos: ${estados.join(' ')} (${estados.filter((e) => e === 409).length} conflictos)`);
  assert.ok(estados.every((s) => s === 200 || s === 409), `solo 200 o 409: ${estados}`);
  assert.ok(estados.includes(200), 'al menos uno se aplica');
  for (const [status, cuerpo] of respuestas) {
    if (status === 409) assert.equal(cuerpo.error.codigo, 'CONFLICTO_CONCURRENCIA', 'un conflicto se informa como tal, no como un 400/500 genérico');
  }
  const final = await persistencia.repo.cargarCalendario(P2);
  const aplicados = dias.filter((_, i) => estados[i] === 200);
  const enBase = dias.filter((f) => final.dias.find((d) => d.fecha === f).reclasificadoManual === true);
  assert.deepEqual(enBase, aplicados, `lo que la API confirmó (200) es EXACTAMENTE lo que quedó en la base. Estados: ${estados}`);
});

test('justificar una ausencia (con categoría del padrón en Oracle) y revertirla', { skip: omitir }, async () => {
  const [sAlta, alta] = await post('/api/justificaciones', { legajo: LEGAJOS[0], fecha: '2020-02-12', motivoId: 'enfermedad', autor: 'prueba' });
  assert.equal(sAlta, 200, JSON.stringify(alta));
  const vigentes = (await persistencia.repo.listarJustificaciones(P2, LEGAJOS[0])).filter((j) => j.vigente);
  assert.equal(vigentes.length, 1);
  assert.equal(vigentes[0].motivoId, 'enfermedad');

  const res = await fetch(`${base}/api/justificaciones`, { method: 'DELETE', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ legajo: LEGAJOS[0], fecha: '2020-02-12', autor: 'prueba' }) });
  assert.equal(res.status, 200, JSON.stringify(await res.json()));
  assert.equal((await persistencia.repo.listarJustificaciones(P2, LEGAJOS[0])).filter((j) => j.vigente).length, 0);
});

test('cerrar el período emite el informe en Oracle; un período cerrado rechaza cambios (409)', { skip: omitir }, async () => {
  const [sCerrar, cerrado] = await post(`/api/calendarios/${P2}/cerrar`, { autor: 'prueba' });
  assert.equal(sCerrar, 200, JSON.stringify(cerrado));
  const informes = await persistencia.repo.cargarInformeCierre(P2);
  assert.ok(informes && Object.keys(informes).length > 0, 'el informe de cierre quedó guardado en TM_INFORMES_CIERRE');

  const [sGet, informeApi] = await get(`/api/calendarios/${P2}/informe-cierre`);
  assert.equal(sGet, 200, JSON.stringify(informeApi));

  const [sRecl, recl] = await post(`/api/calendarios/${P2}/reclasificar`, { fecha: '2020-02-12', clasificacion: Clasificacion.FERIADO });
  assert.equal(sRecl, 409);
  assert.equal(recl.error.codigo, 'PERIODO_CERRADO');

  const [sReabrir] = await post(`/api/calendarios/${P2}/reabrir`, { autor: 'prueba' });
  assert.equal(sReabrir, 200);
  const trasReabrir = await persistencia.repo.cargarInformeCierre(P2);
  assert.ok(Object.values(trasReabrir).every((t) => t.obsoleto === true), 'reabrir marca el informe como obsoleto');
});

test('vacaciones: el listado y el historial de un legajo se leen y se escriben en Oracle', { skip: omitir }, async () => {
  const [sLista, lista] = await get('/api/vacaciones');
  assert.equal(sLista, 200, JSON.stringify(lista));
  assert.ok(lista.legajos.some((f) => f.legajo === LEGAJOS[0]), 'el padrón en Oracle alimenta el listado');

  const [sLegajo, legajo] = await get(`/api/vacaciones/${LEGAJOS[0]}`);
  assert.equal(sLegajo, 200, JSON.stringify(legajo));
  const enBase = await persistencia.vacacionesRepo.cargarLegajo(LEGAJOS[0]);
  assert.equal(typeof enBase.saldo, 'number');
});

// US4 (T072, quickstart §7/§8): la página Configuración guarda en TM_CONFIGURACION con token.
test('configuración en Oracle: se conserva tras reiniciar la web; dos pestañas → 409; controlPort rechazado', { skip: omitir }, async () => {
  const put = (ruta, token, cuerpo) => fetch(`${base}${ruta}?token=${encodeURIComponent(token ?? '')}`, {
    method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(cuerpo),
  }).then(json);

  // Parámetros del servicio: no hay documento todavía → el primer guardado es un alta (sin token).
  const [s0, reloj0] = await get('/api/configuracion/reloj');
  assert.equal(s0, 200);
  assert.equal(reloj0.token, null);
  const [s1, reloj1] = await put('/api/configuracion/reloj', null, { host: '10.1.2.3', port: 5010, resumenPeriodo: 'QUINCENAL' });
  assert.equal(s1, 200, JSON.stringify(reloj1));
  assert.ok(reloj1.token);
  const [sSin] = await put('/api/configuracion/reloj', null, { port: 5011 });
  assert.equal(sSin, 412, 'con el documento ya creado, el token es obligatorio');
  const [sCp, cp] = await put('/api/configuracion/reloj', reloj1.token, { controlPort: 5006 });
  assert.equal(sCp, 400);
  assert.equal(cp.error.codigo, 'CONFIGURACION_INVALIDA');

  // Motivos: dos pestañas con el mismo token.
  const [, motivos] = await get('/api/configuracion/motivos-ausencia');
  const id = motivos.motivos[0].id;
  const [sA, a] = await put(`/api/configuracion/motivos-ausencia/${id}`, motivos.token, { etiqueta: 'Pestaña A' });
  assert.equal(sA, 200, JSON.stringify(a));
  const [sB, b] = await put(`/api/configuracion/motivos-ausencia/${id}`, motivos.token, { etiqueta: 'Pestaña B' });
  assert.equal(sB, 409);
  assert.equal(b.error.codigo, 'CONFLICTO_CONCURRENCIA');

  // "Reinicio": una app nueva (otro pool, otro ConfigStore) lee lo guardado.
  const otraApp = crearApp({ env: envWeb() });
  const otro = createServer((req, res) => otraApp(req, res).catch((e) => { res.writeHead(500); res.end(String(e)); }));
  await new Promise((resolve) => otro.listen(0, '127.0.0.1', resolve));
  try {
    const url = `http://127.0.0.1:${otro.address().port}`;
    const reloj = await (await fetch(`${url}/api/configuracion/reloj`)).json();
    assert.equal(reloj.host, '10.1.2.3');
    assert.equal(reloj.port, 5010);
    assert.ok(!('controlPort' in reloj));
    const m = await (await fetch(`${url}/api/configuracion/motivos-ausencia`)).json();
    assert.equal(m.motivos.find((x) => x.id === id).etiqueta, 'Pestaña A', 'se conserva lo de la primera pestaña');
  } finally {
    otro.close();
    await otraApp.cerrar();
  }
});

test('base caída: la web responde 503 BASE_NO_DISPONIBLE con mensaje claro y sin credenciales', { skip: omitir }, async () => {
  const app = crearApp({ env: envWeb({ DB_EMPLEADOS_CONNECT_STRING: 'localhost:1/SIN_BASE' }) });
  const caido = createServer((req, res) => app(req, res).catch((e) => { res.writeHead(500); res.end(String(e)); }));
  await new Promise((resolve) => caido.listen(0, '127.0.0.1', resolve));
  try {
    for (const ruta of ['/api/calendarios', `/api/calendarios/${P2}`, '/api/vacaciones']) {
      const res = await fetch(`http://127.0.0.1:${caido.address().port}${ruta}`);
      const cuerpo = await res.json();
      assert.equal(res.status, 503, `${ruta}: ${JSON.stringify(cuerpo)}`);
      assert.equal(cuerpo.error.codigo, 'BASE_NO_DISPONIBLE');
      assert.equal(cuerpo.error.mensaje, 'No se puede conectar con la base de datos. Reintentá en unos minutos.');
      assert.ok(!JSON.stringify(cuerpo).includes(process.env.DB_EMPLEADOS_PASSWORD), 'no filtra la contraseña');
    }
  } finally {
    caido.close();
    await app.cerrar();
  }
});
