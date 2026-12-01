# Modelo del sistema rs956 (presentismo con reloj RS956)

Vista **simplificada** del sistema después de la feature 044 (todo el estado en Oracle,
esquema `DB_EMPLEADOS`). Los diagramas están en Mermaid: GitHub y VS Code los dibujan
directamente. Para el detalle, ver las specs de cada feature en [`specs/`](../specs/) y la
capa de datos en [`db/README.md`](../db/README.md).

1. [Contexto y componentes](#1-contexto-y-componentes)
2. [Casos de uso](#2-casos-de-uso)
3. [Modelo de dominio](#3-modelo-de-dominio)
4. [Puertos y adaptadores (UML de clases)](#4-puertos-y-adaptadores)
5. [DER de la base `DB_EMPLEADOS`](#5-der-de-la-base-db_empleados)
6. [Secuencias principales](#6-secuencias-principales)
7. [Estados del período](#7-estados-del-período)

---

## 1. Contexto y componentes

Dos procesos Node comparten la base: el **servicio de fichadas** (único que habla con el reloj)
y la **web** (API + React). El padrón se lee de RRHH, en solo lectura.

```mermaid
flowchart LR
    reloj["Reloj RS956<br/>(TCP)"]
    rrhh[("Oracle RRHH<br/>padrón, solo lectura")]
    db[("Oracle DB_EMPLEADOS<br/>tablas TM_* + PKG_*")]

    subgraph servidor["Servidor Linux (systemd)"]
        servicio["Servicio de fichadas<br/>consulta-programada"]
        web["Web: API /api<br/>(node:http)"]
    end

    usuario(["Usuario RRHH<br/>navegador"])
    spa["Frontend React<br/>(Ant Design)"]

    servicio -- "sondea cada N min" --> reloj
    servicio -- "guarda fichadas" --> db
    servicio -- "lee padrón" --> rrhh
    web -- "lee / escribe estado" --> db
    web -- "sincroniza padrón" --> rrhh
    web -- "control local 127.0.0.1<br/>consultar ya / memoria" --> servicio
    usuario --> spa -- "HTTP /api + rol APEX" --> web
```

| Componente | Responsabilidad |
|---|---|
| Servicio de fichadas | Descarga las fichadas pendientes del reloj y las guarda sin duplicar (`raw_hex` único); borra la memoria del reloj solo a pedido y si todo quedó guardado |
| Web (API) | Casos de uso de presentismo, vacaciones y configuración; control de acceso por rol |
| Frontend | Pantallas; solo habla con `/api` |
| `DB_EMPLEADOS` | Único almacenamiento: packages de **solo persistencia** (las reglas viven en el dominio JS) |

---

## 2. Casos de uso

Los roles son acumulativos: **Editor** puede todo lo de **Lector**, y **Configurador** todo lo
de Editor.

```mermaid
flowchart LR
    lector(["👤 Lector"])
    editor(["👤 Editor"])
    config(["👤 Configurador"])
    servicio(["⚙ Servicio de fichadas"])

    subgraph consulta["Consultar"]
        uc1(["Ver fichadas de hoy<br/>y situación de cada empleado"])
        uc2(["Ver calendario del período"])
        uc3(["Ver resumen del período<br/>y detalle por legajo"])
        uc4(["Ver informe de cierre"])
        uc5(["Ver saldo e historial<br/>de vacaciones"])
    end

    subgraph gestion["Gestionar presentismo"]
        uc6(["Generar / reclasificar<br/>calendario"])
        uc7(["Corregir entrada / salida"])
        uc8(["Registrar pausa o<br/>retiro anticipado"])
        uc9(["Justificar / revertir ausencia"])
        uc10(["Asignar / revertir vacaciones"])
        uc11(["Cerrar / reabrir período<br/>(emite informe)"])
        uc12(["Consultar el reloj ahora"])
    end

    subgraph configurar["Configurar"]
        uc13(["Editar reloj y parámetros<br/>del servicio"])
        uc14(["Editar motivos de ausencia"])
        uc15(["Editar categorías, modalidades<br/>y esquema semanal"])
        uc16(["Sincronizar padrón desde RRHH"])
        uc17(["Ver / limpiar memoria del reloj"])
    end

    subgraph automatico["Automático"]
        uc18(["Descargar y guardar fichadas<br/>(cada N minutos)"])
    end

    lector --- uc1 & uc2 & uc3 & uc4 & uc5
    editor --- uc6 & uc7 & uc8 & uc9 & uc10 & uc11 & uc12
    config --- uc13 & uc14 & uc15 & uc16 & uc17
    servicio --- uc18
    editor -. "hereda" .-> lector
    config -. "hereda" .-> editor
```

| Caso de uso | Reglas clave |
|---|---|
| Corregir / pausar / justificar | Solo en períodos **abiertos**; la corrección vigente reemplaza el valor calculado; nada se borra: revertir deja auditoría |
| Asignar vacaciones | Descuenta del saldo y genera una justificación "espejo" por cada día |
| Cerrar período | Congela el período y guarda el informe por tramo (`Mes`, o `Q1`/`Q2` en modalidad quincenal) |
| Editar configuración | Concurrencia optimista: si otro usuario guardó antes → 409 "Otro usuario modificó esta configuración" |
| Descargar fichadas | Si la base no responde el ciclo termina en error y se reintenta en el siguiente; las fichadas siguen en el reloj |
| Limpiar memoria del reloj | Solo si todas las fichadas descargadas quedaron guardadas (ni error de base ni fichadas de períodos cerrados) |

---

## 3. Modelo de dominio

Entidades y valores principales (sin todos los atributos). Lo marcado «calculado» no se
guarda: lo deriva el dominio a partir de fichadas, calendario, padrón y ajustes.

```mermaid
classDiagram
    direction LR

    class Periodo {
        periodo : YYYYMM
        cerrado : bool
    }
    class DiaCalendario {
        fecha
        clasificacion : Laborable | No Laborable | Feriado
    }
    class Empleado {
        legajo
        nombre
        fechaIngreso
    }
    class Categoria {
        codigo
    }
    class Modalidad {
        tipo : Mensual | Quincenal
        aperturaOficial / cierreOficial
        margenes y ventanas
    }
    class Fichada {
        legajo
        fecha / hora
        metodo
        rawHex
    }
    class Jornada {
        «calculado»
        estado : Completa | Incompleta | Sin fichadas | ...
        entrada / salida / total
    }
    class Correccion {
        entrada / salida / total
        motivo, autor
        vigente
    }
    class Pausa {
        tipo : intermedia | retiro_anticipado
        vigente
    }
    class Justificacion {
        fecha
        vigente
    }
    class MotivoAusencia {
        id, etiqueta
        tipoPago : Paga | No paga
        activo
    }
    class InformeCierre {
        tramo : Mes | Q1 | Q2
        resumen por legajo
    }
    class SaldoVacaciones {
        saldo
        movimientos[]
    }
    class AsignacionVacaciones {
        fechaInicio, cantidadDias
        vigente
    }

    Periodo "1" *-- "28..31" DiaCalendario
    Periodo "1" o-- "*" Empleado : padrón del período
    Empleado "*" --> "1" Categoria
    Categoria "*" --> "1" Modalidad
    Empleado "1" -- "*" Fichada
    Jornada ..> Fichada : se calcula con
    Jornada ..> Modalidad : horarios y márgenes
    Correccion --> Jornada : ajusta
    Pausa --> Jornada : ajusta
    Justificacion --> MotivoAusencia
    Justificacion --> Empleado : ausencia de
    Periodo "1" *-- "0..2" InformeCierre : al cerrar
    Empleado "1" -- "1" SaldoVacaciones
    AsignacionVacaciones --> SaldoVacaciones : descuenta
    AsignacionVacaciones ..> Justificacion : genera «espejo»
```

Configuración (editable desde la página Configuración, documentos de `TM_CONFIGURACION`):
**categorías y modalidades** (con el esquema semanal que define qué días son laborables),
**motivos de ausencia**, **vacaciones** (fecha de incremento anual y escala antigüedad → días),
**roles** (rol de origen → Lector/Editor/Configurador) y **parámetros del servicio** (host y
puerto del reloj, intervalos, ventana de entrada).

---

## 4. Puertos y adaptadores

El dominio y el servicio de cálculo solo conocen **puertos**; la fábrica de persistencia elige
el adaptador: desde la US6, siempre Oracle (los de archivo se retiraron; en los tests unitarios quedan dobles en memoria).

```mermaid
classDiagram
    direction TB

    class CalcularPresentismoService {
        generarCalendario() / reclasificarDia()
        calcularHoy() / calcularResumenPeriodo()
        cargarCorreccion() / cargarPausa() / cargarJustificacion()
        cerrarPeriodo() / emitirInformeCierre()
        asignarVacaciones() / consultarVacaciones()
    }

    class PresentismoRepository {
        <<puerto>>
        cargarCalendario() / guardarCalendario()
        guardar/listar/revertir Correccion, Pausa, Justificacion
        guardarInformeCierre() / cargarInformeCierre()
    }
    class VacacionesRepository {
        <<puerto>>
        cargarLegajo() / guardarLegajo()
        guardar/listar/revertir Asignacion
    }
    class FichadasProvider {
        <<puerto>>
        obtenerFichadasDelMes()
    }
    class EmployeeCategoryProvider {
        <<puerto>>
        obtenerCategoria()
    }
    class ConfigStore {
        <<puerto>>
        refrescar()
        categoriasConfig / motivosAusenciaConfig
        vacacionesConfig / rolesConfig
        obtener() / guardar(token)
    }

    class OraclePresentismoRepository
    class OracleVacacionesRepository
    class OracleFichadasRepository
    class OraclePadronRepository
    class OracleConfigStore
    class Pool {
        ejecutar(fn) : COMMIT / ROLLBACK
    }

    CalcularPresentismoService --> PresentismoRepository
    CalcularPresentismoService --> VacacionesRepository
    CalcularPresentismoService --> FichadasProvider
    CalcularPresentismoService --> EmployeeCategoryProvider
    CalcularPresentismoService --> ConfigStore

    PresentismoRepository <|.. OraclePresentismoRepository
    VacacionesRepository <|.. OracleVacacionesRepository
    FichadasProvider <|.. OracleFichadasRepository
    EmployeeCategoryProvider <|.. OraclePadronRepository
    ConfigStore <|.. OracleConfigStore

    OraclePresentismoRepository --> Pool : PKG_PRESENTISMO
    OracleVacacionesRepository --> Pool : PKG_VACACIONES
    OracleFichadasRepository --> Pool : PKG_FICHADAS
    OraclePadronRepository --> Pool : PKG_PADRON
    OracleConfigStore --> Pool : PKG_CONFIGURACION
```

- **Token optimista**: el adaptador anota el `updated_at` al cargar y lo exige al guardar; viaja
  por el contexto del request (`src/db/contexto-solicitud.js`), no por el objeto de dominio.
- **Configuración síncrona**: el `ConfigStore` mantiene una copia en memoria que el router
  refresca al inicio de cada request (un solo `SELECT` de tokens).

---

## 5. DER de la base `DB_EMPLEADOS`

Cada tabla guarda el objeto de dominio entero en `datos` (JSON) más las columnas de clave para
buscar. La única FK declarada es la del padrón; el resto se relaciona por `periodo` / `legajo`
(líneas punteadas = relación lógica, sin FK).

```mermaid
erDiagram
    TM_PERIODOS {
        varchar periodo PK "YYYYMM"
        clob datos "calendario JSON"
        number cerrado "virtual, de datos"
        timestamp updated_at "token"
    }
    TM_CORRECCIONES {
        number id PK
        varchar periodo
        number legajo
        varchar fecha
        number vigente "una vigente por periodo-legajo-fecha"
        clob datos
    }
    TM_PAUSAS {
        varchar id PK
        varchar periodo
        number legajo
        varchar fecha
        number vigente
        clob datos
    }
    TM_JUSTIFICACIONES {
        number id PK
        varchar periodo
        number legajo
        varchar fecha
        number vigente "una vigente por periodo-legajo-fecha"
        clob datos
    }
    TM_INFORMES_CIERRE {
        varchar periodo PK
        varchar tramo PK "Mes, Q1, Q2"
        clob datos
    }
    TM_FICHADAS {
        number id PK
        varchar periodo
        number legajo
        varchar fecha
        varchar hora
        varchar metodo
        varchar raw_hex UK "evita duplicados"
    }
    TM_PADRON_PERIODO {
        varchar periodo PK
        timestamp generado_en
        varchar vista
    }
    TM_PADRON {
        varchar periodo PK, FK
        number legajo PK
        varchar categoria
        varchar nombre
        varchar fecha_ingreso
    }
    TM_VACACIONES_LEGAJO {
        number legajo PK
        number saldo
        clob movimientos
        timestamp updated_at "token"
    }
    TM_VACACIONES_ASIGNACIONES {
        varchar id PK
        number legajo
        number vigente
        clob datos
    }
    TM_CONFIGURACION {
        varchar clave PK "categorias, motivos-ausencia, vacaciones, roles, servicio"
        clob valor "documento JSON"
        varchar actualizado_por
        timestamp updated_at "token"
    }

    TM_PADRON_PERIODO ||--|{ TM_PADRON : "contiene (FK, cascade)"
    TM_PERIODOS ||..o{ TM_CORRECCIONES : periodo
    TM_PERIODOS ||..o{ TM_PAUSAS : periodo
    TM_PERIODOS ||..o{ TM_JUSTIFICACIONES : periodo
    TM_PERIODOS ||..o{ TM_INFORMES_CIERRE : periodo
    TM_PERIODOS ||..o{ TM_FICHADAS : periodo
    TM_PERIODOS ||..o| TM_PADRON_PERIODO : periodo
    TM_VACACIONES_LEGAJO ||..o{ TM_VACACIONES_ASIGNACIONES : legajo
```

Convenciones: `updated_at` lo mantiene un trigger y es el **token** de concurrencia (409 si no
coincide, 412 si falta); nada se borra físicamente: revertir pone `vigente = 0`.

---

## 6. Secuencias principales

### 6.1 Ciclo del servicio de fichadas (sin pérdida ni duplicados)

El ciclo normal solo **descarga y guarda**. Borrar la memoria del reloj es una acción aparte
("Limpiar memoria", rol Configurador) y se hace únicamente si todo lo descargado quedó guardado.

```mermaid
sequenceDiagram
    autonumber
    participant S as Servicio de fichadas
    participant R as Reloj RS956
    participant P as PKG_FICHADAS
    participant DB as TM_FICHADAS

    S->>R: descargar fichadas pendientes
    R-->>S: registros (20 bytes c/u)
    S->>S: agrupar por período<br/>(omite los de períodos cerrados)
    S->>P: registrar(lote, periodo)
    P->>DB: INSERT ignorando raw_hex repetido
    alt base disponible
        P-->>S: agregadas / duplicadas / total + COMMIT
        opt pedido "Limpiar memoria" y nada omitido
            S->>R: borrar memoria del reloj
        end
    else base caída
        P--xS: BASE_NO_DISPONIBLE
        Note over S,R: ciclo en error, nada se borra del reloj<br/>y el próximo ciclo reintenta
    end
```

### 6.2 Guardar configuración con concurrencia optimista

```mermaid
sequenceDiagram
    autonumber
    actor U as Configurador
    participant F as Frontend
    participant API as /api/configuracion
    participant CS as ConfigStore
    participant P as PKG_CONFIGURACION

    U->>F: abre "Motivos de ausencia"
    F->>API: GET /motivos-ausencia
    API->>CS: refrescar() + obtener()
    CS->>P: tokens / obtener
    API-->>F: {motivos, token: T1}
    U->>F: edita y guarda
    F->>API: PUT /motivos-ausencia/:id?token=T1
    API->>CS: guardar(doc, T1)
    CS->>P: guardar(..., T1)
    alt nadie guardó entre medio
        P-->>CS: token T2
        API-->>F: 200 {motivo, token: T2}
    else otro usuario guardó antes
        P-->>CS: conflicto
        API-->>F: 409 CONFLICTO_CONCURRENCIA
        F-->>U: "Otro usuario modificó esta configuración" y recarga
    end
```

---

## 7. Estados del período

```mermaid
stateDiagram-v2
    [*] --> Abierto : generar calendario
    Abierto --> Abierto : reclasificar día / corregir /<br/>pausar / justificar / asignar vacaciones
    Abierto --> Cerrado : cerrar (emite informe por tramo)
    Cerrado --> Abierto : reabrir
    Cerrado --> Cerrado : solo consulta (cambios → 409)
```

En un período **cerrado** no se aceptan ajustes nuevos. Las fichadas que llegan del reloj para ese
período no se guardan (queda un evento en el log) y, mientras existan, "Limpiar memoria del reloj"
no borra nada.
