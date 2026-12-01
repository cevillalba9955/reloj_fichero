# Migraciones de estructura y datos de `DB_EMPLEADOS` (producción)

Los DDL de [`db/ddl/`](../../../db/ddl/) describen el **estado final** de cada tabla y empiezan
con `DROP TABLE`: sirven para una instalación desde cero (`01_instalacion_inicial.sql`) y para
el Docker de desarrollo, **nunca** para actualizar una base con datos.

Cuando una versión cambia una tabla que ya existe en producción (columna nueva, constraint,
índice, tabla nueva, datos semilla…), además de actualizar el DDL de `db/ddl/` se agrega acá
una migración incremental:

```
deploy/db/migraciones/
  NNN_descripcion-corta.sql     p. ej. 001_columna-origen-fichada.sql
```

## Reglas (las mismas de vickyart)

1. **Numeración correlativa** (`001`, `002`, …); se aplican **en orden**, conectado como
   `DB_EMPLEADOS`.
2. **Sin `DROP TABLE`** ni nada que pierda datos sin un respaldo previo documentado en el
   propio archivo (`tests/unit/despliegue-db.test.js` rechaza cualquier `DROP TABLE` fuera de
   `db/ddl/`).
3. **Idempotentes**: chequear `user_tables` / `user_tab_columns` / `user_constraints` /
   `user_indexes` antes de cada `CREATE` / `ALTER`, para que re-ejecutarlas por error no rompa
   ni duplique.
4. **Cabecera** con: feature de origen, qué cambia, si requiere ventana (bloqueo de tabla) y
   cómo verificar.
5. Terminan con `COMMIT;` si tocan datos.
6. **Antes de `02_actualizar_codigo.sql`**: los packages nuevos suelen depender de la
   estructura nueva. Orden completo de una actualización en
   [`docs/despliegue-bd.md`](../../../docs/despliegue-bd.md) §4: migraciones → `02` → `verificar`
   → recién entonces la aplicación (`deploy/actualizar.sh`).

Plantilla mínima de un cambio idempotente:

```sql
-- NNN_descripcion.sql — feature XXX: <qué cambia>. Sin ventana. Verificar: <consulta>.
WHENEVER SQLERROR EXIT FAILURE ROLLBACK
DECLARE
  n NUMBER;
BEGIN
  SELECT COUNT(*) INTO n FROM user_tab_columns WHERE table_name = 'TM_X' AND column_name = 'NUEVA';
  IF n = 0 THEN
    EXECUTE IMMEDIATE 'ALTER TABLE tm_x ADD (nueva VARCHAR2(20))';
  END IF;
END;
/
COMMIT;
```

Para aplicarla en desarrollo: `npm run db:aplicar -- deploy/db/migraciones/NNN_descripcion.sql`.
En producción la corre el DBA con sqlcl: `sql DB_EMPLEADOS@//host:1521/SERVICIO @deploy/db/migraciones/NNN_descripcion.sql`.

## Registro de aplicadas

Anotar al aplicarlas en producción (fecha, quién, base).

| Migración | Aplicada en producción | Por | Notas |
|---|---|---|---|
| — | — | — | (todavía no hay migraciones: la instalación inicial es `01_instalacion_inicial.sql`) |
