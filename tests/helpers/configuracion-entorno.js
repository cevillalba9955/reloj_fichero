import { parametrosDesdeVariables } from '../../src/config/parametros-servicio.js';
import { prepararBase, levantarApp, configuracionDesdeEnvLegado, persistenciaPruebas } from './base-pruebas.js';

// feature 014 — Entorno de pruebas de contrato/integración de la página de Configuración: servidor
// web real (crearApp) con una configuración conocida. Sin reloj real.
// feature 044 (US6): la configuración vive en TM_CONFIGURACION de la base de pruebas
// (tests/helpers/base-pruebas.js), que se vacía al crear cada entorno. `envContenido` sigue
// aceptando un `.env` de los de antes: sus FICHADAS_* se cargan como documento `servicio`.

export const CATEGORIAS_DEFAULT = {
  esquemaSemanal: ['lunes', 'martes', 'miercoles', 'jueves', 'viernes'],
  modalidades: {
    mensual: {
      tipo: 'Mensual',
      aperturaOficial: '07:00',
      cierreOficial: '16:00',
      margenAperturaMin: 30,
      margenCierreMin: 30,
      ventanaApertura: ['05:00', '12:00'],
      ventanaCierre: ['12:00', '23:59'],
    },
  },
  categorias: { ADMIN: { modalidad: 'mensual' } },
};

export const MOTIVOS_DEFAULT = {
  motivos: [
    { id: 'sin_aviso', etiqueta: 'Sin Aviso', tipoPago: 'No paga', activo: true },
    { id: 'enfermedad', etiqueta: 'Enfermedad', tipoPago: 'Paga', activo: true },
  ],
};

function variablesDe(envContenido) {
  const variables = {};
  for (const linea of envContenido.split(/\r?\n/)) {
    const m = /^([A-Za-z_][A-Za-z0-9_]*)=(.*)$/.exec(linea);
    if (m) variables[m[1]] = m[2].trim();
  }
  return variables;
}

export async function crearEntornoConfiguracion({
  envContenido = 'FICHADAS_HOST=10.0.0.5\nFICHADAS_PORT=5005\n',
  categorias = CATEGORIAS_DEFAULT,
  motivos = MOTIVOS_DEFAULT,
  envExtra = {},
} = {}) {
  const variables = variablesDe(envContenido);
  const servicio = Object.keys(variables).some((k) => k.startsWith('FICHADAS_') || k === 'PRESENTISMO_RESUMEN_PERIODO')
    ? parametrosDesdeVariables(variables)
    : null;
  await prepararBase({
    configuracion: {
      categorias,
      'motivos-ausencia': motivos,
      ...(servicio ? { servicio } : {}),
      ...configuracionDesdeEnvLegado(envExtra),
    },
  });
  const app = await levantarApp(envExtra);

  return {
    base: app.base,
    /** Documento de configuración tal como quedó en la base (para verificar lo persistido). */
    async leerDocumento(clave) {
      return (await persistenciaPruebas().crearConfigStore().obtener(clave)).valor;
    },
    close: () => app.cerrar(),
  };
}
