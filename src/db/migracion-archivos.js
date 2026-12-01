import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { join, sep } from 'node:path';
import { llamarPackage } from './llamar-package.js';
import { BaseNoDisponibleError, TokenRequeridoError, ConflictoConcurrenciaError } from './errores.js';
import { parsearDocumento } from '../config/config-store-comun.js';
import { parametrosDesdeVariables } from '../config/parametros-servicio.js';

// feature 044 (US2, research.md R12) — Migración ÚNICA de los archivos JSON a DB_EMPLEADOS.
// Es el único módulo que lee el formato de archivos legado (además de los adaptadores de archivo,
// que se retiran en US6). NUNCA escribe ni borra archivos (FR-012).
//
// Reglas (idempotente por clave natural, nunca pisa lo que ya está en la base):
//   - Período (carpeta P<AAAAMM>): si ya existe en la base se salta entero; si no, se importa TODO
//     (calendario, correcciones, pausas, justificaciones, informe, padrón, fichadas) en una sola
//     transacción (PKG_MIGRACION.importar_periodo, con SAVEPOINT). Interrumpida → vuelve atrás y
//     se completa al re-ejecutar. Un archivo ilegible del período → el período se informa y NO se
//     importa nada de él (no queda a medias).
//   - Fichadas de un período que ya existía: solo las que tienen rawHex, por PKG_FICHADAS.registrar
//     (deduplica): así una corrida interrumpida entre períodos no pierde ni duplica.
//   - Vacaciones (legajo y asignación) y configuración: insert-si-no-existe.
// Informe por tipo: archivos | importados | yaExistian | omitidos | base.

export const TIPOS = Object.freeze([
  'periodos', 'correcciones', 'pausas', 'justificaciones', 'informes', 'padrones', 'empleadosPadron',
  'fichadas', 'vacacionesLegajos', 'vacacionesAsignaciones', 'configuracion',
]);

const ARCHIVOS_PERIODO = Object.freeze({
  calendario: 'calendario.json',
  padron: 'padron.json',
  fichadas: 'fichadas.json',
  informe: 'informe-cierre.json',
});

const CONFIG = Object.freeze({
  categorias: 'categorias.json',
  'motivos-ausencia': 'motivos-ausencia.json',
  vacaciones: 'vacaciones.json',
  roles: 'roles.json',
});

const ES_RESPALDO = /\.bak(-|\.|$)|\.tmp(-|$)/;

// --- Lectura ---------------------------------------------------------------------------------

// Variables `CLAVE=valor` de un `.env` (última aparición gana, como Node con --env-file). Sin
// comillas ni expansión: es el formato que escribía la página Configuración antes de la 044.
function leerVariablesEnv(ruta) {
  const variables = {};
  for (const linea of readFileSync(ruta, 'utf8').split(/\r?\n/)) {
    const m = /^([A-Za-z_][A-Za-z0-9_]*)=(.*)$/.exec(linea);
    if (m) variables[m[1]] = m[2].trim();
  }
  return variables;
}

function leerJson(ruta) {
  return JSON.parse(readFileSync(ruta, 'utf8'));
}

/** Ruta de la carpeta de un período en el layout de archivos legado (`<data>/P<AAAAMM>`). */
export function rutaCarpetaPeriodoLegada(dataDir, periodo) {
  return join(dataDir, `P${periodo}`);
}

function leerPeriodo(dataDir, periodo) {
  const carpeta = rutaCarpetaPeriodoLegada(dataDir, periodo);
  const estado = { calendario: null, correcciones: [], pausas: [], justificaciones: [], informe: null, padron: null, fichadas: [] };
  const errores = [];
  const ignorados = [];
  for (const nombre of readdirSync(carpeta)) {
    const ruta = join(carpeta, nombre);
    const tipo = Object.entries(ARCHIVOS_PERIODO).find(([, n]) => n === nombre)?.[0];
    if (!tipo) {
      ignorados.push({ archivo: ruta, motivo: ES_RESPALDO.test(nombre) ? 'respaldo' : 'no reconocido' });
      continue;
    }
    let contenido;
    try {
      contenido = leerJson(ruta);
    } catch (err) {
      errores.push({ archivo: ruta, motivo: `ilegible: ${err.message}` });
      continue;
    }
    if (tipo === 'calendario') {
      estado.calendario = contenido.calendario ?? null;
      estado.correcciones = contenido.correcciones ?? [];
      estado.pausas = contenido.pausas ?? [];
      estado.justificaciones = contenido.justificaciones ?? [];
    } else if (tipo === 'padron') {
      estado.padron = { generadoEn: contenido.generadoEn ?? null, vista: contenido.vista ?? null, empleados: contenido.empleados ?? [] };
    } else if (tipo === 'fichadas') {
      estado.fichadas = contenido.fichadas ?? [];
    } else {
      estado.informe = contenido;
    }
  }
  return { periodo, carpeta, estado, errores, ignorados };
}

/**
 * Lee todo el origen. Nunca lanza por un archivo defectuoso: lo lista en `errores` y sigue.
 * @returns {{ periodos, vacaciones, configuracion, errores, ignorados, origen }}
 */
export function leerOrigen({ dataDir, configDir, envFile = null }) {
  const errores = [];
  const ignorados = [];
  const periodos = [];
  let vacaciones = null;

  if (!existsSync(dataDir)) throw new Error(`No existe el directorio de datos "${dataDir}"`);
  for (const nombre of readdirSync(dataDir).sort()) {
    const ruta = join(dataDir, nombre);
    const m = /^P(\d{6})$/.exec(nombre);
    if (m && statSync(ruta).isDirectory()) {
      const p = leerPeriodo(dataDir, m[1]);
      errores.push(...p.errores);
      ignorados.push(...p.ignorados);
      periodos.push(p);
    } else if (nombre === 'vacaciones.json') {
      try {
        const v = leerJson(ruta);
        vacaciones = { legajos: v.legajos ?? {}, asignaciones: v.asignaciones ?? [] };
      } catch (err) {
        errores.push({ archivo: ruta, motivo: `ilegible: ${err.message}` });
      }
    } else {
      ignorados.push({ archivo: ruta, motivo: ES_RESPALDO.test(nombre) ? 'respaldo' : 'no reconocido' });
    }
  }

  const configuracion = {};
  for (const [clave, nombre] of Object.entries(CONFIG)) {
    const ruta = join(configDir, nombre);
    if (!existsSync(ruta)) continue;
    try {
      const valor = leerJson(ruta);
      parsearDocumento(clave, valor); // los mismos validadores de la aplicación
      configuracion[clave] = valor;
    } catch (err) {
      errores.push({ archivo: ruta, motivo: `configuración inválida: ${err.message}` });
    }
  }
  if (envFile && existsSync(envFile)) {
    configuracion.servicio = parametrosDesdeVariables(leerVariablesEnv(envFile));
  }

  return { periodos, vacaciones, configuracion, errores, ignorados, origen: { dataDir, configDir, envFile } };
}

// --- Conteos -----------------------------------------------------------------------------------

const vacio = () => Object.fromEntries(TIPOS.map((t) => [t, 0]));

function conteosDePeriodo(estado) {
  return {
    periodos: estado.calendario ? 1 : 0,
    correcciones: estado.correcciones.length,
    pausas: estado.pausas.length,
    justificaciones: estado.justificaciones.length,
    informes: estado.informe ? Object.keys(estado.informe).length : 0,
    padrones: estado.padron ? 1 : 0,
    empleadosPadron: estado.padron?.empleados.length ?? 0,
  };
}

/** Cantidad por tipo en los archivos (las fichadas con rawHex repetido cuentan una vez, como en la base). */
export function contarArchivos(origen) {
  const c = vacio();
  const rawVistos = new Set();
  for (const { estado } of origen.periodos) {
    for (const [t, n] of Object.entries(conteosDePeriodo(estado))) c[t] += n;
    for (const f of estado.fichadas) {
      if (f.rawHex == null) c.fichadas += 1;
      else if (!rawVistos.has(f.rawHex)) {
        rawVistos.add(f.rawHex);
        c.fichadas += 1;
      }
    }
  }
  c.vacacionesLegajos = origen.vacaciones ? Object.keys(origen.vacaciones.legajos).length : 0;
  c.vacacionesAsignaciones = origen.vacaciones?.asignaciones.length ?? 0;
  c.configuracion = Object.keys(origen.configuracion).length;
  return c;
}

/**
 * Compara archivos vs. base por tipo. `faltan` (base < archivos) es una diferencia real; `sobran`
 * (base > archivos) puede ser legítimo (datos cargados en la base después del corte) y es aviso.
 */
export function compararConteos(archivos, base) {
  return TIPOS.map((tipo) => {
    const a = archivos[tipo] ?? 0;
    const b = base[tipo] ?? 0;
    return { tipo, archivos: a, base: b, estado: b < a ? 'faltan' : b > a ? 'sobran' : 'ok' };
  });
}

// --- Base ------------------------------------------------------------------------------------

function llamador(pool) {
  return (llamada) => pool.ejecutar((conn, driver) => llamarPackage(conn, driver, llamada));
}

export async function contarBase(pool) {
  const { p_resultado: texto } = await llamador(pool)({ procedimiento: 'PKG_MIGRACION.contar', salidas: { p_resultado: 'clob' } });
  return { ...vacio(), ...JSON.parse(texto) };
}

async function periodosEnBase(llamar) {
  const { p_resultado: texto } = await llamar({ procedimiento: 'PKG_PRESENTISMO.listar_periodos', salidas: { p_resultado: 'clob' } });
  return new Set(texto ? JSON.parse(texto) : []);
}

// --- Migración ---------------------------------------------------------------------------------

function nuevaFila() {
  return { archivos: 0, importados: 0, yaExistian: 0, omitidos: 0, base: 0 };
}

/**
 * Corre la migración (o el ensayo, que solo lee la base) y devuelve el informe.
 * Un error de conexión (BaseNoDisponibleError) corta la corrida: lo ya confirmado queda y la
 * próxima corrida sigue desde ahí. Cualquier otro error se informa por archivo/registro y sigue.
 */
export async function migrar({ pool, origen, aplicar = false, registrarCorrida = true }) {
  const llamar = llamador(pool);
  const filas = Object.fromEntries(TIPOS.map((t) => [t, nuevaFila()]));
  const errores = [...origen.errores];
  const archivos = contarArchivos(origen);
  for (const t of TIPOS) filas[t].archivos = archivos[t];
  const sumar = (columna, conteos) => {
    for (const [t, n] of Object.entries(conteos)) filas[t][columna] += n;
  };

  const existentes = await periodosEnBase(llamar);

  // Períodos.
  for (const { periodo, estado, carpeta } of origen.periodos) {
    const conteos = conteosDePeriodo(estado);
    const conErrores = origen.errores.some((e) => e.archivo.startsWith(`${carpeta}${sep}`));
    if (conErrores) {
      sumar('omitidos', conteos);
      filas.fichadas.omitidos += estado.fichadas.length;
      continue;
    }
    const existia = estado.calendario ? existentes.has(periodo) : false;
    if (!aplicar) {
      sumar(existia ? 'yaExistian' : 'importados', conteos);
      filas.fichadas[existia ? 'yaExistian' : 'importados'] += estado.fichadas.length;
      continue;
    }
    try {
      // eslint-disable-next-line no-await-in-loop
      const { p_resultado: texto } = await llamar({
        procedimiento: 'PKG_MIGRACION.importar_periodo',
        entradas: { p_periodo: periodo, p_estado: { clob: JSON.stringify(estado) } },
        salidas: { p_resultado: 'clob' },
      });
      const r = JSON.parse(texto);
      if (r.existia) {
        sumar('yaExistian', conteos);
        const conRaw = estado.fichadas.filter((f) => f.rawHex != null);
        filas.fichadas.yaExistian += estado.fichadas.length - conRaw.length;
        if (conRaw.length > 0) {
          // eslint-disable-next-line no-await-in-loop
          const { p_resultado: reg } = await llamar({
            procedimiento: 'PKG_FICHADAS.registrar',
            entradas: { p_fichadas: { clob: JSON.stringify(conRaw.map((f) => ({ ...f, periodo }))) }, p_periodo: periodo },
            salidas: { p_resultado: 'clob' },
          });
          const { agregadas, duplicadas } = JSON.parse(reg);
          filas.fichadas.importados += agregadas;
          filas.fichadas.yaExistian += duplicadas;
        }
      } else {
        sumar('importados', {
          periodos: r.calendario, correcciones: r.correcciones, pausas: r.pausas, justificaciones: r.justificaciones,
          informes: r.informes, padrones: estado.padron ? 1 : 0, empleadosPadron: r.padron,
        });
        filas.fichadas.importados += r.fichadas;
        filas.fichadas.yaExistian += estado.fichadas.length - r.fichadas; // rawHex repetidos
      }
    } catch (err) {
      if (err instanceof BaseNoDisponibleError) throw err;
      errores.push({ archivo: carpeta, motivo: `no se importó el período ${periodo}: ${err.message}` });
      sumar('omitidos', conteos);
      filas.fichadas.omitidos += estado.fichadas.length;
    }
  }

  // Vacaciones.
  if (origen.vacaciones) {
    for (const [legajo, datos] of Object.entries(origen.vacaciones.legajos)) {
      try {
        // eslint-disable-next-line no-await-in-loop
        const { p_encontrado: existe } = await llamar({
          procedimiento: 'PKG_VACACIONES.cargar_legajo',
          entradas: { p_legajo: Number(legajo) },
          salidas: { p_resultado: 'clob', p_encontrado: 'boolean' },
        });
        if (existe) {
          filas.vacacionesLegajos.yaExistian += 1;
          continue;
        }
        if (aplicar) {
          // eslint-disable-next-line no-await-in-loop
          await llamar({
            procedimiento: 'PKG_VACACIONES.guardar_legajo',
            entradas: {
              p_legajo: Number(legajo),
              p_datos: { clob: JSON.stringify({ saldo: datos.saldo, ultimoIncrementoAplicado: datos.ultimoIncrementoAplicado ?? null, movimientos: datos.movimientos ?? [] }) },
              p_esperado_token: null,
            },
            salidas: { p_resultado: 'clob', p_conflicto: 'boolean' },
          });
        }
        filas.vacacionesLegajos.importados += 1;
      } catch (err) {
        if (err instanceof BaseNoDisponibleError) throw err;
        if (err instanceof TokenRequeridoError || err instanceof ConflictoConcurrenciaError) {
          filas.vacacionesLegajos.yaExistian += 1;
        } else {
          errores.push({ archivo: 'vacaciones.json', motivo: `legajo ${legajo}: ${err.message}` });
          filas.vacacionesLegajos.omitidos += 1;
        }
      }
    }
    for (const asignacion of origen.vacaciones.asignaciones) {
      try {
        // eslint-disable-next-line no-await-in-loop
        const { p_encontrado: existe } = await llamar({
          procedimiento: 'PKG_VACACIONES.cargar_asignacion',
          entradas: { p_id: asignacion.id },
          salidas: { p_resultado: 'clob', p_encontrado: 'boolean' },
        });
        if (existe) {
          filas.vacacionesAsignaciones.yaExistian += 1;
          continue;
        }
        if (aplicar) {
          // eslint-disable-next-line no-await-in-loop
          await llamar({ procedimiento: 'PKG_VACACIONES.guardar_asignacion', entradas: { p_asignacion: { clob: JSON.stringify(asignacion) } } });
        }
        filas.vacacionesAsignaciones.importados += 1;
      } catch (err) {
        if (err instanceof BaseNoDisponibleError) throw err;
        errores.push({ archivo: 'vacaciones.json', motivo: `asignación ${asignacion.id}: ${err.message}` });
        filas.vacacionesAsignaciones.omitidos += 1;
      }
    }
  }

  // Configuración y parámetros del servicio.
  for (const [clave, valor] of Object.entries(origen.configuracion)) {
    try {
      // eslint-disable-next-line no-await-in-loop
      const { p_encontrado: existe } = await llamar({
        procedimiento: 'PKG_CONFIGURACION.obtener',
        entradas: { p_clave: clave },
        salidas: { p_resultado: 'clob', p_encontrado: 'boolean' },
      });
      if (existe) {
        filas.configuracion.yaExistian += 1;
        continue;
      }
      if (aplicar) {
        // eslint-disable-next-line no-await-in-loop
        await llamar({
          procedimiento: 'PKG_CONFIGURACION.guardar',
          entradas: { p_clave: clave, p_valor: { clob: JSON.stringify(valor) }, p_esperado_token: null, p_usuario: 'migracion-archivos' },
          salidas: { p_resultado: 'clob', p_conflicto: 'boolean' },
        });
      }
      filas.configuracion.importados += 1;
    } catch (err) {
      if (err instanceof BaseNoDisponibleError) throw err;
      if (err instanceof TokenRequeridoError) {
        filas.configuracion.yaExistian += 1;
      } else {
        errores.push({ archivo: clave, motivo: `configuración: ${err.message}` });
        filas.configuracion.omitidos += 1;
      }
    }
  }

  const base = await contarBase(pool);
  for (const t of TIPOS) filas[t].base = base[t];

  const informe = {
    modo: aplicar ? 'aplicar' : 'ensayo',
    tipos: filas,
    diferencias: compararConteos(archivos, base).filter((d) => d.estado !== 'ok'),
    errores,
    ignorados: origen.ignorados,
  };

  if (registrarCorrida) {
    await llamar({
      procedimiento: 'PKG_MIGRACION.registrar_corrida',
      entradas: {
        p_modo: informe.modo,
        p_origen: JSON.stringify(origen.origen),
        p_informe: { clob: JSON.stringify({ tipos: filas, errores: errores.length, ignorados: origen.ignorados.length }) },
      },
    });
  }
  return informe;
}

/** Informe en texto (tabla por tipo + errores + ignorados). */
export function formatearInforme(informe) {
  const lineas = [];
  const col = (s, n) => String(s).padStart(n);
  lineas.push(`Migración de archivos — modo ${informe.modo.toUpperCase()}${informe.modo === 'ensayo' ? ' (no se escribió nada)' : ''}`);
  lineas.push('');
  lineas.push(`${'tipo'.padEnd(24)}${col('archivos', 10)}${col('importados', 12)}${col('ya existían', 13)}${col('omitidos', 10)}${col('base', 8)}`);
  for (const [tipo, f] of Object.entries(informe.tipos)) {
    const marca = f.base < f.archivos && informe.modo === 'aplicar' ? '  ← faltan en la base' : '';
    lineas.push(`${tipo.padEnd(24)}${col(f.archivos, 10)}${col(f.importados, 12)}${col(f.yaExistian, 13)}${col(f.omitidos, 10)}${col(f.base, 8)}${marca}`);
  }
  if (informe.errores.length > 0) {
    lineas.push('', `Errores (${informe.errores.length}) — no se importaron, el resto siguió:`);
    for (const e of informe.errores) lineas.push(`  ✗ ${e.archivo}: ${e.motivo}`);
  }
  if (informe.ignorados.length > 0) {
    lineas.push('', `Ignorados (${informe.ignorados.length}):`);
    for (const i of informe.ignorados) lineas.push(`  · ${i.archivo} (${i.motivo})`);
  }
  return lineas.join('\n');
}
