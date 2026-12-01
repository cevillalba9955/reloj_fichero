import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { crearEntornoConfiguracion } from '../helpers/configuracion-entorno.js';
import { parseCategoriasConfig } from '../../src/presentismo/config/categorias-config.js';
import { omitirSinBase, cerrarBasePruebas } from '../helpers/base-pruebas.js';

// feature 044 (US6): corre contra la base de pruebas (npm run test:db); sin base se saltea.
after(cerrarBasePruebas);

// feature 044 (US4): las escrituras de Configuración exigen el token del documento (?token=).
// `conToken` lee el token vigente con el GET del documento y arma la URL de la escritura.
function documentoDe(path) {
  if (path.startsWith('/api/configuracion/reloj')) return '/api/configuracion/reloj';
  if (path.startsWith('/api/configuracion/motivos-ausencia')) return '/api/configuracion/motivos-ausencia';
  return '/api/configuracion/categorias';
}
async function conToken(e, path, headers = undefined) {
  const { token } = await (await fetch(`${e.base}${documentoDe(path)}`, { headers })).json();
  return `${e.base}${path}?token=${encodeURIComponent(token ?? '')}`;
}

// feature 014 — Integración end-to-end de la página de Configuración, un
// escenario por historia de usuario (spec.md, sección "Independent Test" de
// cada una).

// --- US1: guardar → releer host/puerto del reloj ---------------------------

// --- US4: resto de los parámetros operativos --------------------------------

test('US4: un valor fuera de rango en un parámetro operativo no persiste ningún campo del guardado', { skip: omitirSinBase }, async () => {
  const e = await crearEntornoConfiguracion();
  try {
    await fetch(await conToken(e, '/api/configuracion/reloj'), {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ entradaHora: '07:30', entradaDuracion: -5 }),
    });

    const releido = await (await fetch(`${e.base}/api/configuracion/reloj`)).json();
    assert.equal(releido.entradaHora, '07:00', 'valor default: el guardado completo se rechazó');
  } finally {
    await e.close();
  }
});

test('US1: guardar host/puerto del reloj persiste y se refleja en una relectura posterior', { skip: omitirSinBase }, async () => {
  const e = await crearEntornoConfiguracion();
  try {
    await fetch(await conToken(e, '/api/configuracion/reloj'), {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ host: '192.168.1.50', port: 5010 }),
    });

    // Simula "recargar la página" / una request nueva independiente.
    const releido = await (await fetch(`${e.base}/api/configuracion/reloj`)).json();
    assert.equal(releido.host, '192.168.1.50');
    assert.equal(releido.port, 5010);
  } finally {
    await e.close();
  }
});

// --- US2: un motivo creado/desactivado se refleja en el selector -----------

test('US2: un motivo creado en Configuración aparece en el selector de Justificación de Ausencias', { skip: omitirSinBase }, async () => {
  const e = await crearEntornoConfiguracion();
  try {
    await fetch(await conToken(e, '/api/configuracion/motivos-ausencia'), {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ id: 'mudanza', etiqueta: 'Mudanza', tipoPago: 'No paga' }),
    });

    const selector = await (await fetch(`${e.base}/api/motivos-ausencia`)).json();
    assert.ok(selector.motivos.some((m) => m.id === 'mudanza'));
  } finally {
    await e.close();
  }
});

test('US2: desactivar un motivo lo saca del selector sin tocar el catálogo completo', { skip: omitirSinBase }, async () => {
  const e = await crearEntornoConfiguracion();
  try {
    await fetch(await conToken(e, '/api/configuracion/motivos-ausencia/enfermedad'), {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ activo: false }),
    });

    const selector = await (await fetch(`${e.base}/api/motivos-ausencia`)).json();
    assert.ok(!selector.motivos.some((m) => m.id === 'enfermedad'));

    const catalogo = await (await fetch(`${e.base}/api/configuracion/motivos-ausencia`)).json();
    assert.ok(catalogo.motivos.some((m) => m.id === 'enfermedad'), 'sigue en el catálogo completo, solo inactivo');
  } finally {
    await e.close();
  }
});

// --- US3: modalidad/categoría editada afecta el próximo cálculo de presentismo --

test('US3: una categoría reasignada a otra modalidad usa el horario nuevo en el próximo cálculo', { skip: omitirSinBase }, async () => {
  const e = await crearEntornoConfiguracion();
  try {
    await fetch(await conToken(e, '/api/configuracion/categorias/modalidades'), {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        nombre: 'quincenal_operarios',
        tipo: 'Quincenal',
        aperturaOficial: '06:00',
        cierreOficial: '14:00',
        margenAperturaMin: 15,
        margenCierreMin: 15,
        ventanaApertura: ['05:00', '10:00'],
        ventanaCierre: ['10:00', '23:59'],
      }),
    });
    await fetch(await conToken(e, '/api/configuracion/categorias/categorias/ADMIN'), {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ modalidad: 'quincenal_operarios' }),
    });

    // Simula el próximo `npm run presentismo`: un proceso nuevo que relee la configuración de la
    // base desde cero (misma validación que usa el CLI).
    const configRecargada = parseCategoriasConfig(await e.leerDocumento('categorias'));
    const modalidad = configRecargada.resolverModalidadPorCategoria('ADMIN');
    assert.equal(modalidad.tipo, 'Quincenal');
    assert.equal(modalidad.aperturaOficial, 360); // 06:00 en minutos
  } finally {
    await e.close();
  }
});

test('US3: eliminar una modalidad en uso se bloquea (no rompe la categoría que la usa)', { skip: omitirSinBase }, async () => {
  const e = await crearEntornoConfiguracion();
  try {
    const res = await fetch(await conToken(e, '/api/configuracion/categorias/modalidades/mensual'), { method: 'DELETE' });
    assert.equal(res.status, 409);

    const configRecargada = parseCategoriasConfig(await e.leerDocumento('categorias'));
    assert.equal(configRecargada.resolverModalidadPorCategoria('ADMIN').tipo, 'Mensual', 'sigue intacta');
  } finally {
    await e.close();
  }
});
