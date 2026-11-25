import { test } from 'node:test';
import assert from 'node:assert/strict';
import { join } from 'node:path';
import { readFileSync } from 'node:fs';
import {
  sembrarConfiguracion,
  documentosIniciales,
  ORIGENES,
  USUARIO_SEMBRADO,
} from '../../scripts/sembrar-configuracion.js';
import { parametrosPorDefecto } from '../../src/config/parametros-servicio.js';

// feature 044 (US5, T074) — Siembra de la configuración inicial con conexión falsa: inserta solo
// las claves que no existen (desde config/*.example.json; `servicio` con los defaults), una
// segunda corrida no pisa nada, y un ejemplo inválido frena ANTES de escribir.

const RAIZ = join(import.meta.dirname, '..', '..');
const driver = { BIND_OUT: 'OUT', DB_TYPE_CLOB: 'CLOB', DB_TYPE_VARCHAR: 'VARCHAR', DB_TYPE_NUMBER: 'NUMBER' };

function baseFalsa(inicial = {}) {
  const filas = new Map(Object.entries(inicial));
  const guardados = [];
  const pool = {
    ejecutar: async (fn) => fn({
      execute: async (sql, binds) => {
        const proc = /(PKG_[A-Z_]+\.[a-z_]+)\(/.exec(sql)[1];
        if (proc === 'PKG_CONFIGURACION.obtener') {
          const f = filas.get(binds.p_clave);
          return { outBinds: f ? { p_resultado: JSON.stringify({ valor: f, token: 'T' }), p_encontrado: 1 } : { p_resultado: null, p_encontrado: 0 } };
        }
        if (proc === 'PKG_CONFIGURACION.guardar') {
          assert.equal(binds.p_esperado_token, null, 'la siembra nunca manda token: solo da de alta');
          guardados.push({ clave: binds.p_clave, usuario: binds.p_usuario });
          filas.set(binds.p_clave, JSON.parse(binds.p_valor.val));
          return { outBinds: { p_resultado: JSON.stringify({ token: 'N' }), p_conflicto: 0 } };
        }
        throw new Error(`proc inesperado ${proc}`);
      },
    }, driver),
  };
  return { pool, filas, guardados };
}

test('base vacía: siembra las 5 claves desde los ejemplos y los defaults del servicio', async () => {
  const base = baseFalsa();
  const r = await sembrarConfiguracion({ pool: base.pool, raiz: RAIZ });
  assert.deepEqual(r.sembradas.sort(), ['categorias', 'motivos-ausencia', 'roles', 'servicio', 'vacaciones']);
  assert.deepEqual(r.yaExistian, []);
  for (const [clave, ruta] of Object.entries(ORIGENES)) {
    assert.deepEqual(base.filas.get(clave), JSON.parse(readFileSync(join(RAIZ, ruta), 'utf8')), `${clave} = ${ruta}`);
  }
  assert.deepEqual(base.filas.get('servicio'), parametrosPorDefecto());
  assert.ok(base.guardados.every((g) => g.usuario === USUARIO_SEMBRADO));
});

test('segunda corrida: no pisa nada', async () => {
  const base = baseFalsa();
  await sembrarConfiguracion({ pool: base.pool, raiz: RAIZ });
  const antes = base.guardados.length;
  const r = await sembrarConfiguracion({ pool: base.pool, raiz: RAIZ });
  assert.deepEqual(r.sembradas, []);
  assert.equal(r.yaExistian.length, 5);
  assert.equal(base.guardados.length, antes, 'ningún guardado nuevo');
});

test('claves ya cargadas (p. ej. por la migración) se respetan; solo se completan las que faltan', async () => {
  const propias = { rolPorDefecto: 'editor', mapeo: { X: 'configurador' } };
  const base = baseFalsa({ roles: propias, servicio: { host: '10.0.0.5' } });
  const r = await sembrarConfiguracion({ pool: base.pool, raiz: RAIZ });
  assert.deepEqual(r.yaExistian.sort(), ['roles', 'servicio']);
  assert.deepEqual(r.sembradas.sort(), ['categorias', 'motivos-ausencia', 'vacaciones']);
  assert.deepEqual(base.filas.get('roles'), propias);
  assert.deepEqual(base.filas.get('servicio'), { host: '10.0.0.5' });
});

test('un ejemplo inválido frena antes de escribir nada', async () => {
  const base = baseFalsa();
  const leer = (ruta) => (ruta.endsWith('vacaciones.example.json') ? '{"incrementoAnual": 3}' : readFileSync(ruta, 'utf8'));
  await assert.rejects(() => sembrarConfiguracion({ pool: base.pool, raiz: RAIZ, leer }), /vacaciones\.example\.json no es una configuración "vacaciones" válida/);
  assert.equal(base.guardados.length, 0);
});

test('documentosIniciales: los ejemplos del repo pasan los validadores de la aplicación', () => {
  const docs = documentosIniciales({ raiz: RAIZ });
  assert.deepEqual(Object.keys(docs).sort(), ['categorias', 'motivos-ausencia', 'roles', 'servicio', 'vacaciones']);
});
