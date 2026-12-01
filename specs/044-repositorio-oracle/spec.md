# Feature Specification: Repositorio Oracle (persistencia total en `db_empleados`)

**Feature Branch**: `044-repositorio-oracle`

**Created**: 2026-11-24

**Status**: Implemented (v2.0.0, 2026-12-01)

**Input**: User description: "Issue #44 «repositorio Oracle»: mover TODO el almacenamiento del sistema a la base Oracle, en un esquema dedicado `db_empleados`, reemplazando los archivos JSON." Decisión de arquitectura ya tomada y asentada en la constitución v2.0.0 (Principio VI). Snapshot previo al cambio: tag `snapshot-pre-oracle-2026-11-24` y zip de `data/` y `config/`.

## Clarifications

### Session 2026-11-24

- Q: ¿Qué pasa con las fichadas que llegan para un período ya cerrado? → A: Se siguen rechazando (el período cerrado no cambia) y NO se borra la memoria del reloj mientras haya fichadas sin guardar; se informa cuántas son.
- Q: Si dos usuarios editan días distintos del mismo calendario a la vez, ¿conflicto o fusión? → A: Conflicto: el segundo recibe el aviso, la pantalla recarga el calendario y repite su cambio; no hay fusión automática.

## User Scenarios & Testing *(mandatory)*

### User Story 1 - Las fichadas del reloj nunca se pierden (Priority: P1)

El servicio de fichadas descarga las marcaciones del reloj y las guarda en la base
corporativa. Si la base no responde durante un ciclo, el sistema no da por procesadas
esas fichadas: el reloj conserva su memoria y el ciclo siguiente las vuelve a intentar
sin duplicarlas.

**Why this priority**: las fichadas son el dato de origen de la asistencia y de la
liquidación; perderlas o duplicarlas es el peor resultado posible de esta migración.

**Independent Test**: con la base disponible, correr un ciclo y comprobar que las
fichadas quedan guardadas; luego cortar la base, correr otro ciclo y comprobar que
(a) se registra el error, (b) la memoria del reloj no se borra, y (c) al volver la
base, el ciclo siguiente guarda las fichadas pendientes exactamente una vez.

**Acceptance Scenarios**:

1. **Given** fichadas nuevas en el reloj y la base disponible, **When** corre un ciclo, **Then** todas quedan guardadas y consultables.
2. **Given** la base no responde durante un ciclo, **When** el ciclo intenta guardar, **Then** el ciclo se registra como error y no se borra nada de la memoria del reloj.
3. **Given** un ciclo fallido previo, **When** la base vuelve y corre el siguiente ciclo, **Then** las fichadas pendientes se guardan una sola vez (sin duplicados).
4. **Given** el mismo lote de fichadas procesado dos veces, **Then** la base contiene cada fichada una sola vez.
5. **Given** la acción de limpiar la memoria del reloj (feature 043), **When** la base no responde, **Then** no se borra nada.
6. **Given** fichadas del reloj que corresponden a un período cerrado, **When** corre un ciclo, **Then** no se guardan (el período cerrado no cambia), se informa cuántas quedaron sin guardar y siguen en el reloj.
7. **Given** fichadas sin guardar por período cerrado, **When** se pide limpiar la memoria del reloj, **Then** no se borra nada y el mensaje indica cuántas fichadas quedaron sin guardar.

---

### User Story 2 - Migración de los datos existentes sin pérdida (Priority: P1)

El responsable ejecuta una migración única que importa a la base todo lo que hoy está
en archivos (períodos, fichadas, padrón, vacaciones, configuración y roles). La
migración puede repetirse sin duplicar datos y termina con un informe que compara lo
leído de los archivos contra lo cargado en la base.

**Why this priority**: sin los datos históricos cargados, la migración no puede
ponerse en producción; los períodos cerrados y los saldos de vacaciones son
irrecuperables si se pierden.

**Independent Test**: sobre una copia de `data/` y `config/`, ejecutar la migración
dos veces y verificar que los conteos de la base coinciden con los de los archivos y
que la segunda corrida no agrega nada.

**Acceptance Scenarios**:

1. **Given** los archivos actuales, **When** se ejecuta la migración, **Then** cada período, fichada, corrección, pausa, justificación, informe de cierre, saldo y movimiento de vacaciones, ítem de configuración y rol queda en la base.
2. **Given** una migración ya ejecutada, **When** se ejecuta de nuevo, **Then** no se crean duplicados y el informe lo indica.
3. **Given** un archivo ilegible o corrupto, **When** corre la migración, **Then** se informa cuál es y qué no se importó, sin abortar el resto ni dejar datos a medias.
4. **Given** la migración terminada, **Then** el informe muestra, por tipo de dato, cantidad en archivos vs. cantidad en la base y marca cualquier diferencia.
5. **Given** que la migración se interrumpe a mitad de camino, **When** se vuelve a ejecutar, **Then** se completa sin duplicar lo ya importado.

---

### User Story 3 - La web y el servicio trabajan juntos sin pisarse (Priority: P1)

Varias personas usan la web (corrigen horarios, justifican ausencias, asignan
vacaciones) mientras el servicio de fichadas escribe en paralelo. Si dos personas
editan el mismo registro, la segunda recibe un aviso de conflicto en lugar de pisar
silenciosamente el cambio de la primera.

**Why this priority**: con archivos esto era un riesgo latente; al compartir una base,
la concurrencia pasa a ser la condición normal de uso.

**Independent Test**: abrir el mismo registro desde dos sesiones, guardar en una y
luego en la otra: la segunda debe ser rechazada con un mensaje de conflicto, sin
alterar lo guardado por la primera.

**Acceptance Scenarios**:

1. **Given** dos usuarios que cargaron el mismo registro, **When** ambos intentan guardar cambios, **Then** el primero se guarda y el segundo recibe un aviso de conflicto sin pérdida del primer cambio.
2. **Given** el servicio guardando fichadas, **When** un usuario corrige el horario de un empleado del mismo período, **Then** ambas operaciones se completan sin interferirse.
3. **Given** una operación que modifica varios registros a la vez (p. ej. cierre de período), **When** falla a mitad de camino, **Then** no queda ningún cambio parcial.
4. **Given** un período cerrado, **When** alguien intenta modificarlo, **Then** el sistema lo rechaza con el mismo mensaje que hoy.
5. **Given** dos usuarios que reclasifican días **distintos** del mismo calendario a la vez, **When** ambos guardan, **Then** el primero se guarda y el segundo recibe el aviso de conflicto, la pantalla recarga el calendario y puede repetir su cambio (no hay fusión automática).

---

### User Story 4 - Configuración, roles y parámetros editables en la base (Priority: P2)

Las pantallas de Configuración (parámetros del reloj y del servicio, motivos de
ausencia, categorías y modalidades, configuración de vacaciones) y la asignación de
roles guardan y leen sus datos de la base, no de archivos. El comportamiento visible
de cada pantalla no cambia.

**Why this priority**: completa la eliminación de archivos como fuente de verdad, pero
el sistema puede operar con las fichadas y los períodos en la base antes de migrar
esta parte.

**Independent Test**: editar cada parte de la configuración desde la página, reiniciar
los procesos y comprobar que los valores se conservan.

**Acceptance Scenarios**:

1. **Given** una modificación en la página Configuración, **When** se guarda, **Then** el valor queda en la base y se conserva tras reiniciar.
2. **Given** los roles configurados, **When** un usuario accede con un rol, **Then** las restricciones de acceso (Lector / Editor / Configurador) se aplican igual que antes.
3. **Given** los parámetros necesarios para llegar a la base (usuario, contraseña, cadena de conexión) y los puertos de los procesos, **Then** siguen definidos en el entorno de cada proceso y no se guardan en la base.
4. **Given** una edición simultánea de la misma configuración, **Then** rige la misma regla de conflicto de la historia 3.

---

### User Story 5 - Instalar y actualizar la base de forma reproducible (Priority: P2)

El responsable de sistemas puede crear el esquema desde cero, cargar la estructura
inicial, actualizar el código de la base y aplicar cambios futuros mediante pasos
numerados y documentados, siempre antes de publicar la nueva versión de la aplicación.

**Why this priority**: sin un procedimiento repetible, los entornos de desarrollo,
prueba y producción divergen.

**Independent Test**: en una base vacía, ejecutar los pasos documentados en orden y
verificar que el sistema arranca y pasa las pruebas contra la base; repetir los pasos
de actualización sobre una base con datos y verificar que no se pierde nada.

**Acceptance Scenarios**:

1. **Given** una base vacía, **When** se ejecutan los pasos de instalación en orden, **Then** el esquema queda listo y verificable.
2. **Given** una base con datos, **When** se aplica un cambio posterior, **Then** se hace por una migración numerada que conserva los datos y puede re-ejecutarse sin error.
3. **Given** un cambio que afecta a la base y a la aplicación, **Then** la documentación indica que la base se actualiza primero.
4. **Given** el esquema instalado, **Then** hay una verificación que lista qué objetos existen y si alguno está inválido.

---

### User Story 6 - Retiro definitivo de los archivos de datos (Priority: P3)

Una vez migrados y verificados los datos, el sistema deja de leer y escribir los
archivos de estado, y la documentación y los ejemplos de configuración reflejan el
nuevo funcionamiento.

**Why this priority**: es la limpieza final; solo es seguro hacerla cuando todo lo
anterior está verificado.

**Independent Test**: con los archivos de `data/` movidos fuera del proyecto, el
sistema completo funciona igual y la documentación no menciona los archivos como
fuente de datos.

**Acceptance Scenarios**:

1. **Given** el sistema en producción sobre la base, **When** se renombra `data/`, **Then** nada deja de funcionar.
2. **Given** la documentación de presentismo y de despliegue, **Then** ya no describe a los archivos JSON como almacenamiento y explica el nuevo despliegue.
3. **Given** el archivo de ejemplo de variables de entorno, **Then** lista solo lo necesario para arrancar y conectarse, sin las rutas de archivos retiradas.

---

### Edge Cases

- La base no está disponible al **arrancar** un proceso (servicio de fichadas o web): el proceso informa el motivo claramente y no opera con datos desactualizados.
- La base cae **en medio** de una operación de varias filas: no queda ningún cambio parcial.
- Llegan fichadas de un período cerrado: se rechazan sin alterar el período, permanecen en el reloj, se informa la cantidad y el reloj no se limpia hasta que no haya fichadas sin guardar (la memoria del reloj no se vacía sola, así que no se pierden).
- Se migran fichadas que ya existen en la base (re-ejecución): no se duplican.
- Un archivo de `data/` tiene un formato antiguo o campos faltantes: se informa y se continúa con el resto.
- El padrón de RRHH no responde: se mantiene el comportamiento actual de error explícito, sin afectar al almacenamiento propio.
- Dos procesos intentan crear el mismo calendario de período a la vez: solo uno lo crea; el otro lo ve.
- La ventana de migración: mientras se migra, el sistema no debe escribir en archivos ni en la base desde otra instancia.
- Reversión: ante un problema grave existe el snapshot previo (tag y zip) para volver al estado anterior.

## Requirements *(mandatory)*

### Functional Requirements

- **FR-001**: Todo el estado del sistema DEBE almacenarse en un esquema propio y dedicado de la base corporativa (`db_empleados`), administrado por este sistema, con credenciales propias de escritura y distinto del acceso de solo lectura al padrón de RRHH.
- **FR-002**: Deben pasar a la base: calendarios y reclasificaciones, correcciones, pausas, justificaciones, informes de cierre, fichadas (incluido su registro crudo de 20 bytes), snapshot del padrón, vacaciones (saldo, movimientos y asignaciones), configuración funcional (categorías y modalidades, motivos de ausencia, configuración de vacaciones), roles y parámetros editables del servicio.
- **FR-003**: Los archivos JSON DEBEN dejar de ser fuente de verdad y, tras la verificación de la migración, el sistema NO DEBE leerlos ni escribirlos.
- **FR-004**: Las credenciales y la cadena de conexión a la base, y los puertos de los procesos, DEBEN seguir definidos en el entorno de cada proceso y NO DEBEN almacenarse en la base.
- **FR-005**: Una fichada DEBE quedar guardada exactamente una vez, identificada por su registro crudo; procesar el mismo lote repetidas veces NO DEBE crear duplicados.
- **FR-006**: Si el guardado en la base falla durante un ciclo del servicio, el sistema DEBE registrar el error, NO DEBE borrar la memoria del reloj y DEBE reintentar en el ciclo siguiente.
- **FR-007**: La acción de limpiar la memoria del reloj (feature 043) DEBE mantener su garantía de no borrar nada si las fichadas no se guardaron correctamente en la base, **incluidas las fichadas rechazadas por pertenecer a un período cerrado**: mientras exista al menos una fichada sin guardar, la limpieza NO DEBE borrar y DEBE informar cuántas son.
- **FR-008**: Cuando la base no esté disponible, la web DEBE responder con un error explícito y comprensible; NO DEBE mostrar datos desactualizados como si fueran vigentes.
- **FR-009**: La edición de un registro compartido DEBE detectar cambios concurrentes y rechazar el guardado en conflicto con un aviso, sin pisar el cambio previo. El calendario de un período es un único registro: dos ediciones concurrentes sobre él entran en conflicto aunque toquen días distintos (sin fusión automática).
- **FR-010**: Las operaciones que modifican varios registros DEBEN ser de todo o nada.
- **FR-011**: DEBE existir una migración que importe los datos existentes de `data/` y `config/`; DEBE ser idempotente (re-ejecutable sin duplicar), tolerar archivos defectuosos informándolos, y terminar con un informe de conteos archivos vs. base por tipo de dato.
- **FR-012**: La migración NO DEBE modificar ni borrar los archivos originales.
- **FR-013**: El acceso del dominio de presentismo a los datos DEBE mantenerse a través de los mismos puertos actuales, de modo que las reglas de negocio (cálculo de jornada, presentismo, resúmenes, informes) no cambien de comportamiento: los resultados calculados para los mismos datos DEBEN ser idénticos antes y después.
- **FR-014**: La base DEBE poder instalarse desde cero y actualizarse sobre una base con datos mediante pasos documentados y numerados, aplicados antes de publicar la nueva versión de la aplicación; los cambios sobre una base con datos NO DEBEN perder información.
- **FR-015**: DEBE existir una verificación del esquema instalado y pruebas automáticas que se ejecuten contra una base real (no solo con simulaciones) para la capa de persistencia.
- **FR-016**: Los roles de acceso (Lector, Editor, Configurador) y sus restricciones DEBEN seguir funcionando igual que antes.
- **FR-017**: El padrón de RRHH DEBE seguir accediéndose solo en lectura y con credenciales distintas de las del esquema propio.
- **FR-018**: Tras el retiro de los archivos, la documentación de presentismo y de despliegue y el archivo de ejemplo de variables de entorno DEBEN reflejar el nuevo funcionamiento.
- **FR-019**: Los registros de actividad (logs) NO DEBEN incluir credenciales ni datos biométricos.

### Key Entities

- **Período**: mes de liquidación con su calendario, estado (abierto/cerrado) y reclasificaciones de días.
- **Corrección / Pausa / Justificación**: ajustes manuales a una jornada de un legajo y fecha, con autor, motivo y fecha de carga; reversibles.
- **Informe de cierre**: copia emitida del informe de un período, por tramo (Q1, Q2, Mes).
- **Fichada**: marcación del reloj (legajo, fecha, hora, método y registro crudo), única por registro crudo.
- **Padrón (snapshot)**: copia por período del padrón de RRHH (legajo, categoría, nombre, fecha de ingreso).
- **Vacaciones**: saldo, movimientos y asignaciones por legajo.
- **Configuración funcional**: categorías y modalidades (con esquema semanal), motivos de ausencia y configuración de vacaciones.
- **Rol**: correspondencia entre el rol de origen y el rol interno del sistema.
- **Parámetro del servicio**: valor editable desde la página Configuración (reloj, sondeo, checkpoints, granularidad del resumen).

## Success Criteria *(mandatory)*

### Measurable Outcomes

- **SC-001**: 0 fichadas perdidas y 0 duplicadas en las pruebas de corte de la base: tras recuperar la conexión, el total de fichadas guardadas coincide con las del reloj; toda fichada no guardada (base caída o período cerrado) sigue en el reloj y se informa.
- **SC-002**: La migración de los datos actuales termina con un informe sin diferencias de conteo entre archivos y base en el 100 % de los tipos de dato.
- **SC-003**: Ejecutar la migración una segunda vez agrega 0 registros.
- **SC-004**: Para los mismos datos, los resultados de presentismo, resúmenes e informes de cierre son idénticos antes y después de la migración (comparación sobre todos los períodos existentes).
- **SC-005**: Dos ediciones simultáneas del mismo registro nunca resultan en pérdida silenciosa de un cambio: la segunda siempre recibe aviso.
- **SC-006**: Las pantallas existentes (calendario, fichadas de hoy, resumen del período, vacaciones, configuración) responden con una demora que el usuario percibe como equivalente a la actual (carga de una pantalla típica en menos de 2 segundos).
- **SC-007**: Un técnico puede instalar el esquema desde cero siguiendo la documentación, sin ayuda, y verificar que quedó correcto.
- **SC-008**: Con `data/` retirado del proyecto, el 100 % de las funciones del sistema siguen operativas.

## Assumptions

- Existe una base Oracle corporativa donde el DBA puede crear el esquema `db_empleados` y otorgar los permisos necesarios al usuario del sistema; el esquema y sus credenciales los gestiona el equipo de sistemas.
- El volumen actual es pequeño (1,2 MB de datos, 48 archivos entre `data/` y `config/`); no se requiere tuning de rendimiento especial.
- La migración se ejecuta una vez en una ventana en la que el servicio de fichadas y la web están detenidos; se hace primero sobre una copia o un entorno de prueba y recién después en producción.
- El snapshot previo (tag `snapshot-pre-oracle-2026-11-24` y zip de `data/` y `config/`) es el plan de reversión; no se mantiene doble escritura archivo/base.
- El historial de fichadas se conserva completo; no se define una política de purga en esta feature.
- Las formas de implementación (paquetes de base de datos de solo persistencia, scripts numerados, acceso directo desde el backend) están definidas por la constitución v2.0.0 y se detallan en el plan, no en este documento.
- Las variables mínimas de arranque (acceso a la base y puertos) permanecen en el entorno; el resto de los parámetros editables pasan a la base.
- Los resultados calculados (jornadas, presentismo, resúmenes) no se guardan: se recalculan a partir de los datos, como hoy.
- La feature 043 (borrar memoria del reloj) ya está en producción y su garantía se preserva (FR-007).
- Los archivos de registro (logs) y los exportes de sesión del CLI no son estado del sistema: siguen siendo archivos y quedan fuera de esta migración.
- El respaldo y la recuperación de la base los gestiona el equipo de sistemas con la política corporativa de Oracle; esta feature no define una política propia.
