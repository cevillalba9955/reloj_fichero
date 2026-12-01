import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { leerExportsDeSesion } from '../../src/output/sesiones-export.js';

// Lectura de los exports de sesión (fichadas-*.json) que usa `importar-fichadas`.
// feature 044 (US6): los tests del archivo acumulativo de fichadas (file-fichadas-archive) se
// retiraron con ese adaptador; la deduplicación por rawHex la cubren las pruebas de PKG_FICHADAS.

function tmpDir() {
  return mkdtempSync(join(tmpdir(), 'fichadas-'));
}

const F = (rawHex, extra = {}) => ({ legajo: 9, fecha: '2026-07-01', hora: '07:05:30', metodo: 'rostro', rawHex, ...extra });

test('leerExportsDeSesion aplana records de fichadas-*.json e ignora otros', () => {
  const inputDir = tmpDir();
  writeFileSync(join(inputDir, 'fichadas-h1-t1.json'), JSON.stringify({ records: [F('AA11'), F('BB22')] }), 'utf8');
  writeFileSync(join(inputDir, 'fichadas-h1-t2.json'), JSON.stringify({ records: [F('CC33')] }), 'utf8');
  writeFileSync(join(inputDir, 'otro.json'), JSON.stringify({ records: [F('ZZ99')] }), 'utf8'); // no matchea patrón
  writeFileSync(join(inputDir, 'fichadas-roto.json'), 'no-json', 'utf8');

  const { registros, archivos, errores } = leerExportsDeSesion({ inputDir });
  assert.equal(archivos, 3, 'tres fichadas-*.json (incluye el roto), no el otro.json');
  assert.equal(registros.length, 3, 'AA11+BB22+CC33; el roto se saltea');
  assert.deepEqual(errores, ['fichadas-roto.json']);
});
