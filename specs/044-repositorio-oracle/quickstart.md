# Quickstart: validar la feature 044 de punta a punta

Guía de **validación**, no de implementación. Referencias: [contratos](./contracts/), [modelo de datos](./data-model.md), [research](./research.md).
Los nombres de scripts son los que define el plan; existirán al terminar cada fase.

## Prerrequisitos

- Node 20+; `npm install` en la raíz (`oracledb` ya es dependencia).
- Una base Oracle donde crear el esquema: la de desarrollo (Docker, abajo) o una de prueba. **Nunca la de producción para probar.**
- Un respaldo de los datos actuales: tag `snapshot-pre-oracle-2026-11-24` y el zip de `data/` y `config/`.

## 1. Base de desarrollo (Oracle Free en Docker)

```powershell
copy docker\.env.example docker\.env        # completar ORACLE_PWD y DEV_ADMIN_PWD
docker compose -f docker/compose.yaml up -d
docker compose -f docker/compose.yaml logs -f db     # primera vez: 5-15 min hasta "DATABASE IS READY"
```
**Esperado**: la base responde en `localhost:1522/FREEPDB1` (la imagen Free trae la base precreada: ~1 minuto). Si `db:crear-esquema` da `ORA-01017`, falta el usuario `DEVADMIN`: correr `docker exec rs956-oracle-db bash /opt/oracle/scripts/setup/01_admin_dev.sh` (ver `db/README.md`).

## 2. Crear el esquema y la estructura (formas de vickyart)

```powershell
npm run db:crear-esquema      # deploy/db/00_crear_esquema.sql  (como DBA; idempotente)
npm run db:instalar           # 01_instalacion_inicial.sql + 02_actualizar_codigo.sql (aborta si ya hay tablas)
npm run db:verificar          # lista objetos y marca inválidos
```
**Esperado**: 11 tablas `TM_*` (12 cuando US2 agregue `TM_MIGRACION_ARCHIVOS`), 5 packages `VALID`, sin objetos inválidos
(`verificar.sql` falla si falta alguno). Re-ejecutar `db:instalar` falla con `ORA-20901` (guarda) y no borra datos.
Instalación nueva sin archivos que migrar: `npm run db:sembrar` carga la configuración inicial; una segunda corrida no cambia nada.
Los mismos `01`/`02` los corre el DBA con sqlcl/SQL*Plus (`docs/despliegue-bd.md`).

## 3. Pruebas de la capa de persistencia contra la base real (Principio IV)

```powershell
npm run db:probar             # scripts/probar-pkg-*.js (presentismo, fichadas, padron, vacaciones, configuracion)
node --test                   # suite normal: las pruebas con base se saltean si falta DB_EMPLEADOS_*
```
**Esperado**: todos los casos `✓`; el contrato de puertos pasa con el adaptador Oracle igual que con el de archivo.

## 4. US1 — Fichadas sin pérdida ni duplicados (SC-001)

1. Con el servicio apuntando a la base, correr un ciclo → las fichadas quedan en `TM_FICHADAS` (`PKG_FICHADAS.contar`).
2. Procesar dos veces el mismo lote → el total no cambia (`duplicadas` = N, `agregadas` = 0).
3. **Corte**: detener la base y correr un ciclo → el ciclo termina en `error` con `BASE_NO_DISPONIBLE`, **la memoria del reloj queda intacta**
   (el conteo del reloj no baja). Volver a levantar la base y correr otro ciclo → se guardan una sola vez.
4. Con un período **cerrado**, correr "Limpiar memoria del reloj" (feature 043) con fichadas de ese período → **no borra** y avisa cuántas quedaron sin guardar (R10).

## 5. US2 — Migración de datos existentes (SC-002, SC-003)

Sobre una **copia** de `data/` y `config/`:

```powershell
npm run db:migrar-archivos                       # ensayo (default): no escribe, solo informa
npm run db:migrar-archivos -- --aplicar          # importa
npm run db:migrar-archivos -- --aplicar          # segunda vez: 0 importados
npm run db:verificar-migracion                   # compara conteos archivos vs base por tipo de dato
```
**Esperado**: el informe muestra `archivos == base` en todos los tipos (períodos, correcciones, pausas, justificaciones, informes, fichadas, padrón,
vacaciones, configuración); la segunda corrida da `importados: 0` y `ya existían: N`; un archivo corrupto se lista sin frenar el resto; los archivos originales no cambian
(comparar hash antes/después).

## 6. Equivalencia de resultados (SC-004)

```powershell
npm run db:comparar-resultados     # calcula presentismo / resumen / informe de TODOS los períodos con ambos adaptadores
```
**Esperado**: 0 diferencias.

## 7. US3 — Concurrencia (SC-005)

1. Abrir la página Configuración › Motivos de ausencia en dos pestañas con rol Configurador.
2. Guardar un cambio en la primera; guardar otro en la segunda → **409** "Otro usuario modificó esta configuración", y lo guardado en la primera se conserva.
3. Mientras el servicio guarda fichadas, corregir un horario desde la web → ambas operaciones terminan bien.

## 8. US4 / US5 — Configuración, roles, despliegue

- Editar categorías, motivos, vacaciones y parámetros del reloj; reiniciar web y servicio → los valores se conservan. Un `.env` viejo con
  `FICHADAS_HOST` distinto al de la base produce un aviso al arrancar y se usa el de la base.
- Crear una migración de prueba **temporal** e idempotente (p. ej. `ALTER TABLE tm_configuracion ADD (nota_prueba VARCHAR2(20))`
  dentro de un chequeo de `user_tab_columns`, fuera del repositorio) y aplicarla dos veces con
  `npm run db:aplicar -- <ruta>` sobre un esquema de prueba → sin error y sin perder datos. Después, `npm run db:actualizar-codigo`
  termina con la verificación OK.

## 9. US6 — Retiro de archivos (SC-008)

Con la migración verificada y `PRESENTISMO_PERSISTENCIA` eliminada, renombrar `data/` y `config/*.json` → web, servicio y CLI funcionan igual;
`docs/presentismo.md`, `docs/despliegue-linux.md` y `.env.example` no mencionan los archivos como almacenamiento.

## Plan de reversión

Antes del corte: volver a `PRESENTISMO_PERSISTENCIA=archivo` (los archivos siguen intactos). Después del corte: restaurar el tag
`snapshot-pre-oracle-2026-11-24` y el zip de `data/` y `config/` (pierde lo escrito en la base desde el corte).
