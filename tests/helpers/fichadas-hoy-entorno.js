import { generarCalendario, reclasificarDia, periodoSiguiente } from '../../src/presentismo/domain/calendario-mes.js';
import {
  prepararBase,
  levantarApp,
  sembrarPadron,
  sembrarFichadas,
  configuracionDesdeEnvLegado,
} from './base-pruebas.js';

// feature 010 — Entorno de pruebas de "Fichadas de hoy": servidor web real (crearApp) con el
// calendario del mes en curso, el padrón y las fichadas del período. Sin reloj real.
// feature 044 (US6): los datos van a la base de pruebas (tests/helpers/base-pruebas.js), que se
// vacía al crear cada entorno; sin base, los tests que lo usan se saltean (`omitirSinBase`).

export function mesActualPeriodo() {
  const n = new Date();
  return `${String(n.getFullYear()).padStart(4, '0')}${String(n.getMonth() + 1).padStart(2, '0')}`;
}

export function fechaDelMes(dd) {
  const p = mesActualPeriodo();
  return `${p.slice(0, 4)}-${p.slice(4, 6)}-${String(dd).padStart(2, '0')}`;
}

export function fechaDelMesSiguiente(dd) {
  const p = periodoSiguiente(mesActualPeriodo());
  return `${p.slice(0, 4)}-${p.slice(4, 6)}-${String(dd).padStart(2, '0')}`;
}

let rawSeq = 0;
export function fichadaCruda({ legajo, fecha, hora }) {
  rawSeq += 1;
  return {
    legajo,
    fecha,
    hora,
    metodo: 'huella',
    rawHex: String(rawSeq).padStart(4, '0').repeat(10), // única, 40 chars
  };
}

export async function crearEntornoFichadasHoy({
  padron = [],
  clasificaciones = {},
  fichadas = [],
  envExtra = {},
  incluirMesSiguiente = false,
} = {}) {
  const periodo = mesActualPeriodo();
  const persistencia = await prepararBase({ configuracion: configuracionDesdeEnvLegado(envExtra) });

  const periodoDeFecha = (f) => f.slice(0, 4) + f.slice(5, 7);
  let cal = generarCalendario(periodo, new Set([1, 2, 3, 4, 5]));
  for (const [fecha, clasificacion] of Object.entries(clasificaciones)) {
    if (periodoDeFecha(fecha) === periodo) cal = reclasificarDia(cal, fecha, clasificacion);
  }
  await persistencia.repo.guardarCalendario(cal);

  if (incluirMesSiguiente) {
    const periodoSig = periodoSiguiente(periodo);
    let calSig = generarCalendario(periodoSig, new Set([1, 2, 3, 4, 5]));
    for (const [fecha, clasificacion] of Object.entries(clasificaciones)) {
      if (periodoDeFecha(fecha) === periodoSig) calSig = reclasificarDia(calSig, fecha, clasificacion);
    }
    await persistencia.repo.guardarCalendario(calSig);
  }

  await sembrarPadron(periodo, padron); // como antes: el snapshot existe aunque esté vacío
  if (fichadas.length > 0) await sembrarFichadas(periodo, fichadas.map(fichadaCruda));

  const app = await levantarApp(envExtra);
  return {
    base: app.base,
    periodo,
    persistencia,
    logDir: app.logDir,
    /** Ajustes del período tal como quedaron en la base (incluye los no vigentes: historial). */
    async estadoPeriodo() {
      return {
        correcciones: await persistencia.repo.listarCorrecciones(periodo),
        pausas: await persistencia.repo.listarPausas(periodo),
        justificaciones: await persistencia.repo.listarJustificaciones(periodo),
      };
    },
    // Agrega fichadas "nuevas del reloj" al período en caliente.
    async agregarFichadas(nuevas) {
      await sembrarFichadas(periodo, nuevas.map(fichadaCruda));
    },
    close: () => app.cerrar(),
  };
}
