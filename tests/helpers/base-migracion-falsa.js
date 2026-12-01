import { BaseNoDisponibleError } from '../../src/db/errores.js';

// feature 044 (US2) — Base falsa en memoria para probar src/db/migracion-archivos.js sin Oracle.
// Imita lo que hacen los packages que usa la migración (PKG_MIGRACION, PKG_PRESENTISMO.listar_periodos,
// PKG_FICHADAS.registrar, PKG_VACACIONES, PKG_CONFIGURACION). Cada `pool.ejecutar` es una
// transacción: si la función falla, el estado vuelve a como estaba (como el COMMIT/ROLLBACK de pool.js).
//
// `cortarEn(procedimiento, n)`: la n-ésima llamada a ese procedimiento falla con BaseNoDisponibleError
// (simula que se cae la base a mitad de la corrida).

const driver = { BIND_OUT: 'OUT', DB_TYPE_CLOB: 'CLOB', DB_TYPE_VARCHAR: 'VARCHAR', DB_TYPE_NUMBER: 'NUMBER' };

function estadoVacio() {
  return {
    periodos: new Map(), correcciones: [], pausas: [], justificaciones: [], informes: [],
    padrones: new Map(), empleadosPadron: [], fichadas: [], vacLegajos: new Map(), vacAsignaciones: new Map(),
    configuracion: new Map(), corridas: [],
  };
}

const clonar = (e) => structuredClone(e);

export function crearBaseFalsa() {
  let estado = estadoVacio();
  const llamadas = [];
  const cortes = new Map();

  function procedimiento(nombre, b, s) {
    llamadas.push(nombre);
    const corte = cortes.get(nombre);
    if (corte) {
      corte.cuenta += 1;
      if (corte.cuenta === corte.en) throw new BaseNoDisponibleError('conexion');
    }
    switch (nombre) {
      case 'PKG_PRESENTISMO.listar_periodos':
        return { p_resultado: JSON.stringify([...s.periodos.keys()].sort()) };
      case 'PKG_MIGRACION.importar_periodo': {
        const periodo = b.p_periodo;
        const e = JSON.parse(b.p_estado.val);
        const existe = e.calendario ? s.periodos.has(periodo) : (e.padron ? s.padrones.has(periodo) : false);
        if (existe) return { p_resultado: '{"existia":true}' };
        if (e.calendario) s.periodos.set(periodo, e.calendario);
        for (const t of ['correcciones', 'pausas', 'justificaciones']) {
          for (const r of e[t]) s[t].push({ periodo, ...r });
        }
        const tramos = e.informe ? Object.keys(e.informe) : [];
        for (const tramo of tramos) s.informes.push({ periodo, tramo });
        if (e.padron) {
          s.padrones.set(periodo, e.padron.generadoEn);
          for (const emp of e.padron.empleados) s.empleadosPadron.push({ periodo, ...emp });
        }
        let fichadas = 0;
        for (const f of e.fichadas) {
          if (f.rawHex != null && s.fichadas.some((x) => x.rawHex === f.rawHex)) continue;
          s.fichadas.push({ periodo, ...f });
          fichadas += 1;
        }
        return {
          p_resultado: JSON.stringify({
            existia: false, calendario: e.calendario ? 1 : 0, correcciones: e.correcciones.length, pausas: e.pausas.length,
            justificaciones: e.justificaciones.length, informes: tramos.length, padron: e.padron?.empleados.length ?? 0, fichadas,
          }),
        };
      }
      case 'PKG_FICHADAS.registrar': {
        let agregadas = 0;
        let duplicadas = 0;
        for (const f of JSON.parse(b.p_fichadas.val)) {
          if (f.rawHex != null && s.fichadas.some((x) => x.rawHex === f.rawHex)) duplicadas += 1;
          else {
            s.fichadas.push(f);
            agregadas += 1;
          }
        }
        return { p_resultado: JSON.stringify({ agregadas, duplicadas, total: s.fichadas.length }) };
      }
      case 'PKG_VACACIONES.cargar_legajo': {
        const v = s.vacLegajos.get(b.p_legajo);
        return v ? { p_resultado: JSON.stringify({ ...v, token: 'T' }), p_encontrado: 1 } : { p_resultado: null, p_encontrado: 0 };
      }
      case 'PKG_VACACIONES.guardar_legajo':
        s.vacLegajos.set(b.p_legajo, JSON.parse(b.p_datos.val));
        return { p_resultado: '{"token":"T"}', p_conflicto: 0 };
      case 'PKG_VACACIONES.cargar_asignacion': {
        const a = s.vacAsignaciones.get(b.p_id);
        return a ? { p_resultado: JSON.stringify(a), p_encontrado: 1 } : { p_resultado: null, p_encontrado: 0 };
      }
      case 'PKG_VACACIONES.guardar_asignacion': {
        const a = JSON.parse(b.p_asignacion.val);
        s.vacAsignaciones.set(a.id, a);
        return {};
      }
      case 'PKG_CONFIGURACION.obtener': {
        const c = s.configuracion.get(b.p_clave);
        return c ? { p_resultado: JSON.stringify({ valor: c, token: 'T' }), p_encontrado: 1 } : { p_resultado: null, p_encontrado: 0 };
      }
      case 'PKG_CONFIGURACION.guardar':
        s.configuracion.set(b.p_clave, JSON.parse(b.p_valor.val));
        return { p_resultado: '{"token":"T"}', p_conflicto: 0 };
      case 'PKG_MIGRACION.contar':
        return {
          p_resultado: JSON.stringify({
            periodos: s.periodos.size, correcciones: s.correcciones.length, pausas: s.pausas.length,
            justificaciones: s.justificaciones.length, informes: s.informes.length, padrones: s.padrones.size,
            empleadosPadron: s.empleadosPadron.length, fichadas: s.fichadas.length, vacacionesLegajos: s.vacLegajos.size,
            vacacionesAsignaciones: s.vacAsignaciones.size, configuracion: s.configuracion.size,
          }),
        };
      case 'PKG_MIGRACION.registrar_corrida':
        s.corridas.push({ modo: b.p_modo, informe: JSON.parse(b.p_informe.val) });
        return {};
      default:
        throw new Error(`base falsa: procedimiento no esperado ${nombre}`);
    }
  }

  const pool = {
    async ejecutar(fn) {
      const borrador = clonar(estado);
      const conexion = {
        execute: async (sql, binds) => {
          const nombre = /(PKG_[A-Z_]+\.[a-z_]+)\(/.exec(sql)[1];
          return { outBinds: procedimiento(nombre, binds, borrador) };
        },
      };
      const resultado = await fn(conexion, driver); // si lanza, el borrador se descarta (ROLLBACK)
      estado = borrador; // COMMIT
      return resultado;
    },
  };

  return {
    pool,
    llamadas,
    get estado() {
      return estado;
    },
    cortarEn(nombre, en) {
      cortes.set(nombre, { en, cuenta: 0 });
    },
    sinCortes() {
      cortes.clear();
    },
  };
}
