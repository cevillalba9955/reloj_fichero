import { ApiError } from './router.js';
import { exigirRol } from '../acl/autorizacion.js';
import {
  aplicarCambiosServicio,
  normalizarParametros,
  ParametroServicioInvalidoError,
} from '../../config/parametros-servicio.js';
import {
  parseMotivosAusenciaConfig,
  serializarMotivosAusenciaConfig,
  agregarMotivo,
  editarMotivo,
} from '../../presentismo/config/motivos-ausencia-config.js';
import {
  parseCategoriasConfig,
  serializarCategoriasConfig,
  agregarModalidad,
  editarModalidad,
  eliminarModalidad,
  agregarCategoria,
  editarCategoriaModalidad,
  editarEsquemaSemanal,
} from '../../presentismo/config/categorias-config.js';

// feature 014 — Handlers de la API de "Configuración": parámetros del reloj y del servicio, catálogo
// de motivos de ausencia y categorías/modalidades/esquema semanal (contracts/web-api-configuracion.md).
//
// feature 044 (US4) — Todo pasa por el ConfigStore (`ctx.configStore`: archivos o TM_CONFIGURACION):
// - cada GET devuelve además el `token` del documento;
// - cada escritura lo exige en `?token=` (412 TOKEN_REQUERIDO si falta y el documento existe; 409
//   CONFLICTO_CONCURRENCIA si otro usuario guardó antes) y responde con el `token` nuevo;
// - `controlPort` ya no es editable (puerto de proceso, FR-004): el PUT lo rechaza como campo
//   desconocido.
// Los 409/412 los arma el router a partir de los errores tipados del store.

function relanzarComoConfiguracionInvalida(err) {
  throw new ApiError(400, 'CONFIGURACION_INVALIDA', err.message);
}

// Rol de origen de la sesión: queda como `actualizado_por` del documento (auditoría liviana).
const usuarioDe = (ctx, req) => {
  const valor = req?.headers?.[ctx.aclHeaderRol];
  return typeof valor === 'string' && valor !== '' ? valor : null;
};

// Lee un documento parseado + su token. Documento inexistente: `null` (solo posible en la base).
async function leer(ctx, clave, parsear) {
  const { valor, token } = await ctx.configStore.obtener(clave);
  if (valor === null) {
    throw new ApiError(404, 'CONFIGURACION_NO_ENCONTRADA', `No hay configuración "${clave}" cargada todavía`);
  }
  return { config: parsear(valor), token };
}

// Aplica `editar(config)` (puede lanzar → 400) y guarda con el token recibido.
async function editarYGuardar(ctx, { clave, config, editar, serializar, query, req, errorAMapear }) {
  let actualizado;
  try {
    actualizado = editar(config);
  } catch (err) {
    if (errorAMapear) errorAMapear(err);
    relanzarComoConfiguracionInvalida(err);
  }
  const { token } = await ctx.configStore.guardar(clave, serializar(actualizado), query?.token || null, usuarioDe(ctx, req));
  return { actualizado, token };
}

// feature 016 (FR-007): TODAS las rutas de Configuración requieren rol `configurador`, incluidos los
// `GET`. `exigirRol` envuelve cada handler al registrarlo.
export function registrarRutas(router, ctx) {
  // --- Reloj y servicio (documento `servicio`) ----------------------------

  router.add('GET', '/api/configuracion/reloj', exigirRol(ctx, 'configurador', async () => {
    const { valor, token } = await ctx.configStore.obtener('servicio');
    return { status: 200, body: { ...normalizarParametros(valor), token } };
  }));

  router.add('PUT', '/api/configuracion/reloj', exigirRol(ctx, 'configurador', async ({ body, query, req }) => {
    const { valor } = await ctx.configStore.obtener('servicio');
    let nuevo;
    try {
      nuevo = aplicarCambiosServicio(valor, body ?? {});
    } catch (err) {
      if (err instanceof ParametroServicioInvalidoError) relanzarComoConfiguracionInvalida(err);
      throw err;
    }
    const { token } = await ctx.configStore.guardar('servicio', nuevo, query?.token || null, usuarioDe(ctx, req));
    return { status: 200, body: { ...nuevo, token } };
  }));

  router.add('POST', '/api/configuracion/reloj/probar-conexion', exigirRol(ctx, 'configurador', async ({ body }) => {
    const { host, port } = body ?? {};
    if (typeof host !== 'string' || host.trim() === '' || !Number.isInteger(port)) {
      throw new ApiError(400, 'CONFIGURACION_INVALIDA', 'Se requiere host (string) y port (entero)');
    }
    const resultado = await ctx.consultarReloj.probarConexion(host, port);
    if (!resultado.disponible) {
      throw new ApiError(502, 'SERVICIO_FICHADAS_NO_DISPONIBLE', resultado.motivo);
    }
    return { status: 200, body: { ok: resultado.ok, motivo: resultado.motivo ?? undefined } };
  }));

  // feature 039 (issue #39) — Memoria del reloj. El proceso web nunca habla con el reloj: delega en
  // el servicio de fichadas por el control local (Principio III).
  router.add('GET', '/api/configuracion/reloj/memoria', exigirRol(ctx, 'configurador', async () => {
    const r = await ctx.consultarReloj.contarMemoria();
    if (!r.disponible) throw new ApiError(502, 'SERVICIO_FICHADAS_NO_DISPONIBLE', r.motivo);
    if (!r.ok) throw new ApiError(502, 'ERROR_CONSULTANDO_RELOJ', r.motivo);
    if (r.omitido) throw new ApiError(409, 'RELOJ_OCUPADO', 'Hay una consulta en curso; probá de nuevo en unos segundos');
    return { status: 200, body: { fichadasEnMemoria: r.pendientes } };
  }));

  router.add('POST', '/api/configuracion/reloj/limpiar-memoria', exigirRol(ctx, 'configurador', async () => {
    const r = await ctx.consultarReloj.limpiarMemoria();
    if (!r.disponible) throw new ApiError(502, 'SERVICIO_FICHADAS_NO_DISPONIBLE', r.motivo);
    if (!r.ok) throw new ApiError(502, 'ERROR_LIMPIANDO_RELOJ', r.motivo);
    return { status: 200, body: { fichadasDescargadas: r.fichadasDescargadas, borrado: r.borrado } };
  }));

  // --- Motivos de ausencia (documento `motivos-ausencia`) ------------------

  const leerMotivos = () => leer(ctx, 'motivos-ausencia', parseMotivosAusenciaConfig);
  const guardarMotivos = (opciones) => editarYGuardar(ctx, {
    clave: 'motivos-ausencia', serializar: serializarMotivosAusenciaConfig, ...opciones,
  });

  router.add('GET', '/api/configuracion/motivos-ausencia', exigirRol(ctx, 'configurador', async () => {
    const { config, token } = await leerMotivos();
    return { status: 200, body: { motivos: [...config.motivos.values()], token } };
  }));

  router.add('POST', '/api/configuracion/motivos-ausencia', exigirRol(ctx, 'configurador', async ({ body, query, req }) => {
    const { id, etiqueta, tipoPago, activo } = body ?? {};
    if (typeof id !== 'string' || id.trim() === '') {
      throw new ApiError(400, 'CONFIGURACION_INVALIDA', 'El motivo requiere un "id" no vacío');
    }
    const { config } = await leerMotivos();
    if (config.motivos.has(id)) {
      throw new ApiError(400, 'MOTIVO_DUPLICADO', `ya existe un motivo con id "${id}"`);
    }
    const { actualizado, token } = await guardarMotivos({
      config, query, req, editar: (c) => agregarMotivo(c, { id, etiqueta, tipoPago, activo }),
    });
    return { status: 201, body: { ...actualizado.motivos.get(id), token } };
  }));

  router.add('PUT', '/api/configuracion/motivos-ausencia/:id', exigirRol(ctx, 'configurador', async ({ params, body, query, req }) => {
    const { config } = await leerMotivos();
    if (!config.motivos.has(params.id)) {
      throw new ApiError(404, 'MOTIVO_NO_ENCONTRADO', `no existe un motivo con id "${params.id}"`);
    }
    const { actualizado, token } = await guardarMotivos({
      config, query, req, editar: (c) => editarMotivo(c, params.id, body ?? {}),
    });
    return { status: 200, body: { ...actualizado.motivos.get(params.id), token } };
  }));

  // --- Categorías, modalidades y esquema semanal (documento `categorias`) --

  const leerCategorias = () => leer(ctx, 'categorias', parseCategoriasConfig);
  const guardarCategorias = (opciones) => editarYGuardar(ctx, {
    clave: 'categorias', serializar: serializarCategoriasConfig, ...opciones,
  });

  router.add('GET', '/api/configuracion/categorias', exigirRol(ctx, 'configurador', async () => {
    const { config, token } = await leerCategorias();
    return { status: 200, body: { ...serializarCategoriasConfig(config), token } };
  }));

  router.add('PUT', '/api/configuracion/categorias/esquema-semanal', exigirRol(ctx, 'configurador', async ({ body, query, req }) => {
    const { config } = await leerCategorias();
    const { actualizado, token } = await guardarCategorias({
      config, query, req, editar: (c) => editarEsquemaSemanal(c, body?.dias),
    });
    return { status: 200, body: { esquemaSemanal: serializarCategoriasConfig(actualizado).esquemaSemanal, token } };
  }));

  router.add('POST', '/api/configuracion/categorias/modalidades', exigirRol(ctx, 'configurador', async ({ body, query, req }) => {
    const { nombre, ...datos } = body ?? {};
    if (typeof nombre !== 'string' || nombre.trim() === '') {
      throw new ApiError(400, 'CONFIGURACION_INVALIDA', 'La modalidad requiere un "nombre" no vacío');
    }
    const { config } = await leerCategorias();
    const { actualizado, token } = await guardarCategorias({
      config, query, req, editar: (c) => agregarModalidad(c, nombre, datos),
    });
    return { status: 201, body: { ...serializarCategoriasConfig(actualizado).modalidades[nombre], token } };
  }));

  router.add('PUT', '/api/configuracion/categorias/modalidades/:nombre', exigirRol(ctx, 'configurador', async ({ params, body, query, req }) => {
    const { config } = await leerCategorias();
    if (!config.modalidades.has(params.nombre)) {
      throw new ApiError(404, 'MODALIDAD_NO_ENCONTRADA', `no existe una modalidad "${params.nombre}"`);
    }
    const { actualizado, token } = await guardarCategorias({
      config, query, req, editar: (c) => editarModalidad(c, params.nombre, body ?? {}),
    });
    return { status: 200, body: { ...serializarCategoriasConfig(actualizado).modalidades[params.nombre], token } };
  }));

  router.add('DELETE', '/api/configuracion/categorias/modalidades/:nombre', exigirRol(ctx, 'configurador', async ({ params, query, req }) => {
    const { config } = await leerCategorias();
    if (!config.modalidades.has(params.nombre)) {
      throw new ApiError(404, 'MODALIDAD_NO_ENCONTRADA', `no existe una modalidad "${params.nombre}"`);
    }
    const { token } = await guardarCategorias({
      config,
      query,
      req,
      editar: (c) => eliminarModalidad(c, params.nombre),
      errorAMapear: (err) => {
        if (err.categoriasEnUso) throw new ApiError(409, 'MODALIDAD_EN_USO', err.message);
      },
    });
    return { status: 200, body: { eliminada: true, token } };
  }));

  router.add('POST', '/api/configuracion/categorias/categorias', exigirRol(ctx, 'configurador', async ({ body, query, req }) => {
    const { codigo, modalidad } = body ?? {};
    if (typeof codigo !== 'string' || codigo.trim() === '') {
      throw new ApiError(400, 'CONFIGURACION_INVALIDA', 'La categoría requiere un "codigo" no vacío');
    }
    if (typeof modalidad !== 'string' || modalidad.trim() === '') {
      throw new ApiError(400, 'CONFIGURACION_INVALIDA', 'La categoría requiere una "modalidad"');
    }
    const { config } = await leerCategorias();
    if (config.categorias.has(codigo)) {
      throw new ApiError(400, 'CATEGORIA_DUPLICADA', `ya existe una categoría "${codigo}"`);
    }
    if (!config.modalidades.has(modalidad)) {
      throw new ApiError(400, 'MODALIDAD_INEXISTENTE', `la modalidad "${modalidad}" no existe`);
    }
    const { actualizado, token } = await guardarCategorias({
      config, query, req, editar: (c) => agregarCategoria(c, codigo, modalidad),
    });
    return { status: 201, body: { ...serializarCategoriasConfig(actualizado).categorias[codigo], token } };
  }));

  router.add('PUT', '/api/configuracion/categorias/categorias/:codigo', exigirRol(ctx, 'configurador', async ({ params, body, query, req }) => {
    const { modalidad } = body ?? {};
    const { config } = await leerCategorias();
    if (!config.categorias.has(params.codigo)) {
      throw new ApiError(404, 'CATEGORIA_NO_ENCONTRADA', `no existe una categoría "${params.codigo}"`);
    }
    if (typeof modalidad !== 'string' || !config.modalidades.has(modalidad)) {
      throw new ApiError(400, 'MODALIDAD_INEXISTENTE', `la modalidad "${modalidad}" no existe`);
    }
    const { actualizado, token } = await guardarCategorias({
      config, query, req, editar: (c) => editarCategoriaModalidad(c, params.codigo, modalidad),
    });
    return { status: 200, body: { ...serializarCategoriasConfig(actualizado).categorias[params.codigo], token } };
  }));
}
