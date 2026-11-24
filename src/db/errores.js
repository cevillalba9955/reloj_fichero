// feature 044 (contracts/repositorios-js.md) — Errores tipados de la capa de persistencia
// y traducción de los errores de Oracle / node-oracledb.
//
// Códigos de los packages (contracts/packages-plsql.md): -20x01 forma → 400,
// -20x02 conflicto de token → 409, -20x03 falta token → 412, -20x04 integridad → 409
// (x = 10 presentismo, 11 fichadas, 12 padrón, 13 vacaciones, 14 configuración).
//
// Principio V: el mensaje de un error de conexión/autenticación NUNCA incluye usuario,
// contraseña ni cadena de conexión: solo la categoría de diagnóstico (mismo criterio que
// `rosterError` de oracle-roster-repository.js). Los mensajes de forma/conflicto/token
// los redacta el package (JSON `{error, campo?, mensaje}`) y no llevan datos sensibles.

export class BaseNoDisponibleError extends Error {
  constructor(categoria = 'conexion') {
    super(`Base de datos no disponible (categoría: ${categoria})`);
    this.name = 'BaseNoDisponibleError';
    this.categoria = categoria; // 'conexion' | 'autenticacion' | 'timeout'
    this.status = 503;
    this.codigo = 'BASE_NO_DISPONIBLE';
  }
}

export class FormaInvalidaError extends Error {
  constructor(mensaje, campo = null) {
    super(mensaje);
    this.name = 'FormaInvalidaError';
    this.campo = campo;
    this.status = 400;
    this.codigo = 'FORMA_INVALIDA';
  }
}

export class ConflictoConcurrenciaError extends Error {
  constructor(mensaje = 'El registro fue modificado por otro usuario') {
    super(mensaje);
    this.name = 'ConflictoConcurrenciaError';
    this.status = 409;
    this.codigo = 'CONFLICTO_CONCURRENCIA';
  }
}

export class TokenRequeridoError extends Error {
  constructor(mensaje = 'Falta el token de concurrencia') {
    super(mensaje);
    this.name = 'TokenRequeridoError';
    this.status = 412;
    this.codigo = 'TOKEN_REQUERIDO';
  }
}

export class IntegridadError extends Error {
  constructor(mensaje = 'La operación viola una regla de integridad de los datos') {
    super(mensaje);
    this.name = 'IntegridadError';
    this.status = 409;
    this.codigo = 'INTEGRIDAD';
  }
}

const TIPADOS = [
  BaseNoDisponibleError,
  FormaInvalidaError,
  ConflictoConcurrenciaError,
  TokenRequeridoError,
  IntegridadError,
];

// ORA-NNNNN del mensaje o `errorNum` del driver.
function numeroOra(err) {
  if (Number.isInteger(err?.errorNum) && err.errorNum > 0) return err.errorNum;
  const m = /ORA-(\d{5})/.exec(String(err?.message ?? ''));
  return m ? Number(m[1]) : null;
}

function codigoDriver(err) {
  const propio = typeof err?.code === 'string' ? err.code : '';
  if (propio) return propio;
  const m = /\b(NJS|DPI)-(\d{3,4})\b/.exec(String(err?.message ?? ''));
  return m ? `${m[1]}-${m[2]}` : '';
}

// Extrae `{ mensaje, campo }` del texto de RAISE_APPLICATION_ERROR (SQLERRM), que lleva un
// JSON después de "ORA-NNNNN: ". Si no es JSON, devuelve el texto sin el prefijo.
function cuerpoDelPackage(err) {
  const texto = String(err?.message ?? '').replace(/^ORA-\d{5}:\s*/, '').split('\nORA-')[0].trim();
  try {
    const o = JSON.parse(texto);
    if (o && typeof o === 'object') return { mensaje: o.mensaje ?? texto, campo: o.campo ?? null };
  } catch {
    // no era JSON: se usa el texto tal cual
  }
  return { mensaje: texto, campo: null };
}

const ORA_CONEXION = new Set([12541, 12514, 12505, 12170, 12154, 12543, 12545, 12537, 3113, 3114, 3135, 1033, 1034, 1089, 28547, 12560, 12571]);
const DRIVER_CONEXION = new Set(['NJS-503', 'NJS-040', 'NJS-500', 'NJS-501', 'NJS-515', 'NJS-516', 'DPI-1080', 'DPI-1010', 'ECONNREFUSED', 'ECONNRESET', 'ETIMEDOUT', 'ENOTFOUND', 'EHOSTUNREACH']);

// Traduce un error arbitrario a la clase tipada que corresponda. Lo ya tipado y lo
// desconocido se devuelven sin cambios (misma instancia).
export function traducirErrorOracle(err) {
  if (TIPADOS.some((clase) => err instanceof clase)) return err;

  const ora = numeroOra(err);
  const driver = codigoDriver(err);

  // Códigos de los packages: 20101..20149 → sufijo x01..x04.
  if (ora !== null && ora >= 20100 && ora <= 20149) {
    const sufijo = ora % 10;
    const { mensaje, campo } = cuerpoDelPackage(err);
    if (sufijo === 1) return new FormaInvalidaError(mensaje, campo);
    if (sufijo === 2) return new ConflictoConcurrenciaError(mensaje);
    if (sufijo === 3) return new TokenRequeridoError(mensaje);
    if (sufijo === 4) return new IntegridadError(mensaje);
  }

  // Integridad declarativa de la base: único, FK padre inexistente, FK con hijos.
  if (ora === 1 || ora === 2291 || ora === 2292) {
    return new IntegridadError();
  }

  // Autenticación (ORA-01017 y vecinos).
  if (ora === 1017 || ora === 1005 || ora === 28000 || ora === 28001 || (ora !== null && ora >= 1010 && ora <= 1019)) {
    return new BaseNoDisponibleError('autenticacion');
  }

  // Timeout de la llamada (callTimeout del driver).
  if (driver === 'DPI-1067' || ora === 3156 || /call timeout/i.test(String(err?.message ?? ''))) {
    return new BaseNoDisponibleError('timeout');
  }

  if ((ora !== null && ORA_CONEXION.has(ora)) || DRIVER_CONEXION.has(driver)) {
    return new BaseNoDisponibleError('conexion');
  }

  return err;
}
