# Despliegue del servicio de fichadas en Linux (systemd)

Guía reproducible para correr el **servicio-fichadas-programado** (feature 002) como daemon
de producción en un servidor Linux, con **persistencia de fichadas** (feature 005) en la base Oracle
propia `DB_EMPLEADOS`, de donde las toma el cálculo de presentismo (feature 004).

> **Desde la feature 044 todo el estado y la configuración viven en la base** (`DB_EMPLEADOS`):
> la base se instala y actualiza **antes** que la aplicación, según [despliegue-bd.md](despliegue-bd.md).
> `data/` y `config/*.json` ya no se leen ni se escriben.

Cubre también el despliegue de la **interfaz web de presentismo** (frontend + API, features 007 +
008 + 010) como servicio systemd aparte — ver [§8](#8-despliegue-de-la-interfaz-web-frontend--api) —
y el **canal de control local** entre ambos procesos que usa la página "Fichadas de hoy" para la
consulta manual al reloj (feature 010) — ver [§8.7](#87-consulta-manual-al-reloj-feature-010-canal-de-control-local).

Convenciones por defecto (ajustables): usuario de sistema `rs956`, instalación en `/opt/rs956`,
Node en `/usr/bin/node`. Referencias: [spec 005](../specs/005-servicio-despliegue-linux/spec.md),
[contrato systemd](../specs/005-servicio-despliegue-linux/contracts/systemd-deployment.md).

## 0. Instalación automatizada (scripts)

Los pasos §1–§5 y §8.1–8.4 están automatizados en dos scripts idempotentes (se pueden
re-ejecutar sin romper una instalación existente). Con el clone en `/opt/rs956`:

```bash
sudo deploy/instalar.sh              # instalación completa + verificación
sudo deploy/actualizar.sh            # actualización (§7 + §8.8): pull, deps, rebuild, restart
# Ambos aceptan --sin-web para desplegar solo el servicio de fichadas.
```

> **Base de datos (feature 044):** el estado vive en el esquema Oracle `DB_EMPLEADOS`. Su
> instalación y actualización están en [`despliegue-bd.md`](despliegue-bd.md). **La base
> primero**: si una versión cambia `db/`, `actualizar.sh` se detiene antes de reiniciar los
> servicios hasta que se aplique la base y se vuelva a correr con `--base-actualizada`.

Queda manual (el script lo detecta y avisa):

- **La base `DB_EMPLEADOS`** instalada antes ([despliegue-bd.md](despliegue-bd.md)).
- **Editar `.env`** con `DB_EMPLEADOS_*` y demás valores de §3. En la primera corrida, si no
  existe, el script lo crea desde la plantilla y se detiene para que lo edites; re-ejecutarlo después.
- **La IP del reloj**: se carga en la página **Configuración › Reloj y servicio** (se guarda en la
  base); el servicio la toma al reiniciarse.
- **El snapshot del padrón** del mes en curso: botón "Sincronizar padrón" de la página
  Configuración, o `sincronizar-padron` (requiere `RRHH_ORACLE_*`, §3).
- **El canal de control de la consulta manual al reloj** (§8.7): definir
  `FICHADAS_CONTROL_PORT=5006` en `.env` y reiniciar ambos servicios.

Las secciones siguientes documentan el paso a paso manual — sirven como referencia de lo que
hacen los scripts y para troubleshooting.

## 1. Prerrequisitos

- **Linux con systemd** (Ubuntu/Debian/RHEL).
- **Node ≥ 20.12** (`node --version`). Los scripts usan `--env-file-if-exists`, que requiere
  esa versión. Instalarlo **system-wide** por NodeSource o el paquete de la distro, de modo que
  queden `/usr/bin/node` y `/usr/bin/npm` (evitar `nvm` y homes de usuario: el servicio corre
  como `rs956` —cuenta `nologin`— y `sudo` reinicia el entorno al `secure_path` de sudoers, que
  no incluye `/usr/local/bin` ni homes ajenos). El `ExecStart` del unit fija `/usr/bin/node`.
  Verificar que el usuario del servicio alcanza Node:
  ```bash
  sudo -u rs956 env "PATH=$PATH" node --version   # debe imprimir >= v20.12
  ```
  Si da `command not found`, Node no está donde `rs956`/`sudo` lo ven → instalarlo en `/usr/bin`.
- **Red**: el servidor debe alcanzar el reloj RS596 (TCP, puerto 5005 por defecto) y la base
  Oracle de `DB_EMPLEADOS`.
- **Oracle**: la base propia `DB_EMPLEADOS` se usa **en runtime** (web, servicio y CLI). El padrón
  de RRHH (otra base, solo lectura) se consulta solo al sincronizar. `oracledb` corre en modo
  *thin* (sin Oracle Instant Client).

## 2. Instalación

```bash
# Usuario de sistema sin login y directorio de instalación
sudo useradd --system --home /opt/rs956 --shell /usr/sbin/nologin rs956
sudo install -d -o rs956 -g rs956 /opt/rs956

# Copiar el código a /opt/rs956 (git clone o rsync). Luego, como usuario rs956:
cd /opt/rs956
sudo -u rs956 env "PATH=$PATH" npm ci --omit=dev
```

`npm ci` baja `oracledb` (binario prebuilt; no requiere toolchain de C/C++). `node_modules/`
está gitignored, por eso se instala en el servidor.

> `env "PATH=$PATH"` preserva el PATH del invocador: `sudo -u rs956` reinicia el entorno al
> `secure_path` de sudoers, así que sin esto obtenés `sudo: npm: command not found` cuando Node
> no está en `/usr/bin` (ej. instalado en `/usr/local/bin` o `nvm`).

## 3. Provisionar configuración (archivos gitignored — no vienen en el clone)

Partir de las plantillas versionadas:

```bash
sudo -u rs956 cp .env.example .env
```

Editar `.env` con al menos (ver `.env.example`):

```dotenv
DB_EMPLEADOS_USER=DB_EMPLEADOS                 # base propia (lectura/escritura)
DB_EMPLEADOS_PASSWORD=<contraseña>
DB_EMPLEADOS_CONNECT_STRING=<host>:1521/<servicio>
FICHADAS_CONTROL_PORT=5006                     # consulta manual al reloj desde la web (§8.7)
```

y `RRHH_ORACLE_*` para sincronizar el padrón. La IP y el puerto del reloj, los intervalos de sondeo
y la ventana de entrada **ya no van en `.env`**: se editan en la página **Configuración › Reloj
y servicio** y se guardan en la base (si un `.env` viejo todavía tiene `FICHADAS_HOST` u otras
`FICHADAS_*`, el servicio lo avisa al arrancar y usa lo de la base).

Generar el **snapshot del padrón** del mes en curso (requiere `RRHH_ORACLE_*`):

```bash
sudo -u rs956 env "PATH=$PATH" npm run presentismo -- sincronizar-padron   # guarda el padrón del mes en curso en la base
```

(o el botón "Sincronizar padrón" de la página Configuración, una vez levantada la web).

Asegurar permisos de escritura del usuario `rs956` sobre `logs/` (lo único que escribe en disco):

```bash
sudo -u rs956 mkdir -p /opt/rs956/logs
```

## 4. Activar el servicio y el reinicio diario

```bash
sudo cp deploy/rs956-fichadas.service \
        deploy/rs956-fichadas-restart.service \
        deploy/rs956-fichadas-restart.timer /etc/systemd/system/
sudo systemctl daemon-reload
sudo systemctl enable --now rs956-fichadas.service          # arranque al boot + ya
sudo systemctl enable --now rs956-fichadas-restart.timer    # rollover diario ~06:00
```

Si `node` no está en `/usr/bin/node`, editar `ExecStart` del unit con la ruta real
(`which node`).

## 5. Verificación

```bash
systemctl status rs956-fichadas                 # active (running)
journalctl -u rs956-fichadas -f                 # ciclo inicial + resumen de estado
```

- Fuera de las ventanas de checkpoint, los ciclos se registran `omitido` (normal).
- Dentro de una ventana, `logs/service-servicio-fichadas.ndjson` muestra ciclos `success` con
  `fichadasNuevas`, y las fichadas quedan en la base (`TM_FICHADAS`; la página "Fichadas de hoy" las muestra).
- Confirmar el consumo por el cálculo:
  ```bash
  sudo -u rs956 env "PATH=$PATH" npm run presentismo -- calcular --periodo <YYYYMM> --legajo <N> --formato tabla
  ```

**Reinicio del servidor**: reiniciar la máquina y confirmar `systemctl status rs956-fichadas`
en `active` sin intervención.

## 6. Rollover diario (continuidad multi-día)

El scheduler no reinicia los checkpoints al cambiar de día; el timer lo resuelve reiniciando el
servicio a las 06:00. Verificar:

```bash
systemctl list-timers | grep rs956-fichadas-restart     # próximo disparo ~06:00
# Prueba puntual (reinicia el servicio ahora):
sudo systemctl start rs956-fichadas-restart.service
```

Tras el reinicio, el servicio vuelve a consultar en las ventanas del nuevo día y las fichadas
del día previo siguen en la base (ya persistidas — no se pierden).

## 7. Actualización / rollback

> Automatizado: `sudo deploy/actualizar.sh` hace esto y el rebuild del frontend (§8.8) en un
> solo paso, incluida la re-copia de los units si cambiaron.

```bash
# Actualizar código y dependencias:
sudo -u rs956 git -C /opt/rs956 pull
sudo -u rs956 env "PATH=$PATH" npm --prefix /opt/rs956 ci --omit=dev
sudo systemctl restart rs956-fichadas.service

# Rollback (detener y deshabilitar):
sudo systemctl disable --now rs956-fichadas.service rs956-fichadas-restart.timer
```

Los datos persistidos en la base quedan intactos (los consume el cálculo).

## 8. Despliegue de la interfaz web (frontend + API)

La UI de presentismo (features 007 + 008: calendario mensual, generación contigua de meses y
reclasificación) se sirve con `src/web/server.js`: expone la API en `/api` y los estáticos del
build de React (`frontend/dist`). Lee y escribe todo en la base `DB_EMPLEADOS` (estado y
configuración), nunca habla con el reloj (lo pide al servicio de fichadas por el control local,
§8.7) y usa el mismo `.env` que el servicio (`DB_EMPLEADOS_*`, `logs/`).

Referencias: [contrato web-api 008](../specs/008-calendario-contiguo/contracts/web-api.md).

### 8.1 Construir el frontend en el servidor

`frontend/dist/` está gitignored (no viene en el clone) y `vite` es dependencia de desarrollo,
así que el build usa `npm ci` **completo** (no `--omit=dev`):

```bash
cd /opt/rs956/frontend
sudo -u rs956 npm ci            # instala React + vite (devDependencies incluidas)
sudo -u rs956 npm run build     # genera /opt/rs956/frontend/dist
```

> Alternativa sin toolchain de build en el servidor: construir `frontend/dist` en otra máquina
> (`npm ci && npm run build`) y copiar el directorio `dist/` a `/opt/rs956/frontend/`.

### 8.2 Configurar el puerto

El servidor escucha en `PRESENTISMO_WEB_PORT` (default `4173`). Ajustable en el unit
(`Environment=`) o en `.env`:

```dotenv
PRESENTISMO_WEB_PORT=4173
```

Si `frontend/dist` no existe, la web responde con un aviso pidiendo compilar el frontend (la API
sigue funcionando).

### 8.3 Activar el servicio web

```bash
sudo cp deploy/rs956-web.service /etc/systemd/system/
sudo systemctl daemon-reload
sudo systemctl enable --now rs956-web.service        # arranque al boot + ya
```

Si `node` no está en `/usr/bin/node`, editar `ExecStart` del unit con la ruta real
(`which node`).

> **Escritura en disco**: desde la feature 044 la web solo escribe `logs/` (la configuración
> editable vive en la base), por eso el unit solo deja escribible `/opt/rs956/logs` bajo
> `ProtectSystem=strict`.

### 8.4 Verificación

```bash
systemctl status rs956-web                            # active (running)
curl -s http://localhost:4173/api/calendarios         # { "periodos": [...], "ultimo": ..., "mesActual": ..., "generables": [...] }
```

Abrir `http://<servidor>:4173/` en el navegador: debe mostrar el calendario del último mes
generado. Si no hay ninguno, el estado vacío ofrece generar el mes en curso (semilla).

### 8.5 Exposición y reverse proxy (opcional)

El servicio corre como usuario sin privilegios en un puerto alto (4173). Para servir en `80`/`443`
con TLS, usar un reverse proxy (nginx/Caddy) por delante en vez de darle privilegios al proceso
Node. Ejemplo mínimo nginx:

```nginx
server {
    listen 80;
    server_name presentismo.example;
    location / { proxy_pass http://127.0.0.1:4173; }
}
```

### 8.7 Consulta manual al reloj (feature 010): canal de control local

La página **"Fichadas de hoy"** permite disparar una consulta de fichadas nuevas al reloj sin
esperar el ciclo programado. Como `rs956-web.service` y `rs956-fichadas.service` son **procesos
separados** y el proceso de fichadas es el **único dueño** de la conexión TCP al reloj
(Constitución, Principio III), el web nunca abre esa conexión: le pide un ciclo al servicio de
fichadas por un **servidor de control HTTP local**, atado exclusivamente a `127.0.0.1`.

Flujo: `navegador → POST /api/fichadas-hoy/consultar-reloj (rs956-web) → POST /tick
(127.0.0.1:5006, rs956-fichadas) → scheduler.tick({ forzarConsulta: true }) → reloj`. La consulta
manual funciona **en cualquier momento** (no depende de la ventana de checkpoint del ciclo
programado). El tick persiste las fichadas en la base (`TM_FICHADAS`)
**antes** de responder, así que la vista devuelta ya las incluye. El single-flight del scheduler
(feature 002) evita dos sesiones concurrentes.

Configurar en `.env` (ambos procesos leen el mismo archivo):

```dotenv
# Proceso de fichadas: levanta el control local en este puerto (loopback).
# Si NO se define, el servidor de control no se levanta (opt-in).
FICHADAS_CONTROL_PORT=5006

# Proceso web: adónde pedir el tick (default http://127.0.0.1:5006).
FICHADAS_CONTROL_URL=http://127.0.0.1:5006
```

Reiniciar ambos servicios tras el cambio y verificar:

```bash
sudo systemctl restart rs956-fichadas.service rs956-web.service
curl -s -X POST http://127.0.0.1:5006/tick                              # control local directo
curl -s -X POST http://localhost:4173/api/fichadas-hoy/consultar-reloj  # vía la API web
```

Con el servicio de fichadas caído (o sin `FICHADAS_CONTROL_PORT`), la API web responde
`502 ERROR_CONSULTANDO_RELOJ` y la página conserva los datos ya mostrados. El puerto de control
**no debe exponerse** fuera del host (no abrirlo en el firewall ni proxyearlo).

Además, la página necesita el **snapshot del padrón del mes en curso** (en la base, resuelto en
cada petición) para los empleados esperados y sus nombres, y las fichadas del período (`TM_FICHADAS`).

Referencias: [research §4](../specs/010-fichadas-hoy/research.md),
[contrato control-api](../specs/010-fichadas-hoy/contracts/control-api.md),
[contrato web-api 010](../specs/010-fichadas-hoy/contracts/web-api.md).

### 8.8 Actualización

> Automatizado: `sudo deploy/actualizar.sh` cubre también esta sección.

```bash
sudo -u rs956 git -C /opt/rs956 pull
sudo -u rs956 npm --prefix /opt/rs956 ci --omit=dev          # deps del backend
cd /opt/rs956/frontend && sudo -u rs956 npm ci && sudo -u rs956 npm run build   # rebuild del front
sudo systemctl restart rs956-web.service
```

## 9. Notas operativas

- **Persistencia**: el servicio guarda las fichadas en la base (`TM_FICHADAS`, dedup por
  `rawHex`). Si la base no responde, el ciclo termina en error y se reintenta; nada se borra del
  reloj. El store en memoria se usa sólo para la completitud de checkpoints.
- **Privacidad (Principio V)**: los logs NDJSON del servicio nunca contienen `rawHex` ni
  credenciales; el `rawHex` (frame técnico del protocolo, no biométrico) vive sólo en `TM_FICHADAS`.
- **Refresco del padrón**: el snapshot del mes es una foto. Si cambia el padrón activo, volver a
  sincronizar (botón de Configuración o `sincronizar-padron`, requiere `RRHH_ORACLE_*`).
- **Node**: mínimo 20.12 (por `--env-file-if-exists`).

## 10. Permisos de archivos

Toda la instalación debe pertenecer al usuario del servicio (lo hace `deploy/instalar.sh`):

```bash
sudo chown -R rs956:rs956 /opt/rs956
```
