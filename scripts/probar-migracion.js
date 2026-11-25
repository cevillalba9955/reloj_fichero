// Prueba de la migración de archivos contra una base REAL (feature 044, US2, T085), sobre el
// fixture tests/fixtures/migracion/: dos corridas (la segunda no agrega nada), filas idénticas a
// los archivos (vigente, datos, acentos, generadoEn del padrón), período con datos duplicados que
// vuelve atrás entero (ORA-00001 → SAVEPOINT), TM_MIGRACION_ARCHIVOS y archivos intactos.
//
// Usa períodos 1999xx y legajos 91000xx; borra lo que crea. TM_CONFIGURACION se respalda y se
// restaura (la migración inserta configuración si falta).
// Uso: node --env-file=.env.db-dev --import ./scripts/_conexion.js scripts/probar-migracion.js
import { createHash } from 'node:crypto';
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { readDbEmpleadosConfig } from '../src/db/config-empleados.js';
import { crearPool } from '../src/db/pool.js';
import { leerOrigen, migrar, compararConteos, contarArchivos } from '../src/db/migracion-archivos.js';
import { crearRunner } from './_prueba.js';

const { check, seccion, resumen } = crearRunner();
const FIX = join(import.meta.dirname, '..', 'tests', 'fixtures', 'migracion');
const leer = () => leerOrigen({ dataDir: join(FIX, 'data'), configDir: join(FIX, 'config'), envFile: join(FIX, 'env-de-prueba') });
const pool = crearPool({ config: readDbEmpleadosConfig(process.env) });

function hashArbol(dir) {
  const h = createHash('sha256');
  const recorrer = (d) => {
    for (const n of readdirSync(d).sort()) {
      const r = join(d, n);
      if (statSync(r).isDirectory()) recorrer(r);
      else h.update(r).update(readFileSync(r));
    }
  };
  recorrer(dir);
  return h.digest('hex');
}

const consulta = (sql, binds = {}) => pool.ejecutar(async (conn, driver) => (await conn.execute(sql, binds, {
  outFormat: driver.OUT_FORMAT_OBJECT,
  fetchInfo: { DATOS: { type: driver.STRING }, VALOR: { type: driver.STRING }, INFORME: { type: driver.STRING } },
})).rows);
const uno = async (sql, binds) => (await consulta(sql, binds))[0];

const LEGAJOS = 'legajo IN (9100001, 9100002)';
async function limpiar() {
  await pool.ejecutar(async (conn) => {
    for (const t of ['tm_correcciones', 'tm_pausas', 'tm_justificaciones', 'tm_informes_cierre', 'tm_fichadas', 'tm_padron_periodo', 'tm_periodos']) {
      await conn.execute(`DELETE FROM ${t} WHERE periodo LIKE '1999%'`);
    }
    await conn.execute(`DELETE FROM tm_vacaciones_asignaciones WHERE ${LEGAJOS}`);
    await conn.execute(`DELETE FROM tm_vacaciones_legajo WHERE ${LEGAJOS}`);
  });
}

const configPrevia = await consulta('SELECT clave, valor, actualizado_por FROM tm_configuracion');
const maxCorrida = (await uno('SELECT NVL(MAX(id), 0) AS n FROM tm_migracion_archivos')).N;
const hashAntes = hashArbol(FIX);

try {
  await limpiar();
  await pool.ejecutar((conn) => conn.execute('DELETE FROM tm_configuracion'));

  seccion('primera corrida --aplicar');
  const i1 = await migrar({ pool, origen: leer(), aplicar: true });
  check('2 períodos importados (el corrupto se omite)', i1.tipos.periodos.importados === 2, JSON.stringify(i1.tipos.periodos));
  check('3 correcciones, 2 pausas, 2 justificaciones, 2 informes', i1.tipos.correcciones.importados === 3 && i1.tipos.pausas.importados === 2
    && i1.tipos.justificaciones.importados === 2 && i1.tipos.informes.importados === 2);
  check('5 fichadas (una repetida dentro del archivo se descarta)', i1.tipos.fichadas.importados === 5 && i1.tipos.fichadas.yaExistian === 1, JSON.stringify(i1.tipos.fichadas));
  check('vacaciones: 2 legajos y 1 asignación; configuración: 5 claves', i1.tipos.vacacionesLegajos.importados === 2
    && i1.tipos.vacacionesAsignaciones.importados === 1 && i1.tipos.configuracion.importados === 5);
  check('el período corrupto queda como error, el resto siguió', i1.errores.length === 1 && /P199903/.test(i1.errores[0].archivo));

  seccion('filas idénticas a los archivos');
  const correcciones = await consulta("SELECT legajo, fecha, vigente, datos FROM tm_correcciones WHERE periodo = '199901' ORDER BY id");
  check('correcciones: vigente tal cual (la reemplazada queda como historia)', correcciones.map((c) => c.VIGENTE).join() === '0,1,1');
  check('acentos y ñ en datos', JSON.parse(correcciones[2].DATOS).motivo === 'jornada completa ñandú');
  const justif = await consulta("SELECT vigente, datos FROM tm_justificaciones WHERE periodo = '199901' ORDER BY id");
  check('justificación revertida conserva su reversión', justif[0].VIGENTE === 0 && JSON.parse(justif[0].DATOS).reversion?.autor === 'rrhh-prueba');
  const pausa = await uno("SELECT vigente FROM tm_pausas WHERE id = 'pausa-9100002-1999-01-07-1'");
  check('pausa revertida con vigente = 0', pausa?.VIGENTE === 0);
  const padron = await uno("SELECT TO_CHAR(generado_en, 'YYYY-MM-DD\"T\"HH24:MI:SS') AS g FROM tm_padron_periodo WHERE periodo = '199901'");
  check('el padrón conserva su generadoEn original', padron?.G === '1999-01-02T10:00:00', padron?.G);
  const empleado = await uno("SELECT nombre, fecha_ingreso FROM tm_padron WHERE periodo = '199901' AND legajo = 9100002");
  check('empleado del padrón con acentos y fecha de ingreso', empleado?.NOMBRE === 'Gómez, Iñaki' && empleado?.FECHA_INGRESO === '1995-07-15');
  const cerrado = await uno("SELECT cerrado FROM tm_periodos WHERE periodo = '199902'");
  check('período cerrado → columna virtual cerrado = 1', cerrado?.CERRADO === 1);
  const sinRaw = await uno("SELECT COUNT(*) AS n FROM tm_fichadas WHERE periodo = '199901' AND raw_hex IS NULL");
  check('la fichada sin rawHex se importó', sinRaw.N === 1);
  const servicio = await uno("SELECT valor FROM tm_configuracion WHERE clave = 'servicio'");
  check('parámetros del servicio del .env (host del reloj)', JSON.parse(servicio.VALOR).host === '10.9.9.9');

  seccion('segunda corrida: no agrega nada');
  const i2 = await migrar({ pool, origen: leer(), aplicar: true });
  const nuevos = Object.entries(i2.tipos).filter(([, f]) => f.importados > 0).map(([t]) => t);
  check('0 importados en todos los tipos', nuevos.length === 0, nuevos.join(','));
  check('"ya existían" = lo de la primera', i2.tipos.periodos.yaExistian === 2 && i2.tipos.configuracion.yaExistian === 5);
  const n1999 = await uno("SELECT (SELECT COUNT(*) FROM tm_correcciones WHERE periodo LIKE '1999%') + (SELECT COUNT(*) FROM tm_fichadas WHERE periodo LIKE '1999%') AS n FROM dual");
  check('sin duplicados en la base', n1999.N === 3 + 5, String(n1999.N));

  seccion('período con datos duplicados → vuelve atrás entero');
  const origen = leer();
  const malo = structuredClone(origen.periodos[0]);
  malo.periodo = '199904';
  malo.carpeta = join(FIX, 'data', 'P199904-sintetico');
  malo.estado.calendario = { ...malo.estado.calendario, periodo: '199904' };
  malo.estado.correcciones = [
    { periodo: '199904', legajo: 9100001, fecha: '1999-04-01', valorCorregido: 1, motivo: 'a', vigente: true },
    { periodo: '199904', legajo: 9100001, fecha: '1999-04-01', valorCorregido: 2, motivo: 'b', vigente: true },
  ];
  malo.estado.fichadas = [{ legajo: 9100001, fecha: '1999-04-01', hora: '07:00:00', metodo: 'huella', rawHex: 'f1990401000000000000000000000000000000c1' }];
  origen.periodos = [malo];
  const i3 = await migrar({ pool, origen, aplicar: true, registrarCorrida: false });
  check('el período se informa como no importado', i3.errores.some((e) => /199904/.test(e.motivo)), JSON.stringify(i3.errores.at(-1)));
  const rastro = await uno("SELECT (SELECT COUNT(*) FROM tm_periodos WHERE periodo = '199904') + (SELECT COUNT(*) FROM tm_correcciones WHERE periodo = '199904') + (SELECT COUNT(*) FROM tm_fichadas WHERE periodo = '199904') + (SELECT COUNT(*) FROM tm_padron_periodo WHERE periodo = '199904') AS n FROM dual");
  check('no quedó NADA de ese período (calendario, ajustes, fichadas, padrón)', rastro.N === 0, String(rastro.N));

  seccion('constancia y archivos');
  const corridas = await consulta('SELECT modo, informe FROM tm_migracion_archivos WHERE id > :m ORDER BY id', { m: maxCorrida });
  check('2 corridas registradas en TM_MIGRACION_ARCHIVOS', corridas.length === 2 && corridas.every((c) => c.MODO === 'aplicar'), String(corridas.length));
  check('el informe registrado es JSON con los conteos', JSON.parse(corridas[0].INFORME).tipos.periodos.importados === 2);
  check('los archivos de origen no cambiaron (hash)', hashArbol(FIX) === hashAntes);
  const filas = compararConteos(contarArchivos(leer()), {
    periodos: 2, correcciones: 3, pausas: 2, justificaciones: 2, informes: 2, padrones: 2, empleadosPadron: 3,
    fichadas: 5, vacacionesLegajos: 2, vacacionesAsignaciones: 1, configuracion: 5,
  });
  check('verificación: solo falta el padrón del período corrupto', filas.filter((f) => f.estado === 'faltan').map((f) => f.tipo).sort().join() === 'empleadosPadron,padrones');
} finally {
  await limpiar();
  await pool.ejecutar(async (conn) => {
    await conn.execute('DELETE FROM tm_migracion_archivos WHERE id > :m', { m: maxCorrida });
    await conn.execute('DELETE FROM tm_configuracion');
    for (const f of configPrevia) {
      await conn.execute('INSERT INTO tm_configuracion (clave, valor, actualizado_por) VALUES (:c, :v, :u)', { c: f.CLAVE, v: f.VALOR, u: f.ACTUALIZADO_POR });
    }
  });
  await pool.cerrar();
}

process.exitCode = resumen();
