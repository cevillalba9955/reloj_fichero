# Despliegue de la base de datos `DB_EMPLEADOS` (feature 044)

Desde la feature 044 el estado del sistema (períodos, fichadas, padrón, vacaciones,
configuración, roles y parámetros del servicio) vive en el esquema Oracle propio
`DB_EMPLEADOS`. Esta guía cubre crear el esquema, instalarlo, verificarlo y actualizarlo. El
despliegue de la aplicación (servicio de fichadas y web) sigue en
[`despliegue-linux.md`](despliegue-linux.md).

> **Regla de oro: la base primero.** Cada versión que cambie algo de `db/` se publica en este
> orden: migraciones → `02_actualizar_codigo.sql` → `verificar.sql` → **recién entonces** la
> aplicación (`deploy/actualizar.sh`). Una aplicación nueva contra una base vieja falla con
> errores de compilación o columnas inexistentes; una base nueva con la aplicación vieja sigue
> funcionando (los cambios de base son aditivos).

Los scripts `.sql` de `deploy/db/` están pensados para **sqlcl** (o SQL*Plus) y los corre el DBA,
**parado en la raíz del repositorio** (los `@@` son relativos). En desarrollo los mismos archivos
corren por Node (`npm run db:*`, ver §7).

> **Codificación**: los fuentes son UTF-8 y los packages tienen mensajes con acentos. Con
> **SQL*Plus**, antes de correr cualquier script: `export NLS_LANG=.AL32UTF8` (Linux) o
> `set NLS_LANG=.AL32UTF8` (Windows). Sin eso SQL*Plus no interpreta los archivos como UTF-8 y
> cada letra acentuada se graba como caracteres de reemplazo (se ven `??`); verificado en el
> Docker de desarrollo con `DUMP()`. sqlcl lee los archivos con la codificación de la JVM: si el
> sistema no está en UTF-8, `export JAVA_TOOL_OPTIONS=-Dfile.encoding=UTF-8` antes de `sql`.

## 1. Qué hay en el repositorio

| Archivo | Quién / cuándo | Qué hace |
|---|---|---|
| `deploy/db/00_crear_esquema.sql` | DBA, una vez | Crea el usuario `DB_EMPLEADOS` y sus privilegios. Idempotente |
| `deploy/db/01_instalacion_inicial.sql` | `DB_EMPLEADOS`, una vez | Tablas (`db/ddl/`) + packages (delega en `02`). **Aborta si ya hay tablas `TM_*`** |
| `deploy/db/02_actualizar_codigo.sql` | `DB_EMPLEADOS`, cada versión que cambie `db/plsql/` | Packages (`CREATE OR REPLACE`, no destructivo) + `verificar.sql` |
| `deploy/db/verificar.sql` | cualquiera, después de cada paso | Errores de compilación, objetos inválidos, tablas, filas y configuración cargada. Falla si algo falta |
| `deploy/db/migraciones/NNN_*.sql` | `DB_EMPLEADOS`, en orden, antes de `02` | Cambios de estructura sobre una base con datos ([reglas](../deploy/db/migraciones/README.md)) |
| `scripts/sembrar-configuracion.js` | una vez, instalación **nueva** sin archivos que migrar | Carga la configuración inicial (`npm run db:sembrar`) |

## 2. Crear el esquema (DBA, una sola vez)

Conectado al PDB de destino como un usuario con `CREATE USER`:

```bash
sql DBA@//host:1521/SERVICIO @deploy/db/00_crear_esquema.sql '<contraseña-de-DB_EMPLEADOS>'
```

Idempotente: si `DB_EMPLEADOS` ya existe solo re-emite los grants. No da acceso al padrón de
RRHH: esa lectura usa otro usuario (`RRHH_ORACLE_*`), de solo lectura.

## 3. Instalación inicial (una sola vez)

```bash
sql DB_EMPLEADOS@//host:1521/SERVICIO @deploy/db/01_instalacion_inicial.sql
```

**Esperado**: termina con `OK: 11 tablas, 5 packages válidos, sin errores de compilación ni
objetos inválidos`. Si se vuelve a correr, aborta con `ORA-20901 … ya tiene N tablas TM_*: la
instalación inicial las BORRARÍA` sin tocar nada.

Después, una de dos:

- **Hay archivos que migrar** (instalación existente que pasa de JSON a Oracle): la migración
  trae períodos, fichadas, padrón, vacaciones y la configuración de `config/*.json`
  (`npm run db:migrar-archivos`, ver la guía de la migración).
- **Instalación nueva**: `npm run db:sembrar` carga categorías, motivos de ausencia,
  vacaciones y roles desde `config/*.example.json` y los parámetros del servicio con sus
  valores por defecto. Solo agrega lo que falta (correrlo dos veces no cambia nada). Luego,
  en la página **Configuración › Reloj y servicio**, cargar la IP del reloj.

## 4. Actualizar una instalación con datos

En este orden:

1. **Respaldo** (export de `DB_EMPLEADOS` con Data Pump o el procedimiento del sitio).
2. **Migraciones pendientes**, en orden, cada una una vez (ver el registro en
   [`deploy/db/migraciones/README.md`](../deploy/db/migraciones/README.md)):
   ```bash
   sql DB_EMPLEADOS@//host:1521/SERVICIO @deploy/db/migraciones/NNN_descripcion.sql
   ```
3. **Código**: `sql DB_EMPLEADOS@//host:1521/SERVICIO @deploy/db/02_actualizar_codigo.sql`
   (termina corriendo `verificar.sql`).
4. **Aplicación**: `sudo deploy/actualizar.sh --base-actualizada` (ver §6).

Si la versión no trae cambios en `db/`, se saltean los pasos 2 y 3.

## 5. Verificar

```bash
sql DB_EMPLEADOS@//host:1521/SERVICIO @deploy/db/verificar.sql
```

Lista errores de compilación y objetos inválidos (deben quedar vacíos), los packages, las filas
por tabla y las claves de configuración cargadas. Falla (código de salida ≠ 0) con
`ORA-2091x` si hay errores, objetos inválidos o falta alguna tabla o package.

## 6. "La base primero" en `deploy/actualizar.sh`

`deploy/actualizar.sh` hace `git pull` y, si la versión nueva trae cambios en `db/` o
`deploy/db/`, **se detiene antes de reiniciar los servicios**, lista los archivos y deja una
marca (`.rs956-base-pendiente`). Aplicar lo que corresponda (§4) y volver a correrlo con:

```bash
sudo deploy/actualizar.sh --base-actualizada
```

Mientras la marca exista, cualquier corrida sin `--base-actualizada` vuelve a detenerse.

## 7. Desarrollo y pruebas (Node, sin sqlcl)

Los mismos archivos de `deploy/db/` corren por `oracledb` (el runner `scripts/_sqlrun.js`
expande los `@@`). Las variables `DB_EMPLEADOS_*` (y `DB_ADMIN_*` para crear el esquema) salen
del `.env` o de un archivo propio (`node --env-file=.env.db-dev …`).

| Comando | Equivale a |
|---|---|
| `npm run db:crear-esquema` | `00_crear_esquema.sql` (como `DB_ADMIN_USER`) |
| `npm run db:instalar` | `01_instalacion_inicial.sql` (aborta si ya hay tablas) |
| `npm run db:actualizar-codigo` | `02_actualizar_codigo.sql` |
| `npm run db:verificar` | `verificar.sql` |
| `npm run db:aplicar -- <archivo.sql>` | una migración o cualquier `.sql` |
| `npm run db:sembrar` | configuración inicial (solo lo que falta) |
| `npm run db:probar` | `scripts/probar-pkg-*.js` contra la base real (**borra datos de prueba**) |
| `npm run db:desplegar` | **DESTRUCTIVO**: recrea todas las tablas (solo Docker de desarrollo) |

Los que escriben o borran no corren contra una base que no sea local salvo que se confirme el
nombre del servicio: `npm run db:instalar -- --confirmar-base SERVICIO` (ver
`scripts/_conexion.js`).

## 8. Problemas frecuentes

| Síntoma | Causa / qué hacer |
|---|---|
| `ORA-20901 … ya tiene N tablas TM_*` | Se corrió `01` sobre una base instalada. No pasó nada: usar §4 |
| `ORA-20912 faltan tablas TM_*` en `verificar` | Falta una migración (o la instalación inicial) |
| `ORA-20913 faltan packages PKG_* válidos` | Correr `02_actualizar_codigo.sql`; si persiste, ver `user_errors` |
| La web responde 503 "No se puede conectar con la base de datos" | Base caída o `DB_EMPLEADOS_*` mal configuradas en el `.env` del servidor |
| La web dice "Falta la configuración … en la base" | Instalación nueva sin `db:sembrar` ni migración (§3) |
| El servicio de fichadas avisa `FICHADAS_HOST=… del entorno ya no se usa` | El `.env` tiene parámetros viejos: borrarlos y editarlos en la página Configuración |
