# Pendientes (próximas specs)

Ideas acordadas que todavía no tienen spec. Cuando se arranque una, se crea con
`/speckit-specify` y se borra de acá.

## 045 — Empleados propios: CRUD en `DB_EMPLEADOS` (después de cerrar la 044)

Anotado: 2026-11-25.

**Idea**: que este sistema sea el dueño de los datos de empleados (alta, baja, modificación)
en lugar de leerlos de otro esquema. El sistema anterior solo existe para proveer esos datos a
este, y la tabla de empleados que usamos hoy vive en **otro esquema de la misma base**, creada de
forma **provisoria** para el desarrollo actual (no es un sistema de RRHH consolidado).

**Por qué después de la 044**: la 044 cambia el almacenamiento sin cambiar el comportamiento (y lo
demuestra con `db:comparar-resultados`); el CRUD cambia el dominio. Lo que queda de la 044 (migrar
archivos, retirar archivos) no se pierde: los padrones por período migrados siguen siendo el
historial, y la 045 cambia de dónde salen los padrones nuevos.

**Preguntas a resolver en la spec**:

- **Datos**: hoy se usan legajo, nombre, categoría y fecha de ingreso. ¿Se suman otros (DNI,
  CUIL, etc.)? Si son datos personales, quién los ve.
- **Bajas**: fecha de egreso en lugar de borrar; un legajo no se reutiliza.
- **Historial de categoría**: ¿se sigue generando la foto del padrón por período (`TM_PADRON`) a
  partir de la tabla propia, o se guarda el historial de cambios con vigencia?
- **Permisos**: ¿edita el Configurador o un rol nuevo (p. ej. "Administrador de personal")?
- **Corte**: migración única desde el esquema provisorio (misma base: `GRANT SELECT` +
  `INSERT … SELECT`), y retiro de `RRHH_ORACLE_*`, del botón "Sincronizar padrón" y de
  `padron-sync.js`.
- **Legajos**: ¿los asigna el sistema o se cargan a mano?
