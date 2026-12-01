import { cargarFichadasArchivadas } from './file-fichadas-archive.js';
import { convertirFichadasADominio } from './fichadas-dominio.js';

// FichadasProvider que lee el archivo acumulativo por período (la única fuente de fichadas
// para el cálculo, poblada por `importar-fichadas`). Convierte la fichada cruda a la forma
// del dominio con `convertirFichadasADominio` (compartida con el adaptador Oracle, feature
// 044): deduplica por rawHex y NUNCA expone el rawHex hacia el dominio ni los reportes
// (Principio V).
export function createArchiveFichadasProvider({ repoDir }) {
  return {
    async obtenerFichadasDelMes(legajo, periodo) {
      return convertirFichadasADominio(cargarFichadasArchivadas({ repoDir, periodo }), legajo, periodo);
    },
  };
}
