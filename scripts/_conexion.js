// Precarga de los scripts npm db:* (`node --import ./scripts/_conexion.js ...`).
// Adaptado de vickyart/scripts/_conexion.js (feature 044).
//
// 1) Antes de que corra el script, muestra a qué base Oracle apunta y como qué usuario,
//    marcado [LOCAL] (verde), [REMOTA] (amarillo) o [SIN DEFINIR] (rojo). Nunca imprime
//    contraseñas.
// 2) Los scripts que BORRAN o RECREAN datos (desplegar, aplicar-sql, pruebas de packages,
//    migración con --aplicar, siembra) no corren contra un destino que no sea una base local
//    salvo que se confirme repitiendo el nombre del servicio:
//      npm run db:desplegar -- --confirmar-base FREEPDB1
//    o, para db:probar (encadena varios procesos y npm pasa los argumentos solo al último):
//      $env:RS956_CONFIRMAR_BASE='FREEPDB1'; npm run db:probar        (PowerShell)
//      RS956_CONFIRMAR_BASE=FREEPDB1 npm run db:probar                 (bash)
//    El argumento se saca de process.argv antes de que corra el script.
import path from 'node:path';

const env = process.env;
const script = path.basename(process.argv[1] ?? '', '.js');

const PELIGROSOS = new Set([
  'desplegar-db', 'aplicar-sql', 'sembrar-configuracion', 'probar-migracion',
]);
const migraConEscritura = script === 'migrar-archivos-a-oracle' && process.argv.includes('--aplicar');
const peligroso = PELIGROSOS.has(script) || script.startsWith('probar-pkg-') || migraConEscritura;

/** Valor de una opción (`--x v` o `--x=v`); la quita de process.argv si `quitar`. */
function opcion(nombre, { quitar = false } = {}) {
  const i = process.argv.findIndex((a, j) => j >= 2 && (a === nombre || a.startsWith(`${nombre}=`)));
  if (i < 0) return undefined;
  const conIgual = process.argv[i].startsWith(`${nombre}=`);
  const valor = conIgual ? process.argv[i].slice(nombre.length + 1) : process.argv[i + 1];
  if (quitar) process.argv.splice(i, conIgual ? 1 : 2);
  return valor;
}

const LOCALES = new Set(['localhost', '127.0.0.1', '::1', '[::1]']);
const host = (d) => d.replace(/^\/\//, '').split(/[:/]/)[0];
const esLocal = (d) => Boolean(d) && LOCALES.has(host(d).toLowerCase());
/** Lo que hay que repetir para confirmar: el servicio de un EZCONNECT (`host:puerto/SERVICIO`). */
const nombreAConfirmar = (d) => d.split('/').pop().split(/\s/)[0];

const color = process.stdout.isTTY && !env.NO_COLOR;
const pintar = (cod, t) => (color ? `\x1b[${cod}m${t}\x1b[0m` : t);
const marca = (d) => (!d ? pintar('31', '[SIN DEFINIR]')
  : esLocal(d) ? pintar('32', '[LOCAL]') : pintar('33;1', '[REMOTA]'));

const conectString = env.DB_EMPLEADOS_CONNECT_STRING;
const usuarios = ['desplegar-db'].includes(script)
  ? `${env.DB_ADMIN_USER || '(sin DB_ADMIN_USER)'} y ${env.DB_EMPLEADOS_USER || '(sin DB_EMPLEADOS_USER)'}`
  : (env.DB_EMPLEADOS_USER || '(sin DB_EMPLEADOS_USER)');

const titulo = env.npm_lifecycle_event ? `${env.npm_lifecycle_event} (${script})` : script;
console.log(`\n── ${titulo}\n   Oracle ${conectString || '(sin DB_EMPLEADOS_CONNECT_STRING)'}  como ${usuarios}  ${marca(conectString)}\n`);

// --- Guarda: borrar/recrear datos fuera de una base local exige confirmar ----------------
const confirmado = peligroso
  ? (opcion('--confirmar-base', { quitar: true }) ?? env.RS956_CONFIRMAR_BASE ?? '').trim() : '';
if (peligroso && conectString && !esLocal(conectString)) {
  const pedido = nombreAConfirmar(conectString);
  if (confirmado.toLowerCase() !== pedido.toLowerCase()) {
    console.error(pintar('31;1', `   ABORTADO: ${titulo} borra o recrea datos y el destino NO es una base local.`));
    console.error('   Si de verdad querés correrlo contra esa base, repetí su nombre:');
    console.error(`     npm run ${env.npm_lifecycle_event || '<script>'} -- --confirmar-base ${pedido}`);
    console.error(`   (para db:probar: RS956_CONFIRMAR_BASE=${pedido} en el entorno)\n`);
    process.exit(2);
  }
  console.log(pintar('33;1', `   Confirmado: corre contra ${pedido} (no local).\n`));
}
