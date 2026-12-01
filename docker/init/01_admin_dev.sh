#!/bin/bash
# Corre una sola vez, cuando la imagen crea la base (/opt/oracle/scripts/setup).
# Crea en FREEPDB1 el usuario admin que usan los scripts npm de desarrollo
# (scripts/desplegar-db.js: CREATE USER DB_EMPLEADOS + grants). Rol DBA: SOLO DESARROLLO.
set -e
: "${DEV_ADMIN_USER:?}" "${DEV_ADMIN_PWD:?}"
sqlplus -s / as sysdba <<SQL
WHENEVER SQLERROR EXIT FAILURE
ALTER SESSION SET CONTAINER = FREEPDB1;
CREATE USER ${DEV_ADMIN_USER} IDENTIFIED BY "${DEV_ADMIN_PWD}";
GRANT DBA, CREATE SESSION, UNLIMITED TABLESPACE TO ${DEV_ADMIN_USER};
EXIT
SQL
echo "Usuario ${DEV_ADMIN_USER} creado en FREEPDB1"
