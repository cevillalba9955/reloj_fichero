// Normalización del padrón compartida por TODOS los proveedores (archivo y Oracle, feature 044),
// para que den exactamente el mismo resultado. Extraída de file-padron-category-provider.js sin
// cambios de comportamiento.

// Normaliza filas crudas a un Map legajo→{categoria, nombre, fechaIngreso}
// (dedup, descarte de legajos inválidos, vacíos→null): misma disciplina que
// el provider Oracle. `fechaIngreso` (spec 015, FR-001) se descarta a null si
// no es 'YYYY-MM-DD', sin descartar el legajo.
export function construirMapa(empleados) {
  const mapa = new Map();
  for (const { legajo, categoria, nombre, fechaIngreso } of empleados) {
    const n = Number(legajo);
    if (!Number.isInteger(n)) continue;
    const codigo = categoria == null ? null : String(categoria).trim();
    const nom = nombre == null ? null : String(nombre).trim();
    const fechaIngresoValida =
      typeof fechaIngreso === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(fechaIngreso.trim())
        ? fechaIngreso.trim()
        : null;
    mapa.set(n, {
      codigoCategoria: codigo && codigo.length > 0 ? codigo : null,
      nombre: nom && nom.length > 0 ? nom : null,
      fechaIngreso: fechaIngresoValida,
    });
  }
  return mapa;
}
