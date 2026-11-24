import { test } from 'node:test';
import assert from 'node:assert/strict';
import { construirRegistroFichada } from '../helpers/registro-fichada.js';
import { parseFichadaRecord, frameRecords } from '../../src/protocol/records.js';

// feature 044 — El helper de tests produce registros que el parser real decodifica igual.

test('construirRegistroFichada: round-trip con parseFichadaRecord', () => {
  const r = parseFichadaRecord(construirRegistroFichada({ legajo: 1234, anio: 2026, mes: 7, dia: 15, hora: 17, minuto: 45, segundo: 9, metodo: 'huella' }));
  assert.equal(r.legajo, 1234);
  assert.equal(r.fecha, '2026-07-15');
  assert.equal(r.hora, '17:45:09');
  assert.equal(r.metodo, 'huella');
  assert.equal(r.anomaly, false);
});

test('construirRegistroFichada: horas de los tres bloques (0-7, 8-15, 16-23) y medianoche', () => {
  for (const hora of [0, 7, 8, 12, 15, 16, 23]) {
    const r = parseFichadaRecord(construirRegistroFichada({ legajo: 9, hora, minuto: 5 }));
    assert.equal(r.hora, `${String(hora).padStart(2, '0')}:05:00`, `hora ${hora}`);
  }
});

test('los registros construidos se encuadran con frameRecords como un stream continuo', () => {
  const stream = Buffer.concat([1, 2, 3].map((legajo) => construirRegistroFichada({ legajo })));
  assert.equal(frameRecords(stream).length, 3);
});
