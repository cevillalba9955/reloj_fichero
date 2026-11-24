// feature 044 — Arma un registro de fichada de 20 bytes válido (research.md §5.9/§5.16 del
// protocolo) a partir de campos legibles, para tests que necesitan pasar por
// `parseFichadaRecord` sin depender de capturas reales. Es la inversa de `decodeFechaHora`
// (src/protocol/records.js): su round-trip se verifica en
// tests/unit/registro-fichada-helper.test.js.

const METODOS = { huella: 0x10, clave: 0x20, tarjeta: 0x30, rostro: 0x40 };

export function construirRegistroFichada({ legajo, anio = 2026, mes = 7, dia = 1, hora = 7, minuto = 0, segundo = 0, metodo = 'rostro' }) {
  const b = Buffer.alloc(20);
  b.writeUInt16LE(legajo, 0); // bytes 2-3 en 0 (legajo confiable)
  b[7] = segundo;
  b[8] = ((anio - 1964) << 2) | 0b01;
  b[9] = (mes << 4) | 0b0001;
  b[10] = ((hora % 8) << 5) | dia;
  b[11] = (minuto << 2) | Math.floor(hora / 8);
  b.writeUInt32BE(0x00000001, 12); // constante de tipo "00000001"
  b.writeUInt32BE(METODOS[metodo], 16); // "000000NN"
  return b;
}
