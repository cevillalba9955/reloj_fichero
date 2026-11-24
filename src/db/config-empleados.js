// feature 044 (contracts/env.md) — Lectura y validación fail-fast de la configuración
// del esquema propio `DB_EMPLEADOS` desde variables de entorno. Constitución,
// Principio II/VI: las credenciales viajan SOLO por entorno (excepción de arranque:
// no pueden vivir en la base a la que sirven), nunca hardcodeadas ni por argv.
//
// A diferencia de `RRHH_ORACLE_*` (padrón de RRHH, solo lectura, otras credenciales),
// estas son las credenciales de ESCRITURA del esquema propio (FR-001, FR-017).
//
// El error enumera TODAS las variables faltantes/inválidas por nombre y NUNCA expone
// ningún valor (Principio V): ni la contraseña, ni el usuario, ni la cadena de conexión.

export class ConfiguracionDbEmpleadosInvalidaError extends Error {
  constructor(message, problemas = []) {
    super(message);
    this.name = 'ConfiguracionDbEmpleadosInvalidaError';
    this.problemas = problemas;
  }
}

const DEFAULT_POOL_MIN = 1;
const DEFAULT_POOL_MAX = 4;
const DEFAULT_CALL_TIMEOUT_MS = 10000;

function requeridaNoVacia(env, nombre, problemas) {
  const valor = env[nombre];
  if (typeof valor !== 'string' || valor.trim() === '') {
    problemas.push(`${nombre} (faltante o vacía)`);
    return null;
  }
  return valor.trim();
}

// Entero opcional con default: ausente o en blanco → default; si se provee, debe ser
// un entero ≥ `min`. Devuelve `null` (y registra el problema) si es inválido.
function enteroOpcional(env, nombre, { defecto, min }, problemas) {
  const crudo = env[nombre];
  if (crudo === undefined || String(crudo).trim() === '') return defecto;
  const texto = String(crudo).trim();
  const n = Number(texto);
  if (!/^-?\d+$/.test(texto) || !Number.isInteger(n) || n < min) {
    problemas.push(`${nombre} (debe ser un entero >= ${min})`);
    return null;
  }
  return n;
}

export function readDbEmpleadosConfig(env = process.env) {
  const problemas = [];

  const user = requeridaNoVacia(env, 'DB_EMPLEADOS_USER', problemas);
  const password = requeridaNoVacia(env, 'DB_EMPLEADOS_PASSWORD', problemas);
  const connectString = requeridaNoVacia(env, 'DB_EMPLEADOS_CONNECT_STRING', problemas);

  const poolMin = enteroOpcional(env, 'DB_EMPLEADOS_POOL_MIN', { defecto: DEFAULT_POOL_MIN, min: 0 }, problemas);
  const poolMax = enteroOpcional(env, 'DB_EMPLEADOS_POOL_MAX', { defecto: DEFAULT_POOL_MAX, min: 1 }, problemas);
  const callTimeoutMs = enteroOpcional(env, 'DB_EMPLEADOS_CALL_TIMEOUT_MS', { defecto: DEFAULT_CALL_TIMEOUT_MS, min: 1 }, problemas);

  if (poolMin !== null && poolMax !== null && poolMax < poolMin) {
    problemas.push('DB_EMPLEADOS_POOL_MAX (debe ser >= DB_EMPLEADOS_POOL_MIN)');
  }

  if (problemas.length > 0) {
    throw new ConfiguracionDbEmpleadosInvalidaError(
      `Configuración del esquema DB_EMPLEADOS inválida; revisar: ${problemas.join('; ')}`,
      problemas,
    );
  }

  return { user, password, connectString, poolMin, poolMax, callTimeoutMs };
}
