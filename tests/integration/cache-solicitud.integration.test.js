import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { createCalcularPresentismoService } from '../../src/presentismo/service/calcular-presentismo-service.js';
import { parseCategoriasConfig } from '../../src/presentismo/config/categorias-config.js';
import { parseMotivosAusenciaConfig } from '../../src/presentismo/config/motivos-ausencia-config.js';
import { generarCalendario } from '../../src/presentismo/domain/calendario-mes.js';
import { ejecutarEnContexto } from '../../src/db/contexto-solicitud.js';
import {
  omitirSinBase,
  prepararBase,
  cerrarBasePruebas,
  configuracionDePrueba,
  sembrarPadron,
  sembrarFichadas,
} from '../helpers/base-pruebas.js';

// feature 044 (T103) — La caché de lecturas con alcance de request (src/db/contexto-solicitud.js)
// NO cambia ningún resultado: el mismo cálculo con caché (dentro de un request) y sin caché (fuera,
// como el CLI) da exactamente lo mismo; y lo que el request escribe se ve en su lectura siguiente.
// Contra la base de pruebas; sin base se saltea.

const P = '202001';
const HOY = '2020-02-15';
const LEGAJOS = [9200001, 9200002, 9200003];
let p;
let svc;

const ficha = (legajo, fecha, hora, n) => ({ legajo, fecha, hora, metodo: 'huella', rawHex: `C${legajo}${fecha.replace(/-/g, '')}${n}`.padEnd(40, '0') });
const autor = { autor: 'pruebas', fechaHora: '2020-01-31T12:00:00.000Z' };

before(async () => {
  if (omitirSinBase) return;
  p = await prepararBase();
  const cfg = configuracionDePrueba();
  await p.repo.guardarCalendario(generarCalendario(P, new Set([1, 2, 3, 4, 5])));
  await sembrarPadron(P, [
    { legajo: LEGAJOS[0], categoria: 'ADMIN', nombre: 'Uno' },
    { legajo: LEGAJOS[1], categoria: 'PROD', nombre: 'Dos' },
    { legajo: LEGAJOS[2], categoria: 'ADMIN', nombre: 'Tres' },
  ]);
  const fichadas = [];
  for (const [i, legajo] of LEGAJOS.entries()) {
    for (const d of ['06', '07', '08', '09', '10', '13', '14']) {
      fichadas.push(ficha(legajo, `2020-01-${d}`, `07:0${i}:00`, 'E'));
      if (d !== '09') fichadas.push(ficha(legajo, `2020-01-${d}`, `16:0${i}:00`, 'S'));
    }
  }
  await sembrarFichadas(P, fichadas);
  await p.repo.guardarCorreccion({ periodo: P, legajo: LEGAJOS[0], fecha: '2020-01-09', valorCorregido: 480, motivo: 'primera', ...autor });
  await p.repo.guardarCorreccion({ periodo: P, legajo: LEGAJOS[0], fecha: '2020-01-09', valorCorregido: 500, motivo: 'reemplaza', ...autor });
  await p.repo.guardarCorreccion({ periodo: P, legajo: LEGAJOS[1], fecha: '2020-01-09', entradaCorregida: 420, motivo: 'olvido', ...autor });
  await p.repo.guardarPausa({ periodo: P, legajo: LEGAJOS[2], fecha: '2020-01-07', desde: 600, hasta: 660, motivo: 'trámite', ...autor });
  await p.repo.guardarJustificacion({ periodo: P, legajo: LEGAJOS[2], fecha: '2020-01-15', motivoId: 'enfermedad', etiquetaMotivo: 'Enfermedad', tipoPago: 'Paga', ...autor });

  svc = createCalcularPresentismoService({
    repo: p.repo,
    categoriasConfig: parseCategoriasConfig(cfg.categorias),
    logger: { evento() {} },
    fichadasProvider: p.fichadasProvider,
    categoryProvider: p.padron.categoryProviderDePeriodo(P),
    motivosAusenciaConfig: parseMotivosAusenciaConfig(cfg['motivos-ausencia']),
  });
});

after(async () => {
  if (!omitirSinBase) await cerrarBasePruebas();
});

test('resumen y plantilla: con caché (en un request) y sin caché dan EXACTAMENTE lo mismo', { skip: omitirSinBase }, async () => {
  const sinCache = {
    resumen: await svc.calcularResumenPeriodo(P, LEGAJOS, HOY),
    plantilla: await svc.calcularPlantilla(P, LEGAJOS),
  };
  const conCache = await ejecutarEnContexto(async () => ({
    resumen: await svc.calcularResumenPeriodo(P, LEGAJOS, HOY),
    plantilla: await svc.calcularPlantilla(P, LEGAJOS),
  }));
  assert.deepEqual(conCache, sinCache);
  // Sanidad: el caso de prueba ejercita los ajustes (no compara dos resultados vacíos).
  const corregida = sinCache.plantilla.find((r) => r.legajo === LEGAJOS[0]).jornadas.find((j) => j.fecha === '2020-01-09');
  assert.equal(corregida.totalDiario, 500, 'la corrección vigente (la que reemplazó a la primera) prevalece');
  assert.ok(sinCache.resumen.length === 3);
});

test('lo que el request escribe se ve en su lectura siguiente (la escritura invalida la caché)', { skip: omitirSinBase }, async () => {
  await ejecutarEnContexto(async () => {
    const antes = await svc.calcularEmpleado(LEGAJOS[2], P);
    const jornadaAntes = antes[0].jornadas.find((j) => j.fecha === '2020-01-08');
    await p.repo.guardarCorreccion({ periodo: P, legajo: LEGAJOS[2], fecha: '2020-01-08', valorCorregido: 123, motivo: 'en el mismo request', ...autor });
    const despues = await svc.calcularEmpleado(LEGAJOS[2], P);
    const jornadaDespues = despues[0].jornadas.find((j) => j.fecha === '2020-01-08');
    assert.notEqual(jornadaAntes.totalDiario, 123);
    assert.equal(jornadaDespues.totalDiario, 123);

    const fAntes = await p.fichadasProvider.obtenerFichadasDelMes(LEGAJOS[1], P);
    await sembrarFichadas(P, [ficha(LEGAJOS[1], '2020-01-20', '07:30:00', 'N')]);
    const fDespues = await p.fichadasProvider.obtenerFichadasDelMes(LEGAJOS[1], P);
    assert.equal(fDespues.length, fAntes.length + 1, 'registrar fichadas invalida el período');
  });
});
