import { readFileSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createServer } from 'node:http';
import { crearApp } from '../../src/web/server.js';
import { crearPersistencia } from '../../src/db/fabrica-persistencia.js';
import { parametrosDesdeVariables } from '../../src/config/parametros-servicio.js';

// feature 044 (US6) — Base de pruebas para los tests que levantan la web o usan la persistencia.
// Desde la US6 la aplicación solo usa Oracle: estos tests corren contra un esquema EXCLUSIVO de
// pruebas (p. ej. DB_EMPLEADOS_PRUEBAS, ver db/README.md) y se saltean sin base (CI).
//
//   node --env-file=.env.db-pruebas --test --test-concurrency=1     (npm run test:db)
//
// Cada archivo de test llama a `prepararBase()` en su `before`: VACÍA todas las tablas TM_* y siembra
// la configuración (la de config/*.example.json + roles permisivos). Por eso los archivos corren de a
// uno (--test-concurrency=1) y por eso hay una guarda: el usuario conectado debe llamarse *PRUEBA*.

export const hayBasePruebas = process.env.DB_EMPLEADOS_PRUEBAS === '1' && Boolean(process.env.DB_EMPLEADOS_CONNECT_STRING);
export const omitirSinBase = hayBasePruebas
  ? false
  : 'requiere la base de pruebas: DB_EMPLEADOS_PRUEBAS=1 y DB_EMPLEADOS_* de un esquema *PRUEBA* (npm run test:db)';

const RAIZ = join(import.meta.dirname, '..', '..');
const ejemplo = (nombre) => JSON.parse(readFileSync(join(RAIZ, 'config', `${nombre}.example.json`), 'utf8'));

// Configuración por defecto de las pruebas: la versionada (config/*.example.json) y roles permisivos
// (todo el que no se identifica es configurador), salvo en los tests de control de acceso.
export function configuracionDePrueba() {
  return {
    categorias: ejemplo('categorias'),
    'motivos-ausencia': ejemplo('motivos-ausencia'),
    vacaciones: ejemplo('vacaciones'),
    roles: { rolPorDefecto: 'configurador', mapeo: {} },
  };
}

export const ROLES_RESTRICTIVOS = Object.freeze({
  rolPorDefecto: 'lector',
  mapeo: { RRHH_LECTOR: 'lector', RRHH_EDITOR: 'editor', RRHH_ADMIN: 'configurador' },
});

// Orden de borrado: hijas antes que padres (TM_PADRON tiene FK a TM_PADRON_PERIODO).
const TABLAS = [
  'TM_PADRON', 'TM_PADRON_PERIODO', 'TM_CORRECCIONES', 'TM_PAUSAS', 'TM_JUSTIFICACIONES', 'TM_INFORMES_CIERRE',
  'TM_FICHADAS', 'TM_PERIODOS', 'TM_VACACIONES_ASIGNACIONES', 'TM_VACACIONES_LEGAJO', 'TM_CONFIGURACION',
  'TM_MIGRACION_ARCHIVOS',
];

let persistencia = null;
let guardaVerificada = false;
const directoriosDeLog = [];

/** Persistencia de la base de pruebas (una por proceso de test), para sembrar y verificar datos. */
export function persistenciaPruebas() {
  if (!hayBasePruebas) throw new Error(omitirSinBase);
  persistencia ??= crearPersistencia({ env: process.env });
  return persistencia;
}

async function verificarGuarda(pool) {
  if (guardaVerificada) return;
  const usuario = await pool.ejecutar(async (conn) => (await conn.execute('SELECT USER FROM dual')).rows[0][0]);
  if (!/PRUEBA/i.test(usuario)) {
    throw new Error(`base de pruebas: el usuario "${usuario}" no es un esquema de pruebas (*PRUEBA*); no se vacía`);
  }
  guardaVerificada = true;
}

/** Guarda (o reemplaza) los documentos de configuración. */
export async function sembrarConfiguracion(docs) {
  const { pool } = persistenciaPruebas();
  await pool.ejecutar(async (conn) => {
    for (const [clave, valor] of Object.entries(docs)) {
      // eslint-disable-next-line no-await-in-loop
      await conn.execute('DELETE FROM tm_configuracion WHERE clave = :c', { c: clave });
      // eslint-disable-next-line no-await-in-loop
      await conn.execute(
        'INSERT INTO tm_configuracion (clave, valor, actualizado_por) VALUES (:c, :v, :u)',
        { c: clave, v: JSON.stringify(valor), u: 'pruebas' },
      );
    }
  });
}

// Compatibilidad con los tests escritos para el modo archivo: las variables que antes apuntaban a
// archivos de configuración (o fijaban parámetros) se traducen a documentos de TM_CONFIGURACION.
// Un archivo de roles inexistente o ilegible equivale a configuración vacía (todo → rol por defecto),
// igual que el loadRolesConfig de antes.
const leerJsonOVacio = (ruta) => {
  try {
    return JSON.parse(readFileSync(ruta, 'utf8'));
  } catch {
    return {};
  }
};
export function configuracionDesdeEnvLegado(env = {}) {
  const docs = {};
  if (env.ACL_ROLES_CONFIG) docs.roles = leerJsonOVacio(env.ACL_ROLES_CONFIG);
  if (env.PRESENTISMO_CATEGORIAS_CONFIG) docs.categorias = JSON.parse(readFileSync(env.PRESENTISMO_CATEGORIAS_CONFIG, 'utf8'));
  if (env.PRESENTISMO_MOTIVOS_AUSENCIA_CONFIG) docs['motivos-ausencia'] = JSON.parse(readFileSync(env.PRESENTISMO_MOTIVOS_AUSENCIA_CONFIG, 'utf8'));
  if (env.PRESENTISMO_VACACIONES_CONFIG) docs.vacaciones = JSON.parse(readFileSync(env.PRESENTISMO_VACACIONES_CONFIG, 'utf8'));
  if (env.CONFIGURACION_ENV_PATH) {
    const variables = {};
    for (const linea of readFileSync(env.CONFIGURACION_ENV_PATH, 'utf8').split(/\r?\n/)) {
      const m = /^([A-Za-z_][A-Za-z0-9_]*)=(.*)$/.exec(linea);
      if (m) variables[m[1]] = m[2].trim();
    }
    docs.servicio = parametrosDesdeVariables(variables);
  }
  if (env.PRESENTISMO_RESUMEN_PERIODO) {
    docs.servicio = { ...(docs.servicio ?? {}), resumenPeriodo: String(env.PRESENTISMO_RESUMEN_PERIODO).toUpperCase() };
  }
  return docs;
}

/**
 * Deja la base de pruebas vacía y con configuración. `configuracion` reemplaza documentos de la
 * configuración por defecto (p. ej. `{ roles: ROLES_RESTRICTIVOS }` o `{ servicio: {...} }`).
 * Devuelve la persistencia para sembrar datos (repo, padron, fichadasWriter, vacacionesRepo).
 */
export async function prepararBase({ configuracion = {} } = {}) {
  const p = persistenciaPruebas();
  await verificarGuarda(p.pool);
  await p.pool.ejecutar(async (conn) => {
    for (const t of TABLAS) {
      // eslint-disable-next-line no-await-in-loop
      await conn.execute(`DELETE FROM ${t}`);
    }
  });
  await sembrarConfiguracion({ ...configuracionDePrueba(), ...configuracion });
  return p;
}

/**
 * Snapshot del padrón de un período con la forma de los archivos de antes (`categoria`), para no
 * reescribir los datos de cada test: `[{ legajo, categoria, nombre, fechaIngreso? }]`.
 */
export async function sembrarPadron(periodo, empleados, { vista = null } = {}) {
  return persistenciaPruebas().padron.guardarSnapshot({
    periodo,
    vista,
    empleados: empleados.map((e) => ({
      legajo: e.legajo,
      codigoCategoria: e.codigoCategoria ?? e.categoria ?? null,
      nombre: e.nombre ?? null,
      fechaIngreso: e.fechaIngreso ?? null,
    })),
  });
}

/** Fichadas de un período (con la forma de las del reloj: legajo, fecha, hora, metodo, rawHex). */
export async function sembrarFichadas(periodo, fichadas) {
  return persistenciaPruebas().fichadasWriter.registrarPeriodo({ periodo, fichadas });
}

/** Saldo de vacaciones de un legajo (alta directa, sin token). */
export async function sembrarVacacionesLegajo(legajo, datos) {
  const { pool } = persistenciaPruebas();
  await pool.ejecutar((conn) => conn.execute(
    'INSERT INTO tm_vacaciones_legajo (legajo, saldo, ultimo_incremento_aplicado, movimientos) VALUES (:l, :s, :u, :m)',
    { l: Number(legajo), s: datos.saldo, u: datos.ultimoIncrementoAplicado ?? null, m: JSON.stringify(datos.movimientos ?? []) },
  ));
}

/** Entorno de la app de pruebas: el del proceso (DB_EMPLEADOS_* de pruebas) + un directorio de logs propio. */
export function envPruebas(extra = {}) {
  const logDir = mkdtempSync(join(tmpdir(), 'pruebas-log-'));
  directoriosDeLog.push(logDir);
  return { ...process.env, PRESENTISMO_LOG_DIR: logDir, ...extra };
}

/**
 * Levanta la web (crearApp) sobre la base de pruebas en un puerto libre.
 * @returns {Promise<{ base: string, app: Function, logDir: string, cerrar: () => Promise<void> }>}
 */
export async function levantarApp(envExtra = {}) {
  const env = envPruebas(envExtra);
  const app = crearApp({ env });
  const server = createServer((req, res) => app(req, res).catch((e) => {
    if (!res.headersSent) res.writeHead(500);
    res.end(String(e));
  }));
  await new Promise((r) => { server.listen(0, '127.0.0.1', r); });
  return {
    base: `http://127.0.0.1:${server.address().port}`,
    app,
    logDir: env.PRESENTISMO_LOG_DIR,
    async cerrar() {
      server.closeAllConnections(); // keep-alive de fetch: si no, close() espera
      await new Promise((r) => { server.close(r); });
      await app.cerrar();
    },
  };
}

/** Cierre al final de cada archivo de test (si no, el pool mantiene vivo el proceso). */
export async function cerrarBasePruebas() {
  await persistencia?.cerrar();
  persistencia = null;
  for (const d of directoriosDeLog.splice(0)) rmSync(d, { recursive: true, force: true });
}
