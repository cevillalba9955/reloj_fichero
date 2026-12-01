<!--
Sync Impact Report
==================
Version change: 1.2.0 → 2.0.0 (MAJOR: se invierte el Principio VI vigente)
Origen: issue #44 "repositorio Oracle" (feature 044-repositorio-oracle).
Modified principles:
  - II. Repositorio de Datos Oracle Aislado → amplía el alcance: además del padrón de RRHH (solo lectura),
    cubre el esquema propio `db_empleados` (lectura/escritura) con packages PL/SQL; el SQL y las
    llamadas a packages siguen confinados a `src/db/`.
  - IV. Test-First en Capas Críticas → los packages PL/SQL y los adaptadores Oracle entran en la capa
    crítica; se prueban contra una base real (scripts `probar-pkg-*`).
  - VI. "Persistencia por Niveles: Estado Operativo en Archivo, Liquidación en Oracle" →
    "Persistencia Total en Oracle (esquema `db_empleados`)". Reemplaza el modelo de dos niveles:
    el estado operativo YA NO vive en archivos JSON.
Added sections: none
Modified sections:
  - Stack Tecnológico y Restricciones (bullet "Persistencia" y nuevo "Despliegue de base de datos")
  - Flujo de Desarrollo y Revisión (PR que toca DDL/packages)
Removed sections: none (se eliminan la regla "no requiere base de datos" y la de "escritura en Oracle
  solo al cierre").
Consecuencias asumidas:
  - El servicio de fichadas y la web dependen de que Oracle esté disponible (ver VI, "Indisponibilidad").
  - Migración de los datos existentes de `data/` y `config/` mediante script idempotente.
Templates requiring updates:
  - .specify/templates/plan-template.md ✅ no change needed (Constitution Check gate is derived dynamically from this file)
  - .specify/templates/spec-template.md ✅ no change needed (no persistence-specific references)
  - .specify/templates/tasks-template.md ✅ no change needed (no persistence-specific references)
  - .specify/templates/checklist-template.md ✅ no change needed (no persistence-specific references)
Docs con referencias obsoletas — CORREGIDOS en la feature 044 (US6, 2026-12-01):
  - docs/presentismo.md ✅ (almacenamiento y configuración en DB_EMPLEADOS; informe de cierre en TM_INFORMES_CIERRE)
  - docs/despliegue-linux.md ✅ (base primero, DB_EMPLEADOS_*, sin data/ ni config/ escribibles)
  - .env.example ✅ (solo arranque y conexión; retiradas PRESENTISMO_REPO_DIR, *_CONFIG, FICHADAS_* editables)
  - deploy/*.service, deploy/instalar.sh ✅ (ReadWritePaths solo logs/; exige DB_EMPLEADOS_*)
Follow-up TODOs: none
-->

# RS956 Fichaje Constitution

## Core Principles

### I. Arquitectura Frontend basada en Componentes (React)
Toda interfaz de usuario se construye como componentes funcionales de React con
hooks. Los componentes de presentación (UI pura) se mantienen separados de la
lógica de negocio y del acceso a datos/estado; el estado que se comparte entre
pantallas se gestiona de forma centralizada (context/store), no mediante prop
drilling extenso. Ningún componente de UI llama directamente a Oracle DB ni al
driver del reloj biométrico: siempre pasa por servicios/API intermedios.

**Rationale**: separar presentación de lógica de negocio y de integración es lo
que permite testear, reemplazar o escalar cada capa (UI, servicios, drivers)
sin que un cambio en una rompa las otras.

### II. Repositorio de Datos Oracle Aislado
Todo acceso a la base de datos Oracle (padrón de RRHH, estado y registros propios
del sistema, etc.) DEBE pasar por una capa de repositorio/DAO dedicada
(`src/db/`). Ninguna sentencia SQL cruda ni llamada a un package PL/SQL se
escribe fuera de esa capa. Las credenciales y cadenas de conexión se gestionan
vía variables de entorno o un gestor de secretos; nunca se hardcodean ni se
versionan en el repositorio. El acceso se otorga con el mínimo privilegio
necesario: el **padrón de RRHH** se accede siempre con un usuario/vista de **solo
lectura**; la **escritura** ocurre únicamente contra el esquema propio
`db_empleados` (Principio VI), con credenciales propias distintas de las de RRHH.

**Rationale**: aislar el acceso a datos permite testear con mocks, auditar
qué se consulta contra el sistema de la empresa, y evita fugas de
credenciales o SQL disperso y difícil de mantener.

### III. Protocolo del Reloj Biométrico Prosoft RS956 Documentado y Aislado (NON-NEGOTIABLE)
Dado que el fabricante no provee documentación ni conexión directa, el
protocolo de comunicación con el reloj biométrico Prosoft RS956 fue (y sigue
siendo) inferido observando tráfico real. Como consecuencia:
- Toda esta lógica DEBE vivir en un módulo adaptador/driver dedicado,
  completamente aislado del resto del sistema; ningún detalle del protocolo
  (framing, comandos, códigos de error) se filtra hacia la UI o la capa de
  negocio.
- Cada campo, comando o estructura inferida DEBE documentarse en el propio
  repositorio (formato, offsets, ejemplos de tráfico capturado que lo
  respaldan).
- Las capturas de tráfico que sustentan el protocolo se conservan como
  fixtures versionados; no se descartan sin dejar constancia del motivo.
- Un cambio de firmware o modelo del dispositivo exige re-validar el
  protocolo contra tráfico real actualizado antes de confiar en el driver.

**Rationale**: un protocolo reverse-engineered es inherentemente frágil y no
tiene garantía de estabilidad del fabricante. Aislarlo y documentarlo evita
que un cambio del dispositivo rompa toda la aplicación y preserva el
conocimiento adquirido para el equipo, en vez de que viva solo en la memoria
de quien lo investigó.

### IV. Test-First en Capas Críticas (Protocolo y Datos)
Antes de implementar el parser/driver del protocolo RS956, cualquier
método del repositorio Oracle o cualquier package PL/SQL de `db_empleados`, se
DEBEN escribir tests (unitarios y de contrato) usando capturas de tráfico real o
fixtures de datos como base; ciclo Red-Green-Refactor obligatorio en estas dos
capas. Los packages PL/SQL se prueban además contra una base Oracle real
(scripts `scripts/probar-pkg-*.js`), no solo contra fakes. La UI puede seguir
un enfoque de testing más flexible, pero los flujos de fichaje (marcado de
entrada/salida y su reflejo en Oracle) DEBEN tener cobertura end-to-end.

**Rationale**: dada la fragilidad del protocolo inferido y el impacto de los
datos de asistencia sobre nómina y cumplimiento legal, un error silencioso en
estas capas es inaceptable; el testing debe detectar regresiones antes de que
lleguen a producción.

### V. Observabilidad y Protección de Datos Sensibles
Toda operación de lectura/escritura de fichajes y toda comunicación con el
reloj biométrico DEBEN loguearse de forma estructurada (correlacionable por
dispositivo, empleado y timestamp) para poder diagnosticar fallos de un
protocolo no documentado oficialmente. Los logs NUNCA exponen datos
biométricos crudos (templates de huella, imágenes) ni credenciales de Oracle
o del dispositivo. Los datos personales y biométricos se tratan bajo
principios de minimización (solo se persiste lo necesario) y almacenamiento
seguro.

**Rationale**: los datos biométricos son sensibles y pueden tener alcance
legal/regulatorio; a la vez, el protocolo no documentado exige trazabilidad
suficiente para depurar fallos sin comprometer la privacidad de las personas.

### VI. Persistencia Total en Oracle (esquema `db_empleados`)

TODO el almacenamiento del sistema vive en un **esquema Oracle propio y dedicado,
`db_empleados`**, creado y administrado por este sistema, distinto del
usuario/vista de solo lectura del padrón de RRHH y con credenciales propias de
escritura. Los archivos JSON locales dejan de ser fuente de verdad y se
**reemplazan**. Quedan en la base:

- el estado por período (calendario y reclasificaciones, correcciones, pausas,
  justificaciones, informe de cierre) y las fichadas (incluido el `rawHex`, el frame
  de 20 bytes del protocolo, nunca datos biométricos);
- el snapshot del padrón y los datos por legajo (vacaciones: saldo, movimientos,
  asignaciones);
- la configuración funcional (categorías y modalidades, motivos de ausencia,
  configuración de vacaciones), los roles y los parámetros editables del servicio.

Formas de trabajo (adoptadas del proyecto vickyart):
- **Tablas** `TM_*` del esquema propio; **packages PL/SQL** `PKG_*` de **solo
  persistencia y lectura**: sin reglas de negocio ni cálculo (esas viven en el
  dominio JS).
- **Concurrencia optimista** con token `updated_at` mantenido por trigger; los
  errores de los packages usan códigos `-200xx` que el repositorio traduce a errores
  tipados / HTTP; las operaciones de varias filas son todo o nada (`SAVEPOINT`).
- **DDL** de estado final en `db/ddl/` (puede empezar con `DROP TABLE`: solo para
  instalación desde cero); un cambio sobre tablas ya desplegadas es una
  **migración incremental** numerada e idempotente en `deploy/db/migraciones/`, sin
  `DROP TABLE` ni pérdida de datos sin respaldo documentado.
- **Acceso** con `node-oracledb` directo desde el backend Node (sin ORDS), detrás de
  los puertos del dominio (`PresentismoRepository`, `VacacionesRepository`, archivo de
  fichadas, etc.). Cambiar el almacenamiento no toca el dominio.

Reglas:
- **Excepción de arranque**: usuario, contraseña y cadena de conexión de Oracle, y
  los puertos/rutas necesarios para arrancar los procesos, permanecen en variables de
  entorno; no pueden residir en la base a la que sirven.
- **Indisponibilidad de Oracle**: el servicio de fichadas NO DEBE perder fichadas por
  una caída de la base. Como el reloj conserva en memoria lo no borrado, un ciclo cuya
  persistencia falla se registra como error y NO borra la memoria del reloj; el
  siguiente ciclo reintenta (la deduplicación por `rawHex` hace el reintento
  idempotente). La web responde con error explícito (no con datos viejos).
- **Migración de datos existentes**: los archivos de `data/` y `config/` se importan
  con un script idempotente (re-ejecutable sin duplicar), antes de retirar los
  adaptadores de archivo.
- Minimización (Principio V): se persiste solo lo que el sistema necesita; los logs
  no incluyen credenciales ni datos biométricos.

**Rationale**: concentrar el estado en una base transaccional elimina la
corrupción y el desorden de archivos sueltos, habilita concurrencia segura entre el
servicio de fichadas y la web, respaldo y auditoría centralizados, y es consistente con el
resto de los sistemas de la empresa (vickyart). El costo asumido es la dependencia
de la disponibilidad de Oracle, mitigada por la regla de no borrar la memoria del
reloj ante fallos.

## Stack Tecnológico y Restricciones

- **Frontend**: JavaScript con React.
- **Integración con hardware**: capa intermedia (servicio backend) responsable
  de hablar el protocolo propietario del RS956 y exponer una API estable
  hacia el frontend; el frontend nunca abre la conexión al reloj
  directamente.
- **Persistencia** (Principio VI): todo el almacenamiento en el esquema Oracle propio
  `db_empleados` (tablas `TM_*`, packages `PKG_*` de solo persistencia), accedido con
  `node-oracledb` desde `src/db/`. El padrón de RRHH se accede por separado, solo
  lectura (Principio II). Sin archivos JSON como fuente de verdad.
- **Despliegue de base de datos**: scripts en `deploy/db/` (`00` esquema y grants, `01`
  instalación inicial, `02` actualizar código/packages, migraciones numeradas en
  `deploy/db/migraciones/`); cuando un cambio toca la web y la base, **la base primero**.
- **Versionado del protocolo**: el adaptador del RS956 y sus fixtures de
  tráfico se versionan junto con el código; cualquier cambio de
  interpretación del protocolo se documenta en un changelog propio del
  módulo adaptador.

## Flujo de Desarrollo y Revisión

- Toda PR que modifique el adaptador del protocolo RS956 requiere revisión de
  al menos una persona familiarizada con la documentación del protocolo
  existente.
- Toda PR que modifique la capa de repositorio Oracle, el DDL o un package PL/SQL
  requiere verificar que no haya SQL fuera de `src/db/`, que no haya credenciales
  hardcodeadas, que no entró lógica de negocio a los packages, y que se compiló y
  probó contra una base Oracle real (no solo con fakes). La PR indica si el despliegue
  exige una migración y el orden respecto de `02_actualizar_codigo.sql`.
- Nuevas capturas de tráfico usadas para ampliar o corregir el protocolo se
  agregan como fixtures versionados junto con los tests que las ejercitan.
- Los flujos críticos (marcado de fichaje, sincronización con Oracle) no se
  mergean sin la cobertura de test exigida por el Principio IV.

## Flujo de Git (main / feat / worktree)

- **`main`**: rama estable y protegida. Solo recibe cambios ya revisados
  (merge de una rama de feature); nunca se commitea directo contra `main`.
- **Ramas de feature (`feat/<slug>`, o `NNN-slug` para features generadas por
  spec-kit)**: todo desarrollo nuevo (feature o fix no trivial) vive en su
  propia rama, creada desde `main` actualizado, con nombre descriptivo del
  alcance (slug corto en minúsculas, separado por guiones).
- **Worktrees (`git worktree add`)**: para trabajar en paralelo sobre más de
  una rama sin perder el estado de la rama activa (por ejemplo, una
  investigación exploratoria mientras sigue en curso el desarrollo de la
  feature principal), se usa un worktree dedicado en vez de alternar con
  `checkout`. Cada worktree vive en su propio directorio y en su propia
  rama; no se comparte una misma rama entre dos worktrees activos al mismo
  tiempo.
- Todo hallazgo o corrección hecha en un worktree que sea relevante para la
  rama en la que se sigue trabajando activamente DEBE integrarse de forma
  explícita (merge, cherry-pick, o port manual documentado) antes de darse
  por resuelto — no debe quedar aislado en el worktree indefinidamente sin
  que el resto del trabajo se entere de que existe.
- Ramas de feature y sus worktrees se eliminan una vez mergeados a `main`;
  no se acumulan ramas obsoletas sin uso.

**Rationale**: este proyecto ya pagó el costo de no aplicar esta regla — una
corrección de decodificación de fichadas (fecha/hora/legajo) se resolvió por
completo en un worktree paralelo y nunca se integró a la rama de trabajo
activa, que durante días siguió operando (y documentando) sobre hipótesis ya
refutadas en la otra rama. Un flujo explícito de integración evita que el
conocimiento quede aislado en una rama que nadie vuelve a mirar.

## Governance

Esta constitución prevalece sobre cualquier otra práctica, convención o
documentación en conflicto dentro del proyecto. Las enmiendas requieren:
documentar el cambio propuesto, justificar el motivo, incrementar la versión
según semver (MAJOR: incompatibilidad o eliminación de principios; MINOR:
principio o sección nueva o expansión material de guía existente; PATCH:
aclaraciones o correcciones no semánticas), y propagar el impacto a las
plantillas dependientes (`plan-template.md`, `spec-template.md`,
`tasks-template.md`, `checklist-template.md`) cuando corresponda.

Toda PR y toda revisión de código DEBEN verificar el cumplimiento de estos
principios. Cualquier complejidad que los viole debe justificarse
explícitamente (ver `Complexity Tracking` en el plan) o rechazarse. La guía
operativa de desarrollo en tiempo de ejecución (si existe un `README.md` o
`CLAUDE.md` en el repositorio) debe mantenerse alineada con estos principios.

**Version**: 2.0.0 | **Ratified**: 2026-07-02 | **Last Amended**: 2026-11-24
