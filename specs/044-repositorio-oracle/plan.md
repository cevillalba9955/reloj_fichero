# Implementation Plan: Repositorio Oracle (persistencia total en `db_empleados`)

**Branch**: `044-repositorio-oracle` | **Date**: 2026-11-24 | **Spec**: [spec.md](./spec.md)

**Input**: Feature specification from `/specs/044-repositorio-oracle/spec.md`

## Summary

Mover todo el estado del sistema (períodos y sus ajustes, fichadas, padrón, vacaciones, configuración, roles y parámetros del servicio) de
archivos JSON a un esquema Oracle propio, `DB_EMPLEADOS`, **sin tocar el dominio**. Se escriben adaptadores Oracle (`src/db/`) detrás de los
puertos existentes (`PresentismoRepository`, `VacacionesRepository`, `FichadasProvider`, `EmployeeCategoryProvider`) que llaman, con
`node-oracledb` (pool, sin ORDS), a packages PL/SQL `PKG_*` de **solo persistencia**, siguiendo las formas de vickyart (tablas `TM_*`, token
`updated_at`, errores `-201xx`, `SAVEPOINT`, DDL de estado final + migraciones numeradas, scripts `00/01/02`, `probar-pkg-*`).
Lo que cambia respecto de hoy y está acotado en la investigación ([research.md](./research.md)):
objetos de dominio guardados como JSON junto a columnas de clave (R3); configuración leída por el dominio de forma síncrona resuelta con un
`ConfigStore` en memoria refrescado por token (R6); parámetros del servicio en la base con precedencia nueva (R7); un selector **transitorio**
`PRESENTISMO_PERSISTENCIA` para comparar y poder volver atrás hasta el corte (R11); migración idempotente por período (R12); y la corrección de un
riesgo hallado en la feature 043: fichadas de período cerrado omitidas + memoria del reloj borrada (R10).

## Technical Context

**Language/Version**: JavaScript (ES modules, Node 20+); PL/SQL (Oracle 19c+/26ai Free en desarrollo); React 18 + Vite + Ant Design en el frontend (cambios menores)

**Primary Dependencies**: `oracledb` ^6.5 (modo thin, ya instalado); Ant Design/Vitest existentes. Sin dependencias nuevas de runtime.

**Storage**: Oracle, esquema propio `DB_EMPLEADOS` (reemplaza `data/` y `config/*.json` y los campos editables de `.env`). El padrón de RRHH sigue siendo otra fuente, solo lectura.

**Testing**: `node --test` (unitarias y de contrato con conexión falsa, sin base), `scripts/probar-pkg-*.js` contra base real (Oracle Free en Docker), contrato de puertos parametrizado para correr también contra Oracle, `vitest` para el frontend, informe de equivalencia y de verificación de migración.

**Target Platform**: Linux (systemd: `rs956-web`, `rs956-fichadas`) y Windows para desarrollo.

**Project Type**: web-service (backend Node + frontend React) + servicio de fondo + CLI + scripts de base.

**Performance Goals**: pantallas típicas < 2 s (SC-006); volumen actual ~1,2 MB, ~500 empleados por período; sin tuning especial. Un `SELECT` de tokens por request (R6).

**Constraints**: el servicio de fichadas no debe perder fichadas ante una base caída (FR-006/R14); cero cambios en el dominio (FR-013); logs sin credenciales/biométricos (FR-019); migración sin modificar archivos (FR-012); ventana de migración con procesos detenidos.

**Scale/Scope**: 12 tablas, 5 packages (~45 procedimientos), 6 adaptadores JS, ~14 handlers/clientes tocados, 1 script de migración, 1 de comparación, ~7 scripts de despliegue/prueba, docs.

## Constitution Check

*GATE: Must pass before Phase 0 research. Re-check after Phase 1 design.* — Constitución **v2.0.0**.

| Principio | Evaluación | Resultado |
|---|---|---|
| **I. Frontend en componentes React** | Los cambios de UI se limitan al cliente de configuración (token + manejo de 409/412/503) y a quitar `controlPort`. La UI sigue sin hablar con Oracle: pasa por `/api`. | ✅ |
| **II. Repositorio Oracle aislado** | Todo SQL y toda llamada a package queda en `src/db/`; nada fuera importa `oracledb`. Credenciales `DB_EMPLEADOS_*` por entorno, fail-fast sin exponer valores. RRHH sigue solo lectura con credenciales distintas; la escritura es solo en `DB_EMPLEADOS`. | ✅ |
| **III. Protocolo del reloj aislado** | Sin cambios en `src/protocol/`. El borrado de memoria (043) se corrige en su orquestación (R10), no en el protocolo. | ✅ |
| **IV. Test-first en capas críticas** | Se escriben primero: contrato de puertos contra Oracle, `probar-pkg-*` por package y pruebas con conexión falsa de los adaptadores, antes de implementarlos. Las pruebas con base requieren Docker (CI sigue sin base). | ✅ (con la nota de CI) |
| **V. Observabilidad y datos sensibles** | `raw_hex` es el frame del protocolo (no biométrico); no se loguea. Errores sin credenciales ni cadena de conexión. `nombre` (dato personal) solo para mostrar. Logging de ciclos/sesiones sin cambios. | ✅ |
| **VI. Persistencia total en Oracle** | Es la feature que la implementa: esquema propio, `TM_*`, `PKG_*` sin lógica, token `updated_at`, `-201xx`, `SAVEPOINT`, DDL + migraciones, `node-oracledb` directo, excepción de arranque (`DB_EMPLEADOS_*`, puertos), indisponibilidad (no borrar memoria, reintento idempotente), migración idempotente. | ✅ |
| **Stack / Despliegue de BD** | `deploy/db/00/01/02` + migraciones; la base primero. | ✅ |
| **Flujo de revisión** | La PR de DDL/packages exige compilar y probar contra base real; el plan lo cubre con `db:probar` y `db:verificar`. | ✅ |
| **Flujo de Git** | Rama `044-repositorio-oracle` desde `main`; snapshot previo (tag + zip); la rama se elimina tras el merge. | ✅ |

**Re-evaluación posterior al diseño (Phase 1)**: sin violaciones nuevas. Dos puntos de diseño que rozan la letra del principio se justifican en *Complexity Tracking*.

## Project Structure

### Documentation (this feature)

```text
specs/044-repositorio-oracle/
├── plan.md              # Este archivo
├── research.md          # Phase 0: decisiones R1–R15
├── data-model.md        # Phase 1: 12 tablas TM_*, relaciones, integridad
├── quickstart.md        # Phase 1: validación de punta a punta
├── contracts/
│   ├── packages-plsql.md     # firmas y códigos -201xx de los 5 packages
│   ├── repositorios-js.md    # adaptadores src/db/, errores tipados, cableado
│   ├── web-api-cambios.md    # token/409/412/503, campo controlPort
│   └── env.md                # variables nuevas, mantenidas y retiradas
├── checklists/requirements.md
└── tasks.md             # Phase 2 (/speckit-tasks — NO lo crea este comando)
```

### Source Code (repository root)

```text
db/                              # NUEVO (forma de vickyart)
├── ddl/
│   ├── 01_periodos.sql              # TM_PERIODOS, correcciones, pausas, justificaciones, informes
│   ├── 02_fichadas.sql              # TM_FICHADAS
│   ├── 03_padron.sql                # TM_PADRON_PERIODO, TM_PADRON
│   ├── 04_vacaciones.sql            # TM_VACACIONES_LEGAJO, TM_VACACIONES_ASIGNACIONES
│   ├── 05_configuracion.sql         # TM_CONFIGURACION
│   └── 06_migracion.sql             # TM_MIGRACION_ARCHIVOS
├── plsql/
│   ├── pkg_presentismo.pks/.pkb
│   ├── pkg_fichadas.pks/.pkb
│   ├── pkg_padron.pks/.pkb
│   ├── pkg_vacaciones.pks/.pkb
│   └── pkg_configuracion.pks/.pkb
├── tests/                       # utPLSQL opcional (objetivo, como vickyart)
└── README.md                    # capa de datos: orden de despliegue, desviaciones

deploy/
├── db/
│   ├── 00_crear_esquema.sql         # DBA: usuario DB_EMPLEADOS + grants (idempotente)
│   ├── 01_instalacion_inicial.sql   # aborta si ya hay tablas
│   ├── 02_actualizar_codigo.sql     # CREATE OR REPLACE de los packages
│   ├── verificar.sql
│   └── migraciones/README.md        # registro de aplicadas (vacío al inicio)
└── actualizar.sh                    # EDITADO: recuerda "la base primero"

docker/
├── compose.yaml                 # Oracle Free (sin ORDS/APEX), copiado de vickyart
└── .env.example

scripts/                         # tooling (NO es dominio)
├── _sqlrun.js, _conexion.js, aplicar-sql.js, desplegar-db.js
├── probar-pkg-presentismo.js, -fichadas.js, -padron.js, -vacaciones.js, -configuracion.js
├── migrar-archivos-a-oracle.js, verificar-migracion.js, comparar-resultados.js
└── smoke-oracle-roster.js       # existente

src/
├── db/                          # ÚNICA capa con SQL / oracledb
│   ├── pool.js, config-empleados.js, errores.js
│   ├── oracle-presentismo-repository.js, oracle-fichadas-repository.js
│   ├── oracle-padron-repository.js, oracle-vacaciones-repository.js
│   ├── oracle-config-store.js
│   └── oracle-roster-*.js           # existentes, sin cambios (RRHH, solo lectura)
├── presentismo/adapters/        # file-* se RETIRAN en la fase final; in-memory queda para tests
├── cli/consulta-programada.js   # sink con { guardadas, omitidas }; parámetros desde la base
├── scheduling/scheduler.js      # no borra memoria si omitidas > 0 (R10)
├── web/wiring.js, api/*-handlers.js, router.js   # cableado por adaptador + refrescar ConfigStore
└── config/env-file.js           # se retira (reemplazado por ConfigStore)

frontend/src/
├── api/configuracion-client.js  # token + 409/412/503
└── components/Formulario*/Tabla* de Configuración   # token, aviso de conflicto, sin controlPort

tests/
├── unit/        # adaptadores con conexión falsa, errores tipados, config-empleados, ConfigStore, sink/scheduler
├── contract/    # presentismo-ports.contract.test.js parametrizado (archivo | oracle)
└── integration/ # servicio de fichadas con corte de base (conexión falsa)
```

**Structure Decision**: se mantiene la estructura actual (backend Node en `src/`, frontend en `frontend/`) y se agregan, siguiendo
vickyart, `db/` (DDL + PL/SQL), `deploy/db/` (despliegue de la base) y `docker/` (entorno de desarrollo). El código de acceso a Oracle se
concentra en `src/db/`, que ya existía para el padrón de RRHH.

## Phase 2 (resumen para `/speckit-tasks`)

Fases de entrega, ordenadas por dependencia y por prioridad de las historias del spec. Cada una termina con sus pruebas verdes y puede
revisarse por separado (todas detrás de `PRESENTISMO_PERSISTENCIA=archivo` hasta el corte):

1. **Fundación de base (US5)**: Docker de desarrollo, `00/01/02`, `_sqlrun.js`, `desplegar-db.js`, `verificar.sql`, `config-empleados.js`, `pool.js`, `errores.js`.
2. **Fichadas (US1, P1)**: `02_fichadas.sql`, `PKG_FICHADAS`, `oracle-fichadas-repository`, sink con `{guardadas, omitidas}`, regla de no borrar (R10), prueba de corte.
3. **Estado del período (US3)**: `01_periodos.sql`, `PKG_PRESENTISMO`, `oracle-presentismo-repository`, contrato de puertos contra Oracle, concurrencia con token.
4. **Padrón y vacaciones**: `PKG_PADRON`, `PKG_VACACIONES` y sus adaptadores; sincronización del padrón.
5. **Configuración, roles y parámetros (US4)**: `PKG_CONFIGURACION`, `ConfigStore`, handlers de Configuración con token, frontend, `controlPort` fuera de la página.
6. **Migración (US2)**: `migrar-archivos-a-oracle.js` (ensayo/aplicar), `verificar-migracion.js`, `comparar-resultados.js`; ejecución sobre copia y verificación SC-002/003/004.
7. **Corte y retiro (US6)**: eliminar `PRESENTISMO_PERSISTENCIA` y los adaptadores `file-*`, `env-file.js`; actualizar `docs/presentismo.md`, `docs/despliegue-linux.md`, `.env.example`, `deploy/actualizar.sh`; versión mayor (`package.json` 2.0.0) y tag.

## Complexity Tracking

| Punto de diseño | Por qué hace falta | Alternativa más simple descartada porque |
|---|---|---|
| Selector transitorio `PRESENTISMO_PERSISTENCIA` (R11) | Permite el informe de equivalencia (SC-004) y volver atrás sin restaurar nada hasta el corte; se elimina en la fase 7 | Reemplazo directo sin red: sin forma de comparar resultados ni de revertir rápido en un cambio de versión mayor |
| `ConfigStore` con snapshot en memoria (R6) | El dominio y la ACL leen configuración de forma **síncrona**; hacerlo async obligaría a tocar el dominio (viola FR-013) | Volver async el dominio: cambia decenas de llamadas y rompe "sin tocar el dominio"; TTL fijo: deja configuración vieja sin necesidad |
| Documento JSON junto a columnas de clave (R3) | Fidelidad del round-trip y equivalencia exacta de resultados | Normalizar todo: acopla el esquema a la forma actual de cada objeto y multiplica migraciones |
| Corrección de la feature 043 dentro de esta feature (R10) | El sink que se migra tiene un riesgo real de pérdida de fichadas con la limpieza de memoria | Dejarlo para otra feature: se migraría con el riesgo conocido |
