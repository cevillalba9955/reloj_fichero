import { test } from 'node:test';
import assert from 'node:assert/strict';
import { partirSql } from '../../scripts/_sqlrun.js';

// feature 044 (T005) — partirSql: parte un script .sql en sentencias para
// oracledb (que no entiende SQL*Plus). Mismo comportamiento que el runner de
// vickyart (scripts/_sqlrun.js).

test('ignora comentarios, líneas en blanco y comandos de SQL*Plus', () => {
  const texto = [
    '-- cabecera',
    '',
    'SET DEFINE OFF',
    'PROMPT creando',
    'WHENEVER SQLERROR EXIT FAILURE',
    'SELECT 1 FROM dual;',
    'SHOW ERRORS',
  ].join('\n');
  assert.deepEqual(partirSql(texto), ['SELECT 1 FROM dual']);
});

test('una sentencia simple termina en ";" (que se quita)', () => {
  assert.deepEqual(partirSql('SELECT 1 FROM dual;\nSELECT 2 FROM dual;'), ['SELECT 1 FROM dual', 'SELECT 2 FROM dual']);
});

test('un CREATE TABLE multilínea es una sola sentencia', () => {
  const texto = 'CREATE TABLE t (\n  a NUMBER,\n  b VARCHAR2(10)\n);\nDROP TABLE x;';
  assert.deepEqual(partirSql(texto), ['CREATE TABLE t (\n  a NUMBER,\n  b VARCHAR2(10)\n)', 'DROP TABLE x']);
});

test('un bloque PL/SQL conserva su "END;" y se cierra con "/"', () => {
  const texto = 'BEGIN\n  NULL;\nEND;\n/\nSELECT 2 FROM dual;';
  assert.deepEqual(partirSql(texto), ['BEGIN\n  NULL;\nEND;', 'SELECT 2 FROM dual']);
});

test('un PACKAGE BODY con ";" internos se cierra solo con "/"', () => {
  const texto = [
    'CREATE OR REPLACE PACKAGE BODY pkg AS',
    '  PROCEDURE a IS BEGIN NULL; END a;',
    '  PROCEDURE b IS BEGIN NULL; END b;',
    'END pkg;',
    '/',
    'SHOW ERRORS',
  ].join('\n');
  const [sentencia, ...resto] = partirSql(texto);
  assert.equal(resto.length, 0);
  assert.match(sentencia, /^CREATE OR REPLACE PACKAGE BODY pkg AS/);
  assert.match(sentencia, /END a;\n {2}PROCEDURE b IS BEGIN NULL; END b;\nEND pkg;$/);
});

test('un "/" solo, sin nada acumulado, se ignora', () => {
  assert.deepEqual(partirSql('/\nSELECT 1 FROM dual;'), ['SELECT 1 FROM dual']);
});

test('se quita un comentario de línea después del ";"', () => {
  assert.deepEqual(partirSql('SELECT 1 FROM dual; -- nota'), ['SELECT 1 FROM dual']);
});

test('un TRIGGER entra en modo bloque', () => {
  const texto = 'CREATE OR REPLACE TRIGGER trg BEFORE UPDATE ON t FOR EACH ROW\nBEGIN\n  :NEW.x := 1;\nEND;\n/';
  const sentencias = partirSql(texto);
  assert.equal(sentencias.length, 1);
  assert.match(sentencias[0], /END;$/);
});
