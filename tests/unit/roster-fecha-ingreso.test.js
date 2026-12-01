import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createOracleRosterRepository } from '../../src/db/oracle-roster-repository.js';
import { createOracleEmployeeCategoryProvider } from '../../src/presentismo/adapters/oracle-employee-category-provider.js';

// spec 015 (FR-001, contracts/oracle-roster-fecha-ingreso.md): extensión del
// padrón con fechaIngreso. Cubre la normalización end-to-end: nula/vacía/no
// parseable → null, SIN descartar el legajo (a diferencia de un legajo
// inválido, que sí se descarta hoy).

async function withTempDir(fn) {
  const dir = mkdtempSync(join(tmpdir(), 'rs596-fecha-ingreso-'));
  try {
    return await fn(dir);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}


test('pipeline Oracle (fetchLegajosConCategoria → oracle-employee-category-provider): fechaIngreso nula/no parseable → null sin descartar el legajo', async () => {
  const factory = async () => ({
    async execute() {
      return {
        rows: [
          { LEGAJO: 1, CATEGORIA: 'ADMIN', FECHA_INGRESO: null },
          { LEGAJO: 2, CATEGORIA: 'PROD', FECHA_INGRESO: '' },
          { LEGAJO: 3, CATEGORIA: 'PROD', FECHA_INGRESO: 'invalida' },
          { LEGAJO: 4, CATEGORIA: 'PROD', FECHA_INGRESO: '2020-05-15' },
        ],
      };
    },
    async close() {},
  });
  const repository = createOracleRosterRepository({
    config: {
      vistaPadron: 'RRHH.V_PADRON',
      columnaLegajo: 'LEGAJO',
      columnaCategoria: 'CATEGORIA',
      columnaFechaIngreso: 'FECHA_INGRESO',
      timeoutMs: 5000,
    },
    connectionFactory: factory,
  });
  const provider = createOracleEmployeeCategoryProvider({ repository });
  const listado = await provider.listar();
  assert.equal(listado.length, 4, 'ningún legajo se descarta por fechaIngreso inválida');
  assert.equal(listado.find((e) => e.legajo === 1).fechaIngreso, null);
  assert.equal(listado.find((e) => e.legajo === 2).fechaIngreso, null);
  assert.equal(listado.find((e) => e.legajo === 3).fechaIngreso, null);
  assert.equal(listado.find((e) => e.legajo === 4).fechaIngreso, '2020-05-15');
});
