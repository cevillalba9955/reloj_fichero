import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';

// Exports de sesión del CLI de consulta (features 001/002): `fichadas-*.json` en el directorio de
// salida. No son estado del sistema (siguen siendo archivos, feature 044) sino la fuente de la
// importación `importar-fichadas`. Movida desde file-fichadas-archive.js, que se retira en US6.

// Lee todos los exports de sesión `fichadas-*.json` de un directorio (feature
// 001/002) y devuelve sus registros crudos aplanados. Ignora archivos ilegibles
// dejando constancia en `errores` (no aborta: importar es best-effort).
export function leerExportsDeSesion({ inputDir }) {
  let nombres;
  try {
    nombres = readdirSync(inputDir).filter((n) => /^fichadas-.*\.json$/.test(n));
  } catch {
    throw new Error(`no se pudo leer el directorio de fichadas "${inputDir}"`);
  }
  const registros = [];
  const errores = [];
  for (const nombre of nombres) {
    try {
      const doc = JSON.parse(readFileSync(join(inputDir, nombre), 'utf8'));
      if (Array.isArray(doc?.records)) registros.push(...doc.records);
    } catch {
      errores.push(nombre);
    }
  }
  return { registros, archivos: nombres.length, errores };
}
