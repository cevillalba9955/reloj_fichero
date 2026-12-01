import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  ejecutarEnContexto,
  tokenDe,
  guardarToken,
  registrarErrorDeBase,
  errorDeBase,
  leerConCache,
  invalidarCache,
} from '../../src/db/contexto-solicitud.js';
import { BaseNoDisponibleError, FormaInvalidaError, ConflictoConcurrenciaError } from '../../src/db/errores.js';

// feature 044 (US3, R5) — Contexto de solicitud: transporta el token de concurrencia optimista
// entre la carga y el guardado de una entidad SIN que el dominio lo conozca (el dominio
// reconstruye los objetos con spread y `generarCalendario` crea uno nuevo, así que un campo del
// objeto se perdería), y recuerda el error de base ocurrido durante el request para que el router
// lo informe como 503/409/412 aunque un handler lo haya envuelto en otro error.

const pausa = (ms = 5) => new Promise((resolve) => setTimeout(resolve, ms));

test('el token guardado en un contexto se recupera dentro del mismo contexto', async () => {
  await ejecutarEnContexto(async () => {
    guardarToken('calendario:202607', 'T1');
    await pausa();
    assert.equal(tokenDe('calendario:202607'), 'T1');
    assert.equal(tokenDe('calendario:202608'), null);
  });
});

test('dos contextos concurrentes no se mezclan (cada request ve su token)', async () => {
  const resultados = await Promise.all([
    ejecutarEnContexto(async () => {
      guardarToken('k', 'A');
      await pausa(15);
      return tokenDe('k');
    }),
    ejecutarEnContexto(async () => {
      await pausa(5);
      guardarToken('k', 'B');
      await pausa(5);
      return tokenDe('k');
    }),
  ]);
  assert.deepEqual(resultados, ['A', 'B']);
});

test('un guardado posterior actualiza el token (un segundo guardado del mismo request no se auto-conflictúa)', async () => {
  await ejecutarEnContexto(async () => {
    guardarToken('legajo:7', 'V1');
    guardarToken('legajo:7', 'V2');
    assert.equal(tokenDe('legajo:7'), 'V2');
  });
});

test('un token null/ausente se elimina de la memoria del contexto', async () => {
  await ejecutarEnContexto(async () => {
    guardarToken('k', 'X');
    guardarToken('k', null);
    assert.equal(tokenDe('k'), null);
  });
});

test('fuera de un contexto hay un respaldo de proceso (CLI, pruebas): último token visto', () => {
  guardarToken('respaldo:1', 'R1');
  assert.equal(tokenDe('respaldo:1'), 'R1');
  guardarToken('respaldo:1', 'R2');
  assert.equal(tokenDe('respaldo:1'), 'R2');
  guardarToken('respaldo:1', null);
  assert.equal(tokenDe('respaldo:1'), null);
});

test('el respaldo no contamina a un contexto nuevo', async () => {
  guardarToken('aislado', 'FUERA');
  await ejecutarEnContexto(async () => {
    assert.equal(tokenDe('aislado'), null, 'dentro de un request solo vale lo cargado en ese request');
  });
  guardarToken('aislado', null);
});

test('registra el primer error de base del contexto (503/409/412) y lo devuelve', async () => {
  await ejecutarEnContexto(async () => {
    assert.equal(errorDeBase(), null);
    const caida = new BaseNoDisponibleError('conexion');
    registrarErrorDeBase(caida);
    registrarErrorDeBase(new ConflictoConcurrenciaError()); // el primero es el que importa
    assert.equal(errorDeBase(), caida);
  });
});

test('los errores de forma (400) no se registran como errores de base', async () => {
  await ejecutarEnContexto(async () => {
    registrarErrorDeBase(new FormaInvalidaError('x'));
    registrarErrorDeBase(new Error('otro'));
    assert.equal(errorDeBase(), null);
  });
});

test('registrar fuera de un contexto no falla y no deja residuos', () => {
  registrarErrorDeBase(new BaseNoDisponibleError('conexion'));
  assert.equal(errorDeBase(), null);
});

test('ejecutarEnContexto devuelve el resultado y propaga el error de la función', async () => {
  assert.equal(await ejecutarEnContexto(async () => 42), 42);
  await assert.rejects(() => ejecutarEnContexto(async () => { throw new RangeError('x'); }), RangeError);
});

// T103 — caché de lecturas con alcance de request.
test('leerConCache: dentro de un request carga una sola vez por clave (también en paralelo)', async () => {
  let cargas = 0;
  const cargar = async () => { cargas += 1; return { n: cargas }; };
  await ejecutarEnContexto(async () => {
    const [a, b] = await Promise.all([leerConCache('k', cargar), leerConCache('k', cargar)]);
    const c2 = await leerConCache('k', cargar);
    assert.equal(cargas, 1);
    assert.equal(a, b);
    assert.equal(a, c2);
    await leerConCache('otra', cargar);
    assert.equal(cargas, 2);
  });
});

test('leerConCache: cada request tiene su propia caché; fuera de un request no cachea', async () => {
  let cargas = 0;
  const cargar = async () => { cargas += 1; return cargas; };
  await ejecutarEnContexto(() => leerConCache('k', cargar));
  await ejecutarEnContexto(() => leerConCache('k', cargar));
  assert.equal(cargas, 2, 'dos requests → dos lecturas');
  await leerConCache('k', cargar);
  await leerConCache('k', cargar);
  assert.equal(cargas, 4, 'sin contexto (CLI, servicio) → siempre lee');
});

test('invalidarCache borra las claves con ese prefijo; un error de carga no queda cacheado', async () => {
  let cargas = 0;
  await ejecutarEnContexto(async () => {
    await leerConCache('calendario:202607', async () => { cargas += 1; });
    await leerConCache('calendario:202608', async () => { cargas += 1; });
    invalidarCache('calendario:202607');
    await leerConCache('calendario:202607', async () => { cargas += 1; });
    await leerConCache('calendario:202608', async () => { cargas += 1; });
    assert.equal(cargas, 3, 'solo se releyó el período invalidado');

    let intentos = 0;
    const falla = async () => { intentos += 1; if (intentos === 1) throw new BaseNoDisponibleError('conexion'); return 'ok'; };
    await assert.rejects(() => leerConCache('x', falla), BaseNoDisponibleError);
    assert.equal(await leerConCache('x', falla), 'ok', 'el reintento vuelve a leer');
  });
});
