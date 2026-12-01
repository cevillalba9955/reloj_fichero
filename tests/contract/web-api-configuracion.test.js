import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { createServer as createHttpServer } from 'node:http';
import { crearEntornoConfiguracion } from '../helpers/configuracion-entorno.js';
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

// feature 014 — Contrato de /api/configuracion/* (contracts/web-api-configuracion.md).
// US1 (T007): GET/PUT /api/configuracion/reloj (host/port). US1 (proxy): POST
// .../probar-conexion contra un control-API real de prueba.

// --- Reloj y servicio (US1) -------------------------------------------------

test('GET /api/configuracion/reloj → 200 con los valores actuales', { skip: omitirSinBase }, async () => {
  const e = await crearEntornoConfiguracion();
  try {
    const res = await fetch(`${e.base}/api/configuracion/reloj`);
    assert.equal(res.status, 200);
    const body = await res.json();
    assert.equal(body.host, '10.0.0.5');
    assert.equal(body.port, 5005);
    assert.ok('timeoutMs' in body && 'resumenPeriodo' in body);
  } finally {
    await e.close();
  }
});

test('PUT /api/configuracion/reloj — guardado válido → 200 y persiste en la base', { skip: omitirSinBase }, async () => {
  const e = await crearEntornoConfiguracion();
  try {
    const res = await fetch(await conToken(e, '/api/configuracion/reloj'), {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ host: '10.0.0.9', port: 6000 }),
    });
    assert.equal(res.status, 200);
    const body = await res.json();
    assert.equal(body.host, '10.0.0.9');
    assert.equal(body.port, 6000);

    const releido = await (await fetch(`${e.base}/api/configuracion/reloj`)).json();
    assert.equal(releido.host, '10.0.0.9');
    assert.equal(releido.port, 6000);

    const guardado = await e.leerDocumento('servicio');
    assert.equal(guardado.host, '10.0.0.9', 'quedó en TM_CONFIGURACION (documento servicio)');
    assert.equal(guardado.port, 6000);
    assert.equal(guardado.timeoutMs, 5000, 'lo que no se tocó conserva su valor');
  } finally {
    await e.close();
  }
});

test('PUT /api/configuracion/reloj — puerto fuera de rango → 400 y no persiste nada', { skip: omitirSinBase }, async () => {
  const e = await crearEntornoConfiguracion();
  try {
    const res = await fetch(await conToken(e, '/api/configuracion/reloj'), {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ host: '10.0.0.9', port: 70000 }),
    });
    assert.equal(res.status, 400);
    assert.equal((await res.json()).error.codigo, 'CONFIGURACION_INVALIDA');

    const releido = await (await fetch(`${e.base}/api/configuracion/reloj`)).json();
    assert.equal(releido.host, '10.0.0.5', 'FICHADAS_HOST tampoco se persistió (rechazo atómico)');
    assert.equal(releido.port, 5005);
  } finally {
    await e.close();
  }
});

// --- feature 044 (US4): token por documento ---------------------------------

test('GET de cada documento de Configuración devuelve un token', { skip: omitirSinBase }, async () => {
  const e = await crearEntornoConfiguracion();
  try {
    for (const ruta of ['/api/configuracion/reloj', '/api/configuracion/motivos-ausencia', '/api/configuracion/categorias']) {
      const body = await (await fetch(`${e.base}${ruta}`)).json();
      assert.equal(typeof body.token, 'string', `${ruta} devuelve token`);
      assert.ok(body.token.length > 0);
    }
  } finally {
    await e.close();
  }
});

test('PUT /api/configuracion/reloj sin ?token= → 412 TOKEN_REQUERIDO y no persiste', { skip: omitirSinBase }, async () => {
  const e = await crearEntornoConfiguracion();
  try {
    const res = await fetch(`${e.base}/api/configuracion/reloj`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ host: '10.0.0.77' }),
    });
    assert.equal(res.status, 412);
    assert.equal((await res.json()).error.codigo, 'TOKEN_REQUERIDO');
    assert.equal((await (await fetch(`${e.base}/api/configuracion/reloj`)).json()).host, '10.0.0.5');
  } finally {
    await e.close();
  }
});

test('dos pestañas: la segunda escritura con el token viejo → 409 y se conserva lo de la primera', { skip: omitirSinBase }, async () => {
  const e = await crearEntornoConfiguracion();
  try {
    const { token: viejo } = await (await fetch(`${e.base}/api/configuracion/motivos-ausencia`)).json();
    const primera = await fetch(`${e.base}/api/configuracion/motivos-ausencia/sin_aviso?token=${encodeURIComponent(viejo)}`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ etiqueta: 'Primera pestaña' }),
    });
    assert.equal(primera.status, 200);
    const { token: nuevo } = await primera.json();
    assert.notEqual(nuevo, viejo, 'la escritura devuelve el token nuevo');

    const segunda = await fetch(`${e.base}/api/configuracion/motivos-ausencia/sin_aviso?token=${encodeURIComponent(viejo)}`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ etiqueta: 'Segunda pestaña' }),
    });
    assert.equal(segunda.status, 409);
    assert.equal((await segunda.json()).error.codigo, 'CONFLICTO_CONCURRENCIA');

    const { motivos } = await (await fetch(`${e.base}/api/configuracion/motivos-ausencia`)).json();
    assert.equal(motivos.find((m) => m.id === 'sin_aviso').etiqueta, 'Primera pestaña');
  } finally {
    await e.close();
  }
});

test('categorías: escritura con token viejo → 409; sin token → 412', { skip: omitirSinBase }, async () => {
  const e = await crearEntornoConfiguracion();
  try {
    const { token: viejo } = await (await fetch(`${e.base}/api/configuracion/categorias`)).json();
    const ok = await fetch(`${e.base}/api/configuracion/categorias/esquema-semanal?token=${viejo}`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ dias: ['lunes'] }),
    });
    assert.equal(ok.status, 200);
    const conflicto = await fetch(`${e.base}/api/configuracion/categorias/esquema-semanal?token=${viejo}`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ dias: ['martes'] }),
    });
    assert.equal(conflicto.status, 409);
    const sinToken = await fetch(`${e.base}/api/configuracion/categorias/esquema-semanal`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ dias: ['martes'] }),
    });
    assert.equal(sinToken.status, 412);
  } finally {
    await e.close();
  }
});

test('PUT /api/configuracion/reloj con controlPort → 400 CONFIGURACION_INVALIDA (campo desconocido)', { skip: omitirSinBase }, async () => {
  const e = await crearEntornoConfiguracion();
  try {
    const res = await fetch(await conToken(e, '/api/configuracion/reloj'), {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ controlPort: 5006 }),
    });
    assert.equal(res.status, 400);
    const { error } = await res.json();
    assert.equal(error.codigo, 'CONFIGURACION_INVALIDA');
    assert.match(error.mensaje, /campo desconocido/);
    assert.ok(!('controlPort' in (await (await fetch(`${e.base}/api/configuracion/reloj`)).json())));
  } finally {
    await e.close();
  }
});

// --- Categorías, modalidades y esquema semanal (US3) ------------------------

const MODALIDAD_QUINCENAL = {
  tipo: 'Quincenal',
  aperturaOficial: '06:00',
  cierreOficial: '14:00',
  margenAperturaMin: 15,
  margenCierreMin: 15,
  ventanaApertura: ['05:00', '10:00'],
  ventanaCierre: ['10:00', '23:59'],
};

test('GET /api/configuracion/categorias → 200 con modalidades/categorias/esquemaSemanal', { skip: omitirSinBase }, async () => {
  const e = await crearEntornoConfiguracion();
  try {
    const body = await (await fetch(`${e.base}/api/configuracion/categorias`)).json();
    assert.ok(body.modalidades.mensual);
    assert.equal(body.categorias.ADMIN.modalidad, 'mensual');
    assert.deepEqual(body.esquemaSemanal, ['lunes', 'martes', 'miercoles', 'jueves', 'viernes']);
  } finally {
    await e.close();
  }
});

test('PUT /api/configuracion/categorias/esquema-semanal — válido → 200; vacío → 400', { skip: omitirSinBase }, async () => {
  const e = await crearEntornoConfiguracion();
  try {
    const ok = await fetch(await conToken(e, '/api/configuracion/categorias/esquema-semanal'), {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ dias: ['lunes', 'martes'] }),
    });
    assert.equal(ok.status, 200);

    const invalido = await fetch(await conToken(e, '/api/configuracion/categorias/esquema-semanal'), {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ dias: [] }),
    });
    assert.equal(invalido.status, 400);
    assert.equal((await invalido.json()).error.codigo, 'CONFIGURACION_INVALIDA');
  } finally {
    await e.close();
  }
});

test('POST /api/configuracion/categorias/modalidades — alta → 201, disponible para asignar', { skip: omitirSinBase }, async () => {
  const e = await crearEntornoConfiguracion();
  try {
    const res = await fetch(await conToken(e, '/api/configuracion/categorias/modalidades'), {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ nombre: 'quincenal_operarios', ...MODALIDAD_QUINCENAL }),
    });
    assert.equal(res.status, 201);

    const categorias = await (await fetch(`${e.base}/api/configuracion/categorias`)).json();
    assert.ok(categorias.modalidades.quincenal_operarios);
  } finally {
    await e.close();
  }
});

test('DELETE /api/configuracion/categorias/modalidades/:nombre — en uso → 409 con las categorías', { skip: omitirSinBase }, async () => {
  const e = await crearEntornoConfiguracion();
  try {
    const res = await fetch(await conToken(e, '/api/configuracion/categorias/modalidades/mensual'), { method: 'DELETE' });
    assert.equal(res.status, 409);
    const body = await res.json();
    assert.equal(body.error.codigo, 'MODALIDAD_EN_USO');
    assert.match(body.error.mensaje, /ADMIN/);
  } finally {
    await e.close();
  }
});

test('DELETE /api/configuracion/categorias/modalidades/:nombre — sin uso → 200', { skip: omitirSinBase }, async () => {
  const e = await crearEntornoConfiguracion();
  try {
    await fetch(await conToken(e, '/api/configuracion/categorias/modalidades'), {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ nombre: 'quincenal_operarios', ...MODALIDAD_QUINCENAL }),
    });
    const res = await fetch(await conToken(e, '/api/configuracion/categorias/modalidades/quincenal_operarios'), {
      method: 'DELETE',
    });
    assert.equal(res.status, 200);
    const body = await res.json();
    assert.equal(body.eliminada, true);
    assert.equal(typeof body.token, 'string', 'trae el token nuevo del documento');
  } finally {
    await e.close();
  }
});

test('POST /api/configuracion/categorias/categorias — código duplicado → 400; modalidad inexistente → 400', { skip: omitirSinBase }, async () => {
  const e = await crearEntornoConfiguracion();
  try {
    const duplicado = await fetch(await conToken(e, '/api/configuracion/categorias/categorias'), {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ codigo: 'ADMIN', modalidad: 'mensual' }),
    });
    assert.equal(duplicado.status, 400);
    assert.equal((await duplicado.json()).error.codigo, 'CATEGORIA_DUPLICADA');

    const sinModalidad = await fetch(await conToken(e, '/api/configuracion/categorias/categorias'), {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ codigo: 'PROD', modalidad: 'fantasma' }),
    });
    assert.equal(sinModalidad.status, 400);
    assert.equal((await sinModalidad.json()).error.codigo, 'MODALIDAD_INEXISTENTE');
  } finally {
    await e.close();
  }
});

test('PUT /api/configuracion/categorias/categorias/:codigo — reasigna la modalidad', { skip: omitirSinBase }, async () => {
  const e = await crearEntornoConfiguracion();
  try {
    await fetch(await conToken(e, '/api/configuracion/categorias/modalidades'), {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ nombre: 'quincenal_operarios', ...MODALIDAD_QUINCENAL }),
    });
    const res = await fetch(await conToken(e, '/api/configuracion/categorias/categorias/ADMIN'), {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ modalidad: 'quincenal_operarios' }),
    });
    assert.equal(res.status, 200);
    const categorias = await (await fetch(`${e.base}/api/configuracion/categorias`)).json();
    assert.equal(categorias.categorias.ADMIN.modalidad, 'quincenal_operarios');
  } finally {
    await e.close();
  }
});

test('DELETE /api/configuracion/categorias/categorias/:codigo — no se ofrece (FR-012a) → 405', { skip: omitirSinBase }, async () => {
  const e = await crearEntornoConfiguracion();
  try {
    const res = await fetch(await conToken(e, '/api/configuracion/categorias/categorias/ADMIN'), { method: 'DELETE' });
    assert.equal(res.status, 405, 'eliminar una categoría no es una operación soportada por esta página');

    const categorias = await (await fetch(`${e.base}/api/configuracion/categorias`)).json();
    assert.ok(categorias.categorias.ADMIN, 'la categoría sigue existiendo, intacta');
  } finally {
    await e.close();
  }
});

test('PUT /api/configuracion/categorias/categorias/:codigo — código inexistente → 404', { skip: omitirSinBase }, async () => {
  const e = await crearEntornoConfiguracion();
  try {
    const res = await fetch(await conToken(e, '/api/configuracion/categorias/categorias/NOEXISTE'), {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ modalidad: 'mensual' }),
    });
    assert.equal(res.status, 404);
    assert.equal((await res.json()).error.codigo, 'CATEGORIA_NO_ENCONTRADA');
  } finally {
    await e.close();
  }
});

test('POST /api/configuracion/reloj/probar-conexion — proxea al control-API y devuelve { ok }', { skip: omitirSinBase }, async () => {
  const control = createHttpServer(async (req, res) => {
    if (req.method === 'POST' && req.url === '/probar-conexion') {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ ok: true }));
      return;
    }
    res.writeHead(404).end();
  });
  await new Promise((r) => control.listen(0, '127.0.0.1', r));
  try {
    const e = await crearEntornoConfiguracion({
      envExtra: { FICHADAS_CONTROL_URL: `http://127.0.0.1:${control.address().port}` },
    });
    try {
      const res = await fetch(`${e.base}/api/configuracion/reloj/probar-conexion`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ host: '10.0.0.5', port: 5005 }),
      });
      assert.equal(res.status, 200);
      assert.deepEqual(await res.json(), { ok: true });
    } finally {
      await e.close();
    }
  } finally {
    control.close();
  }
});

test('POST /api/configuracion/reloj/probar-conexion — control-API no disponible → 502', { skip: omitirSinBase }, async () => {
  const e = await crearEntornoConfiguracion({
    envExtra: { FICHADAS_CONTROL_URL: 'http://127.0.0.1:1' }, // nada escuchando
  });
  try {
    const res = await fetch(`${e.base}/api/configuracion/reloj/probar-conexion`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ host: '10.0.0.5', port: 5005 }),
    });
    assert.equal(res.status, 502);
    assert.equal((await res.json()).error.codigo, 'SERVICIO_FICHADAS_NO_DISPONIBLE');
  } finally {
    await e.close();
  }
});

test('PUT /api/configuracion/reloj — guarda el resto de los parámetros operativos (US4)', { skip: omitirSinBase }, async () => {
  const e = await crearEntornoConfiguracion();
  try {
    const res = await fetch(await conToken(e, '/api/configuracion/reloj'), {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        timeoutMs: 8000,
        tickIntervalMs: 120000,
        statusIntervalMs: 30000,
        entradaHora: '07:30',
        entradaDuracion: 45,
        fullHandshake: true,
        resumenPeriodo: 'QUINCENAL',
      }),
    });
    assert.equal(res.status, 200);
    const body = await res.json();
    assert.equal(body.timeoutMs, 8000);
    assert.equal(body.tickIntervalMs, 120000);
    assert.equal(body.statusIntervalMs, 30000);
    assert.equal(body.entradaHora, '07:30');
    assert.equal(body.entradaDuracion, 45);
    assert.equal(body.fullHandshake, true);
    assert.ok(!('controlPort' in body), 'controlPort ya no es editable desde la página (FR-004)');
    assert.equal(body.resumenPeriodo, 'QUINCENAL');
    // host/port no se tocaron por este guardado
    assert.equal(body.host, '10.0.0.5');
  } finally {
    await e.close();
  }
});

test('PUT /api/configuracion/reloj — un campo inválido no persiste ningún campo del body (US4, FR-004)', { skip: omitirSinBase }, async () => {
  const e = await crearEntornoConfiguracion();
  try {
    const res = await fetch(await conToken(e, '/api/configuracion/reloj'), {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ timeoutMs: 9000, entradaHora: '25:99' }),
    });
    assert.equal(res.status, 400);

    const releido = await (await fetch(`${e.base}/api/configuracion/reloj`)).json();
    assert.equal(releido.timeoutMs, 5000, 'timeoutMs tampoco se persistió (rechazo atómico)');
  } finally {
    await e.close();
  }
});

// --- Motivos de ausencia (US2) ----------------------------------------------

test('GET /api/configuracion/motivos-ausencia → 200 con el catálogo completo (incluye inactivos)', { skip: omitirSinBase }, async () => {
  const e = await crearEntornoConfiguracion({
    motivos: {
      motivos: [
        { id: 'sin_aviso', etiqueta: 'Sin Aviso', tipoPago: 'No paga', activo: true },
        { id: 'viejo', etiqueta: 'Viejo', tipoPago: 'Paga', activo: false },
      ],
    },
  });
  try {
    const body = await (await fetch(`${e.base}/api/configuracion/motivos-ausencia`)).json();
    assert.equal(body.motivos.length, 2);
    assert.ok(body.motivos.some((m) => m.id === 'viejo' && m.activo === false));
  } finally {
    await e.close();
  }
});

test('POST /api/configuracion/motivos-ausencia — alta → 201, aparece en el catálogo', { skip: omitirSinBase }, async () => {
  const e = await crearEntornoConfiguracion();
  try {
    const res = await fetch(await conToken(e, '/api/configuracion/motivos-ausencia'), {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ id: 'mudanza', etiqueta: 'Mudanza', tipoPago: 'No paga' }),
    });
    assert.equal(res.status, 201);
    assert.equal((await res.json()).etiqueta, 'Mudanza');

    const catalogo = await (await fetch(`${e.base}/api/configuracion/motivos-ausencia`)).json();
    assert.ok(catalogo.motivos.some((m) => m.id === 'mudanza'));
  } finally {
    await e.close();
  }
});

test('POST /api/configuracion/motivos-ausencia — id duplicado → 400 MOTIVO_DUPLICADO', { skip: omitirSinBase }, async () => {
  const e = await crearEntornoConfiguracion();
  try {
    const res = await fetch(await conToken(e, '/api/configuracion/motivos-ausencia'), {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ id: 'sin_aviso', etiqueta: 'Otra', tipoPago: 'Paga' }),
    });
    assert.equal(res.status, 400);
    assert.equal((await res.json()).error.codigo, 'MOTIVO_DUPLICADO');
  } finally {
    await e.close();
  }
});

test('PUT /api/configuracion/motivos-ausencia/:id — edita etiqueta/tipoPago sin cambiar el id', { skip: omitirSinBase }, async () => {
  const e = await crearEntornoConfiguracion();
  try {
    const res = await fetch(await conToken(e, '/api/configuracion/motivos-ausencia/sin_aviso'), {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ etiqueta: 'Sin aviso previo', tipoPago: 'Paga' }),
    });
    assert.equal(res.status, 200);
    const body = await res.json();
    assert.equal(body.id, 'sin_aviso');
    assert.equal(body.etiqueta, 'Sin aviso previo');
    assert.equal(body.tipoPago, 'Paga');
  } finally {
    await e.close();
  }
});

test('PUT /api/configuracion/motivos-ausencia/:id — activo:false desactiva (FR-009)', { skip: omitirSinBase }, async () => {
  const e = await crearEntornoConfiguracion();
  try {
    await fetch(await conToken(e, '/api/configuracion/motivos-ausencia/sin_aviso'), {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ activo: false }),
    });
    const activos = await (await fetch(`${e.base}/api/motivos-ausencia`)).json();
    assert.ok(!activos.motivos.some((m) => m.id === 'sin_aviso'), 'ya no se ofrece para nuevas justificaciones');

    const completo = await (await fetch(`${e.base}/api/configuracion/motivos-ausencia`)).json();
    assert.ok(completo.motivos.some((m) => m.id === 'sin_aviso'), 'sigue existiendo en el catálogo completo');
  } finally {
    await e.close();
  }
});

test('PUT /api/configuracion/motivos-ausencia/:id — id inexistente → 404', { skip: omitirSinBase }, async () => {
  const e = await crearEntornoConfiguracion();
  try {
    const res = await fetch(await conToken(e, '/api/configuracion/motivos-ausencia/no_existe'), {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ etiqueta: 'X' }),
    });
    assert.equal(res.status, 404);
    assert.equal((await res.json()).error.codigo, 'MOTIVO_NO_ENCONTRADO');
  } finally {
    await e.close();
  }
});

test('POST /api/configuracion/reloj/probar-conexion — body inválido → 400', { skip: omitirSinBase }, async () => {
  const e = await crearEntornoConfiguracion();
  try {
    const res = await fetch(`${e.base}/api/configuracion/reloj/probar-conexion`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ host: '10.0.0.5' }),
    });
    assert.equal(res.status, 400);
    assert.equal((await res.json()).error.codigo, 'CONFIGURACION_INVALIDA');
  } finally {
    await e.close();
  }
});
