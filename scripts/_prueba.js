// Mini-runner de las pruebas contra base real (scripts/probar-pkg-*.js), feature 044. Mismo estilo
// que vickyart: un `check` por caso, con ✓/✗ y un resumen que fija el código de salida.
// Tooling, no es parte del dominio.

export function crearRunner() {
  let pasados = 0;
  let fallidos = 0;

  return {
    seccion(titulo) {
      console.log(`\n— ${titulo}`);
    },

    check(nombre, condicion, detalle = '') {
      if (condicion) {
        pasados += 1;
        console.log(`  ✓ ${nombre}`);
      } else {
        fallidos += 1;
        console.log(`  ✗ ${nombre}${detalle ? ` — ${detalle}` : ''}`);
      }
    },

    /** Corre `fn` y devuelve el error si es instancia de `Clase`, `null` si no falló, o un Error "otro error". */
    async rechaza(fn, Clase) {
      try {
        await fn();
        return null;
      } catch (err) {
        return err instanceof Clase ? err : new Error(`otro error (${err.constructor.name}): ${err.message}`);
      }
    },

    resumen() {
      console.log(`\n${pasados} OK, ${fallidos} con fallas`);
      return fallidos === 0 ? 0 : 1;
    },
  };
}
