// Equivalencia de resultados archivo ↔ Oracle (feature 044, US2, T090, SC-004).
//
//   npm run db:comparar-resultados [-- --data-dir ./data --config-dir ./config --hoy AAAA-MM-DD]
//
// Para CADA período de los archivos arma el mismo servicio de cálculo dos veces (adaptadores de
// archivo y de Oracle, cada uno con su propia configuración) y compara: calendario, correcciones,
// pausas, justificaciones, padrón del período, presentismo por empleado (plantilla), resumen del
// período e informe de cierre guardado; además saldo y asignaciones de vacaciones.
// Salida: las diferencias encontradas o "0 diferencias". Código 1 si hay diferencias. Solo lee.
import { resolve, join } from 'node:path';
import { parseArgs } from 'node:util';
import { pathToFileURL } from 'node:url';
import { readFileSync, existsSync } from 'node:fs';

const MAX_POR_COMPARACION = 5;

/** Diferencias entre dos valores JSON: lista de { ruta, archivo, oracle } (como mucho `max`). */
export function diferencias(a, b, { ruta = '$', max = MAX_POR_COMPARACION, salida = [] } = {}) {
  if (salida.length >= max) return salida;
  const esObj = (v) => v !== null && typeof v === 'object';
  if (Array.isArray(a) && Array.isArray(b)) {
    if (a.length !== b.length) salida.push({ ruta: `${ruta}.length`, archivo: a.length, oracle: b.length });
    for (let i = 0; i < Math.min(a.length, b.length) && salida.length < max; i += 1) {
      diferencias(a[i], b[i], { ruta: `${ruta}[${i}]`, max, salida });
    }
    return salida;
  }
  if (esObj(a) && esObj(b) && !Array.isArray(a) && !Array.isArray(b)) {
    const claves = new Set([...Object.keys(a), ...Object.keys(b)]);
    for (const k of [...claves].sort()) {
      if (salida.length >= max) break;
      diferencias(a[k], b[k], { ruta: `${ruta}.${k}`, max, salida });
    }
    return salida;
  }
  // `undefined` (clave ausente) y `null` se tratan igual: el JSON de la base no distingue.
  const norm = (v) => (v === undefined ? null : v);
  if (JSON.stringify(norm(a)) !== JSON.stringify(norm(b))) salida.push({ ruta, archivo: a, oracle: b });
  return salida;
}

// Los objetos de dominio pueden traer Map/Set (configuración); se comparan como JSON plano.
const plano = (v) => JSON.parse(JSON.stringify(v ?? null, (_, x) => (x instanceof Map ? Object.fromEntries(x) : x instanceof Set ? [...x] : x)));

async function crearLado({ modo, dataDir, configDir, env }) {
  const { crearPersistencia } = await import('../src/db/fabrica-persistencia.js');
  const { createCalcularPresentismoService } = await import('../src/presentismo/service/calcular-presentismo-service.js');
  const persistencia = crearPersistencia({ env: { ...env, PRESENTISMO_PERSISTENCIA: modo, PRESENTISMO_REPO_DIR: dataDir } });
  const configStore = persistencia.crearConfigStore({
    rutas: {
      categorias: join(configDir, 'categorias.json'),
      'motivos-ausencia': join(configDir, 'motivos-ausencia.json'),
      vacaciones: join(configDir, 'vacaciones.json'),
      roles: join(configDir, 'roles.json'),
      servicio: join(configDir, '..', '.env'),
    },
  });
  await configStore.refrescar();
  const logger = { evento() {} };
  const servicioDelPeriodo = (periodo) => createCalcularPresentismoService({
    repo: persistencia.repo,
    categoriasConfig: configStore.categoriasConfig,
    logger,
    fichadasProvider: persistencia.fichadasProvider,
    categoryProvider: persistencia.padron.categoryProviderDePeriodo(periodo),
    motivosAusenciaConfig: configStore.motivosAusenciaConfig,
    vacacionesRepo: persistencia.vacacionesRepo,
    vacacionesConfig: configStore.vacacionesConfig,
    activeEmployeesProvider: persistencia.activeEmployeesProvider,
  });
  return { persistencia, configStore, servicioDelPeriodo };
}

// Resultado de un cálculo, o el error (un cálculo que falla igual en ambos lados no es diferencia).
async function intentar(fn) {
  try {
    return plano(await fn());
  } catch (err) {
    return { error: err.message };
  }
}

async function compararTodo({ archivo, oracle, hoy, legajosVacaciones, print }) {
  const resultados = [];
  const comparar = async (que, fn) => {
    const [a, b] = await Promise.all([intentar(() => fn(archivo)), intentar(() => fn(oracle))]);
    const d = diferencias(a, b);
    // Un cálculo que falla igual en los dos lados no es diferencia, pero tampoco prueba nada: se avisa.
    const ambosConError = Boolean(a?.error && b?.error);
    resultados.push({ que, diferencias: d, ambosConError, vacio: JSON.stringify(a) === '[]' || a === null });
    if (ambosConError) print(`  ⚠ ${que}: falla igual en ambos lados (${a.error})`);
    if (d.length > 0) {
      print(`  ✗ ${que}`);
      for (const x of d) print(`      ${x.ruta}: archivo=${JSON.stringify(x.archivo)?.slice(0, 80)} oracle=${JSON.stringify(x.oracle)?.slice(0, 80)}`);
    }
    return d.length;
  };

  const periodos = await archivo.persistencia.repo.listarPeriodos();
  print(`Períodos en archivos: ${periodos.join(', ') || '(ninguno)'}`);
  for (const periodo of periodos) {
    const legajos = (await archivo.persistencia.padron.leerSnapshot(periodo)).map((e) => e.legajo);
    print(`— ${periodo} (${legajos.length} legajos)`);
    await comparar(`${periodo} calendario`, (l) => l.persistencia.repo.cargarCalendario(periodo));
    await comparar(`${periodo} correcciones`, (l) => l.persistencia.repo.listarCorrecciones(periodo));
    await comparar(`${periodo} pausas`, (l) => l.persistencia.repo.listarPausas(periodo));
    await comparar(`${periodo} justificaciones`, (l) => l.persistencia.repo.listarJustificaciones(periodo));
    await comparar(`${periodo} padrón`, (l) => l.persistencia.padron.leerSnapshot(periodo));
    await comparar(`${periodo} presentismo por empleado`, (l) => l.servicioDelPeriodo(periodo).calcularPlantilla(periodo, legajos));
    await comparar(`${periodo} resumen del período`, (l) => l.servicioDelPeriodo(periodo).calcularResumenPeriodo(periodo, legajos, hoy));
    await comparar(`${periodo} informe de cierre`, (l) => l.persistencia.repo.cargarInformeCierre(periodo));
  }
  print('— vacaciones');
  for (const legajo of legajosVacaciones) {
    await comparar(`vacaciones legajo ${legajo}`, (l) => l.persistencia.vacacionesRepo.cargarLegajo(legajo));
  }
  await comparar('vacaciones asignaciones', (l) => l.persistencia.vacacionesRepo.listarAsignaciones());
  print('— configuración');
  await comparar('categorías', (l) => ({ m: l.configStore.categoriasConfig.modalidades, c: l.configStore.categoriasConfig.categorias, e: [...l.configStore.categoriasConfig.esquemaSemanal] }));
  await comparar('motivos de ausencia activos', (l) => l.configStore.motivosAusenciaConfig.listarActivos());
  await comparar('vacaciones (config)', (l) => ({ i: l.configStore.vacacionesConfig.incrementoAnual, e: l.configStore.vacacionesConfig.escalaAntiguedad }));
  return resultados;
}

async function main() {
  const { values } = parseArgs({
    options: {
      'data-dir': { type: 'string', default: './data' },
      'config-dir': { type: 'string', default: './config' },
      hoy: { type: 'string' },
    },
    strict: true,
  });
  const { hoyLocal } = await import('../src/presentismo/domain/calendario-mes.js');
  const dataDir = resolve(values['data-dir']);
  const configDir = resolve(values['config-dir']);
  const hoy = values.hoy ?? hoyLocal();
  const vacacionesPath = join(dataDir, 'vacaciones.json');
  const legajosVacaciones = existsSync(vacacionesPath) ? Object.keys(JSON.parse(readFileSync(vacacionesPath, 'utf8')).legajos ?? {}).map(Number) : [];

  const archivo = await crearLado({ modo: 'archivo', dataDir, configDir, env: process.env });
  const oracle = await crearLado({ modo: 'oracle', dataDir, configDir, env: process.env });
  try {
    console.log(`Comparación archivo ↔ Oracle (hoy = ${hoy})\n`);
    const resultados = await compararTodo({ archivo, oracle, hoy, legajosVacaciones, print: console.log });
    const conDif = resultados.filter((r) => r.diferencias.length > 0);
    const conError = resultados.filter((r) => r.ambosConError).length;
    const vacias = resultados.filter((r) => r.vacio).length;
    console.log(`\n${resultados.length} comparaciones (${resultados.length - conError - vacias} con datos, ${vacias} vacías en ambos lados, ${conError} con el mismo error en ambos), ${conDif.length === 0 ? '0 diferencias ✓' : `${conDif.length} con diferencias ✗`}`);
    process.exitCode = conDif.length === 0 ? 0 : 1;
  } finally {
    await oracle.persistencia.cerrar();
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main().catch((err) => {
    console.error(err.message);
    process.exitCode = 1;
  });
}

export { compararTodo, crearLado };
