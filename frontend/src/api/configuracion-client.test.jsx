import { crearClienteConfiguracion, MENSAJE_CONFLICTO } from './configuracion-client.js';

// feature 044 (US4, T062) — El cliente de Configuración guarda el token de cada
// documento al leerlo, lo envía en `?token=` al escribir, anota el token nuevo
// de la respuesta y traduce 409/412 a un error de conflicto con mensaje claro.

function respuesta(status, body) {
  return { ok: status >= 200 && status < 300, status, json: async () => body };
}

function fetchFalso(respuestas) {
  const llamadas = [];
  const fn = vi.fn(async (url, opciones = {}) => {
    llamadas.push({ url, ...opciones });
    const r = respuestas.shift();
    return typeof r === 'function' ? r(url, opciones) : r;
  });
  return { fn, llamadas };
}

test('la lectura guarda el token y lo quita del cuerpo; la escritura lo envía en ?token=', async () => {
  const f = fetchFalso([
    respuesta(200, { motivos: [{ id: 'a' }], token: 'T1' }),
    respuesta(200, { id: 'a', etiqueta: 'X', token: 'T2' }),
    respuesta(200, { id: 'a', etiqueta: 'Y', token: 'T3' }),
  ]);
  const cliente = crearClienteConfiguracion({ fetchImpl: f.fn, base: '/api' });

  const leido = await cliente.obtenerMotivos();
  expect(leido).toEqual({ motivos: [{ id: 'a' }] });

  const editado = await cliente.editarMotivo('a', { etiqueta: 'X' });
  expect(f.llamadas[1].url).toBe('/api/configuracion/motivos-ausencia/a?token=T1');
  expect(f.llamadas[1].method).toBe('PUT');
  expect(editado).toEqual({ id: 'a', etiqueta: 'X' });

  await cliente.editarMotivo('a', { etiqueta: 'Y' });
  expect(f.llamadas[2].url).toBe('/api/configuracion/motivos-ausencia/a?token=T2');
});

test('cada documento tiene su propio token', async () => {
  const f = fetchFalso([
    respuesta(200, { host: 'h', token: 'R1' }),
    respuesta(200, { esquemaSemanal: [], modalidades: {}, categorias: {}, token: 'C1' }),
    respuesta(200, { eliminada: true, token: 'C2' }),
    respuesta(200, { host: 'h2', token: 'R2' }),
  ]);
  const cliente = crearClienteConfiguracion({ fetchImpl: f.fn, base: '' });
  await cliente.obtenerReloj();
  await cliente.obtenerCategorias();
  await cliente.eliminarModalidad('m 1');
  expect(f.llamadas[2].url).toBe('/configuracion/categorias/modalidades/m%201?token=C1');
  expect(f.llamadas[2].method).toBe('DELETE');
  await cliente.guardarReloj({ host: 'h2' });
  expect(f.llamadas[3].url).toBe('/configuracion/reloj?token=R1');
});

test('409 CONFLICTO_CONCURRENCIA y 412 TOKEN_REQUERIDO → error de conflicto con mensaje claro', async () => {
  const f = fetchFalso([
    respuesta(409, { error: { codigo: 'CONFLICTO_CONCURRENCIA', mensaje: 'x' } }),
    respuesta(412, { error: { codigo: 'TOKEN_REQUERIDO', mensaje: 'y' } }),
  ]);
  const cliente = crearClienteConfiguracion({ fetchImpl: f.fn, base: '' });
  await expect(cliente.guardarReloj({ port: 1 })).rejects.toMatchObject({ conflicto: true, status: 409, message: MENSAJE_CONFLICTO });
  await expect(cliente.guardarEsquemaSemanal(['lunes'])).rejects.toMatchObject({ conflicto: true, status: 412 });
  expect(MENSAJE_CONFLICTO).toMatch(/Otro usuario modificó esta configuración/);
});

test('otros errores (p. ej. 409 MODALIDAD_EN_USO) no son conflicto y conservan su mensaje', async () => {
  const f = fetchFalso([respuesta(409, { error: { codigo: 'MODALIDAD_EN_USO', mensaje: 'en uso por ADMIN' } })]);
  const cliente = crearClienteConfiguracion({ fetchImpl: f.fn, base: '' });
  await expect(cliente.eliminarModalidad('mensual')).rejects.toMatchObject({ conflicto: false, message: 'en uso por ADMIN' });
});

test('sin token todavía (documento nuevo) la escritura va sin ?token=', async () => {
  const f = fetchFalso([respuesta(200, { host: 'h', token: null }), respuesta(200, { host: 'h', token: 'N1' })]);
  const cliente = crearClienteConfiguracion({ fetchImpl: f.fn, base: '' });
  await cliente.obtenerReloj();
  await cliente.guardarReloj({ host: 'h' });
  expect(f.llamadas[1].url).toBe('/configuracion/reloj');
});
