# Cotizador Logístico de Importaciones Comex — Cintac S.A.

MVP académico (INACAP) de un cotizador de fletes marítimos de importación.
Calcula el costo landed (mercadería + flete + seguro + IVA) a partir de
tarifas por ruta, elige automáticamente el contenedor de menor costo, guarda
historial con aislamiento por rol y exporta el informe a PDF.

- **Frontend:** React 19 + Vite 8 + CSS puro (sin framework de estilos)
- **Backend:** Node.js + Express 5
- **Base de datos:** PostgreSQL en Neon, con el driver oficial `pg`
- **Autenticación:** JWT + bcrypt
- **Extras:** carga de tarifas `.xlsx`/`.xls`/`.csv`, PDF con jsPDF

> **Por qué PostgreSQL y ya no SQLite.** El MVP usaba `node:sqlite` para no
> depender de instalar un motor de datos. Al desplegar en Render, el disco es
> efímero: cada redeploy borraba la base y con ella el historial. PostgreSQL
> alojado en Neon resuelve eso y además es el motor que se evalúa en la
> carrera. La migración está completa: el modelo de datos (5 tablas), la lógica
> de cálculo y los endpoints no cambiaron.

---

## Requisitos

- **Node.js >= 22.5.0** (usa `WebSocket` nativo en la suite de verificación)
- **Una base PostgreSQL accesible.** Para desarrollo local basta con Neon
  (plan gratuito); también sirve PostgreSQL local o el de Render.

Verifica tu versión:

```bash
node -v
```

## Instalación

Desde la raíz del proyecto:

```bash
npm run install:all
```

Esto instala las dependencias de la raíz, del backend y del frontend.

## Puesta en marcha

```bash
npm run seed
npm run dev
```

- Frontend: <http://localhost:5173>
- API: <http://localhost:4010/api/v1/health>

`npm run dev` levanta ambos servidores a la vez. El frontend hace proxy de
`/api` hacia el backend, así que en el navegador solo necesitas el puerto 5173.

### Credenciales de demostración

| Rol | Correo | Contraseña | Permisos |
| --- | --- | --- | --- |
| Jefatura Comex | `jefe@cintac.cl` | `Jefatura2026` | Ve todas las cotizaciones, elimina y carga tarifas |
| Analista Comex | `analista@cintac.cl` | `Analista2026` | Ve solo sus propias cotizaciones |

El rol lo determina la cuenta, no la pantalla: se escriben el correo y la
contraseña a mano. Antes había unos botones de rol que los completaban solos, y
se retiraron porque dejaban las dos claves de demostración escritas en pantalla.

Para una cuenta nueva hace falta **/registro** y el `REGISTRATION_CODE`; ver
[Cuentas de usuario](#cuentas-de-usuario).

## Variables de entorno

El backend funciona sin configuración: todos los valores tienen un valor por
defecto para desarrollo local y avisa por consola cuando usa un valor inseguro.

Para personalizarlo, copia el archivo de ejemplo:

```bash
cp backend/.env.example backend/.env      # macOS / Linux
copy backend\.env.example backend\.env   # Windows
```

| Variable | Por defecto | Descripción |
| --- | --- | --- |
| `PORT` | `4010` | Puerto de la API |
| `DATABASE_URL` | *(local)* | **Obligatoria en producción.** Cadena de conexión a PostgreSQL |
| `JWT_SECRET` | *(desarrollo)* | **Obligatoria en producción.** Proceso se detiene si falta |
| `JWT_EXPIRES_IN` | `8h` | Duración de la sesión |
| `CORS_ORIGIN` | `http://localhost:5173` | Orígenes permitidos, separados por coma |
| `RATE_LIMIT_MAX` | `300` | Peticiones por ventana de 15 min |
| `AUTH_RATE_LIMIT_MAX` | `20` | Intentos de login fallidos por 15 min |
| `UPLOAD_MAX_MB` | `5` | Tamaño máximo de la planilla |
| `REGISTRATION_CODE` | *(sin valor)* | Código de invitación del auto-registro. Sin valor, el registro responde 403 |

### Conectar la base de datos

1. Crea una base en [Neon](https://neon.tech) (plan gratuito) y copia la
   cadena de conexión. Usa la que termina en **`-pooler`**: enruta por PgBouncer
   y aguanta las conexiones concurrentes de la aplicación.
2. Pégala en `backend/.env`:

   ```
   DATABASE_URL=postgresql://usuario:clave@ep-xxxx-pooler.region.aws.neon.tech/neondb?sslmode=verify-full
   ```

   `sslmode=verify-full` es deliberado: `pg` trata `require` como alias de
   `verify-full` y avisa por consola, y el certificado de Neon lo emite una CA
   pública, así que se puede validar la cadena completa sin relajar nada.
3. Comprueba la conexión **antes** de sembrar:

   ```bash
   cd backend
   npm run db:check      # versión, tablas y cantidad de registros
   npm run seed          # crea el esquema y carga los datos iniciales
   ```

> **Importante:** si el puerto 4000 está ocupado en tu equipo, el proyecto ya
> usa el 4010 por defecto. Si cambias `PORT`, actualiza también el proxy en
> `frontend/vite.config.js`.

## Fórmulas de cálculo

El motor está en `backend/src/services/calculoService.js` y es la única fuente
de verdad: la UI y la prueba de API usan el mismo servicio.

**Importación** (la carga entra al país):

1. **Toneladas:** `tn = peso_kg / 1000`
2. **Contenedores:** `ceil(tn / capacidad_max_tn)` con mínimo 1
3. **Flete marítimo:** `contenedores × precio_usd` de la tarifa de la ruta
4. **Flete local y gastos en puerto:** opcionales, en USD; si no se informan valen 0
5. **Seguro:** `valor_mercaderia_usd × 0.01` (0 si no se informa el valor)
6. **CIF:** `mercancía + flete + flete local + gastos en puerto + seguro`
7. **Impuesto (IVA 19%):** `CIF × 0.19` (informativo: no se suma al total)
8. **Total:** `flete + valor_mercaderia_usd + flete_local + gastos_puerto`
9. **Tránsito:** `días base de la tarifa + días de contingencia`

**Exportación** (la carga sale del país): el exportador paga el flete y los
costos locales y portuarios. El valor de la mercancía es **informativo** (es el
valor de lo que se exporta, no un costo) y no hay CIF, seguro ni impuesto de
importación.

1. **Toneladas, contenedores y flete:** igual que en importación
2. **Total:** `flete + flete_local + gastos_puerto`
3. **Tránsito:** igual que en importación

El valor de la carga es **opcional**: el cotizador solo exige origen, destino y
peso. Si no se informa, el total refleja **solo el flete marítimo más el flete
local y los gastos en puerto** informados. Un contenedor de 40 pies equivale a
**25 tn** en el cálculo; el de 20 pies, a **23 tn** (capacidades confirmadas por
el cliente). La interfaz muestra la cantidad de tn y los contenedores necesarios
en vivo, mientras el usuario escribe.

> **Límites técnicos.** Un contenedor de 20 pies admite hasta **23 tn** y uno de
> 40 pies hasta **25 tn**. La capacidad máxima de un buque portacontenedores es
> de **24.000 contenedores de 20 pies** o **12.000 de 40 pies** (TEU). Son cotas
> informativas: el número de contenedores sale siempre de dividir el peso entre
> la capacidad del contenedor.

Las tarifas incluyen las rutas directas **San Antonio → Callao** y
**Valparaíso → Callao** (Perú), con 5 días de tránsito y precios de **900 USD**
para 20 pies y **970 USD** para 40 pies.

## Importación y exportación

El cotizador separa dos operaciones comerciales, porque no son el mismo negocio:

| | Importación | Exportación |
| --- | --- | --- |
| Sentido de la ruta | Mundo → Chile (y Chile → Perú) | Chile → destino exterior |
| Tarifas | 33 rutas vigentes | 15 rutas vigentes |
| Puertos que ofrece el formulario | Entrada y destinos nacionales | Salida Chilean y destinos exteriores |
| El FOB | Suma al total | Informativo, no suma |
| CIF, seguro e impuesto | Se calculan | No aplican |
| Total | flete + FOB + flete local + gastos de puerto | flete + flete local + gastos de puerto |

En la base, `tarifas_flete.tipo_operacion` distingue ambas y forma parte de la
clave única junto con origen, destino y tipo de contenedor: la misma ruta puede
tener precio de importación y de exportación. `cotizaciones_log.tipo_operacion`
guarda con qué operación se hizo cada simulación.

El catálogo de puertos también es sensible a la operación:
`GET /puertos?tipo_operacion=IMPORTACION|EXPORTACION` devuelve solo los puertos
que tienen tarifa de esa operación, así que el formulario nunca ofrece una ruta
sin precio.

## Costos opcionales del cotizador

Además del valor de la mercancía, el formulario admite dos montos opcionales en
USD, en importación y en exportación:

- **`costo_flete_local`**: traslado inland hasta el puerto.
- **`gastos_puerto`**: handling, almacenaje y gastos portuarios.

Si se dejan vacíos valen **0**; si se ingresan, se suman al costo total, se
muestran desglosados en la tarjeta de resultados, se guardan en el historial y
aparecen en el informe PDF.

## Referencia correlativa

Cada cotización tiene una referencia derivativa de su id, con **un único
formato** en toda la aplicación: `COT-0193`. Aparece en la tabla del historial,
en los mensajes y en el nombre del PDF. El buscador del historial la acepta en
cualquiera de estas formas: `193`, `#193` o `COT-0193`.

## Uso interno exclusivo

La aplicación es una herramienta interna y **no debe indexarse**:

- `frontend/index.html` declara `<meta name="robots" content="noindex, nofollow">`.
- `frontend/public/robots.txt` bloquea a todos los rastreadores con `Disallow: /`.
- `frontend/vercel.json` envía la cabecera `X-Robots-Tag: noindex, nofollow` en cada respuesta.
- El auto-registro **solo acepta correos del dominio `@cintac.cl`**: el backend lo
  valida con un esquema Zod y responde `400` con el detalle por campo.

## Estructura del proyecto

```
.
├── backend/
│   ├── src/
│   │   ├── config/          variables de entorno y pool de PostgreSQL
│   │   ├── db/              esquema PostgreSQL y seed
│   │   ├── middleware/      autenticación, RBAC, errores, validación, rate limit
│   │   ├── models/          acceso a datos con SQL parametrizado
│   │   ├── routes/          definición de endpoints
│   │   ├── services/        motor de cálculo, importación de tarifas y cuentas
│   │   ├── controllers/     manejadores HTTP
│   │   ├── app.js           ensamblado de Express
│   │   └── server.js        arranque y cierre ordenado
│   └── scripts/             verificación de API, conexión y reset de la base
├── frontend/
│   ├── public/              plantilla de tarifas de ejemplo
│   ├── scripts/             verificación en navegador real (Chrome headless)
│   └── src/
│       ├── api/             cliente HTTP y manejo de sesión
│       ├── components/      componentes de UI reutilizables
│       ├── context/         contexto de autenticación
│       ├── pages/           login, registro, usuarios, cotizador, historial, tarifas
│       ├── styles/          tokens de diseño y componentes
│       └── utils/           PDF y formateo
└── package.json             scripts de la raíz
```

## Endpoints de la API

| Método | Ruta | Acceso | Descripción |
| --- | --- | --- | --- |
| `POST` | `/auth/login` | Público | Inicia sesión |
| `POST` | `/auth/registro` | Público | Alta con código de invitación; queda pendiente de aprobación (sin token) |
| `GET` | `/auth/me` | Autenticado | Perfil y permisos |
| `GET` | `/usuarios` | Jefatura | Cuentas con su bitácora de acciones |
| `PATCH` | `/usuarios/:id/rol` | Jefatura | Promueve o degrada entre Analista y Administrador |
| `PATCH` | `/usuarios/:id/activo` | Jefatura | Da de baja o reactiva una cuenta |
| `GET` | `/puertos` | Autenticado | Puertos disponibles para cotización (`?tipo_operacion=`) |
| `GET` | `/puertos/admin` | Jefatura | Mantenedor de puertos con métricas de tarifas y uso |
| `POST` | `/puertos` | Jefatura | Alta de nuevo puerto con opción de tarifa inicial (importación o exportación) |
| `PUT` | `/puertos/:id` | Jefatura | Edición de datos básicos del puerto |
| `DELETE` | `/puertos/:id` | Jefatura | Elimina puerto (protegido si tiene historial contable) |
| `POST` | `/cotizaciones/calcular` | Autenticado | Simula una cotización (`tipo_operacion`, `costo_flete_local`, `gastos_puerto`) |
| `GET` | `/cotizaciones/historial` | Autenticado | Historial con filtros y paginación (`?tipo_operacion=`, `?busqueda=` por referencia o puerto) |
| `GET` | `/cotizaciones/resumen` | Autenticado | Métricas agregadas (aisladas por rol y por operación) |
| `GET` | `/cotizaciones/:id` | Autenticado | Detalle |
| `DELETE` | `/cotizaciones/:id` | Jefatura | Elimina |
| `GET` | `/tarifas` | Autenticado | Listado de tarifas (`?tipo_operacion=`) |
| `GET` | `/tarifas/plantilla` | Jefatura | Descarga plantilla CSV |
| `POST` | `/tarifas/upload` | Jefatura | Carga `.xlsx`/`.xls`/`.csv` |
| `GET` | `/health` | Público | Estado del servicio |

## Cuentas de usuario

El acceso ya no se elige desde la pantalla: el rol lo determina la cuenta. El
selector de perfil se retiró por una razón concreta, más allá de la usable: al
completar solo, dejaba el correo y la contraseña de las cuentas de demostración
escritos en pantalla.

### Alta con código de invitación

Quien llega a la aplicación sin cuenta usa **/registro** y necesita
`REGISTRATION_CODE`. Si la variable no está definida, el endpoint responde
`403`: el registro se cierra quitando la variable, sin tocar código.

- El rol lo fija el modelo dentro del SQL, como `ANALISTA`. Aceptarlo como
  parámetro sería un agujero, porque el registro es público y cualquiera con el
  código podría pedir `ADMIN_COMEX`.
- El código se compara con `crypto.timingSafeEqual` sobre dos SHA-256. Comparar
  con `===` devuelve `false` en el primer carácter que difiere, así que el
  tiempo de respuesta revelaría cuántos caracteres correctos lleva el atacante.
- La contraseña exige 8 a 128 caracteres, mayúscula, minúscula, número y
  carácter especial, sin espacios.
- Quien se registra queda **pendiente de aprobación**: la respuesta no trae token
  y el login se bloquea hasta que Jefatura Comex aprueba la solicitud. Como no
  hay token, la pantalla de registro **no abre sesión**: confirma "Solicitud
  enviada" y limpia el formulario. Guardar ese token inexistente y pedir
  después `/auth/me` devolvía un 401 que se mostraba como error aunque el alta
  sí se hubiera hecho y la solicitud sí hubiera llegado a Jefatura.

### Administración de cuentas (Jefatura Comex)

**/usuarios** lista las cuentas y deja promover, degradar, dar de baja y
reactivar. Cuatro salvaguardas, y las cuatro corren dentro de una transacción
con bloqueo de fila:

1. Nadie modifica su propia cuenta.
2. El último administrador activo no se puede degradar ni desactivar.
3. El registro exige el código de invitación válido.
4. Toda acción queda anotada en `usuarios_auditoria`.

La segunda se apoya en `SELECT ... FOR UPDATE` sobre los administradores
activos, con orden de bloqueo fijo (administradores primero, objetivo después).
Sin eso, dos jefes degradándose entre sí a la vez dejarían el sistema sin nadie
con permisos, que es justo lo que la salvaguarda promete impedir.

**Dar de baja es una baja lógica**, no un borrado:
`cotizaciones_log.usuario_id` está declarado con `ON DELETE RESTRICT` y el
historial es información contable que no se puede perder. La cuenta sale del
acceso, conserva su trazabilidad y se puede reactivar.

### La baja surte efecto de inmediato

Un JWT es una promesa firmada válida ocho horas. Si el middleware se quedara
solo con lo que dice el token, un analista degradado seguiría siendo
`ADMIN_COMEX` durante esas horas y una cuenta desactivada podría seguir
cotizando. Por eso `requiereAuth` **relee la fila en cada petición
autenticada**: el token acredita quién es, y `activo` y `rol` se leen del
servidor. Es el precio de que "desactivar" signifique algo.

## Seguridad implementada

- Contraseñas con hash bcrypt, nunca en texto plano. La columna no aparece en
  ninguna respuesta: el modelo consulta con una proyección explícita, así que
  añadir una columna sensible obliga a revisar ese punto.
- JWT verificado en cada ruta protegida, con expiración de 8 h y con la
  vigencia de la cuenta comprobada contra la base en cada petición.
- Control de acceso por rol en el **backend** (ocultar un botón no es
  seguridad: el Analysta recibe 403 aunque llame a la API directamente).
- Aislamiento del historial: un Analista solo recupera sus propias cotizaciones,
  y las **métricas** de la cabecera respetan la misma regla: `/resumen` inyecta
  el `usuario_id` en el servidor, así que el Analista ve sus toneladas y su
  facturación, no las de toda la organización.
- Todas las consultas SQL usan parámetros, sin concatenar entrada del usuario.
- Validación de entrada con Zod en los endpoints que reciben datos.
- Rate limiting con límites distintos para login y para el resto de la API.
- Límite de tamaño y de filas en la carga de tarifas.
- El alta responde el mismo error ante correo inexistente y contraseña
  incorrecta, para no confirmar por diferencia si un correo está registrado.

## Carga de tarifas

La pantalla **Tarifas** (solo Jefatura) acepta `.xlsx`, `.xls` y `.csv` con
estas columnas:

| Columna | Obligatoria | Ejemplo |
| --- | --- | --- |
| `puerto_origen` | Sí | `CNSHA` |
| `puerto_destino` | Sí | `CLSAI` |
| `precio_usd` | Sí | `2450` |
| `tipo_contenedor` | No | `40HC` (válidos: `20`, `40`, `40HC`, `40RF`) |
| `tipo_operacion` | No | `IMPORTACION` o `EXPORTACION` (si no viene: `IMPORTACION`) |
| `dias_viaje_base` | No | `28` |
| `capacidad_max_tn` | No | `25` (23 si el tipo es `20`) |

La importación es **idempotente**: volver a subir la misma ruta actualiza el
precio en vez de duplicar. Se aceptan rutas internacionales → Chile,
Chile → Callao y Chile → destino exterior (exportación). Las filas inválidas se
omiten y se informan al usuario en lugar de abortar toda la carga. Hay una
plantilla descargable en `frontend/public/plantilla-tarifas.csv`.

### La carga da feedback visible

El formulario de **Cargar planilla** muestra siempre qué pasó:

- **Mientras sube**: el botón muestra *"Procesando planilla..."* con su
  indicador de giro y el input queda deshabilitado.
- **Al terminar**: un aviso verde (o amarillo si hubo filas omitidas) con el
  título **"Se procesaron X rutas"**, el archivo procesado y el desglose
  (leídas, nuevas, actualizadas, omitidas y total vigente). Si alguna fila se
  omitió, el aviso permite desplegar el motivo de cada una.
- **Si falla**: un aviso rojo con el mensaje del servidor y el detalle por fila
  (por ejemplo `tipo_operacion invalido: "TRANSITO"`), y el botón vuelve a su
  estado normal para reintentar.

Si no se seleccionó archivo, la pantalla lo dice en vez de quedarse en
silencio. La lista de rutas tarifadas se **recarga sola** al terminar la
importación, con los precios ya actualizados.

El backend acepta `.xlsx`, `.xls` y `.csv` con la misma interfaz: el archivo
se lee en memoria con la librería `xlsx`, se toma **la primera hoja** y los
encabezados se reconocen por nombre (sin distinguir mayúsculas, tildes ni
espacios), de modo que el orden de las columnas da igual.

## Mantenedor de puertos (Jefatura Comex)

La pantalla **Puertos** (`/puertos`), accesible solo para cuentas con rol `ADMIN_COMEX`,
permite administrar el catálogo oficial de puertos:

- **Alta de puertos de origen/destino:** Registro de nombre, país, región geográfica
  (`CHINA`, `EUROPA`, `AMERICA`, `CHILE`) y código UN/LOCODE internacional (ej. `CNNGB`, `DEHAM`).
- **Tarifa inicial integrada:** Al dar de alta un puerto, el administrador puede activar
  opcionalmente una tarifa inicial a un puerto de destino (San Antonio, Valparaíso, etc.),
  dejándolo inmediatamente cotizable en el formulario sin requerir una importación de planilla posterior.
  La tarifa inicial declara si es de **importación** o de **exportación**.
- **Edición y filtros:** Búsqueda en vivo por nombre/código/país y filtrado por región y estado tarifario.
- **Protección contable de borrado:** Si un puerto registra cotizaciones históricas en `cotizaciones_log`,
  el sistema impide su eliminación protegiendo la integridad referencial y la trazabilidad de auditoría.

## Selección del contenedor

El campo `tipo_contenedor` de `POST /cotizaciones/calcular` es opcional. Si se
omite, el backend evalua todas las tarifas de la ruta y elige la de **menor
flete total**. El desempate es: menos contenedores, luego mayor capacidad
(40 pies) y finalmente el tipo. La respuesta incluye
`tipo_contenedor_automatico` y la comparativa `opciones_contenedor`.

Desde la interfaz, el cotizador usa **Automático** por defecto. En
**Opciones avanzadas** se puede forzar 20 pies (23 tn) o 40 pies (25 tn).
Cuando la ruta solo tiene una tarifa, el panel lo informa como la única opción
disponible: no significa que el peso haya activado un tipo High Cube ni que el
sistema haya inventado una tarifa de 20 pies.

Ejemplo para **San Antonio → Callao**, donde existen ambas tarifas:

| Peso | Alternativa 20 pies | Alternativa 40 pies | Selección |
|---|---|---|---|
| 18.000 kg | 1 × 900 = USD 900 | 1 × 970 = USD 970 | 1 × 20 pies |
| 24.000 kg | 2 × 900 = USD 1.800 | 1 × 970 = USD 970 | 1 × 40 pies |
| 50.000 kg | 3 × 900 = USD 2.700 | 2 × 970 = USD 1.940 | 2 × 40 pies |

Las rutas internacionales del seed que solo tienen `40HC` usan ese tipo incluso
con 18 tn. La selección por tonelaje no reemplaza la tarifa: si se desea
comparar 20 pies en esas rutas, primero hay que cargar su tarifa real.

## Verificación

Con la aplicación corriendo en otra terminal:

```bash
npm run verificar        # navegador + API, en ese orden
npm run verificar:web    # solo el navegador
npm run verificar:api    # solo la API
```

- `frontend/scripts/verificar-frontend.js` maneja Chrome Headless por el
  protocolo DevTools y comprueba 91 casos reales de interfaz: montaje, login,
  conversión kg→tn en vivo, cálculo, PDF, historial, búsqueda por referencia,
  selector de operación, costos opcionales, panel de impacto, **carga masiva de
  una planilla `.xlsx` real por el formulario** (con su estado de carga, el
  mensaje de resultado, la recarga de la tabla y el error por fila), permisos
  del Analista, alta real de usuario pendiente de aprobación, persistencia de
  sesión y ausencia de errores de consola.
- `backend/scripts/verificar-api.js` recorre los endpoints de extremo a extremo y
  comprueba 150 casos, incluidos los límites de 23 tn (20 pies) y 25 tn
  (40 pies), la selección automática por costo, las rutas Chile → Callao, la
  separación entre importación y exportación, los costos opcionales, la
  referencia correlativa, la **carga de un `.xlsx` real y de un `.csv`** (con
  fila inválida y con todas las filas inválidas), el registro pendiente de
  aprobación, el aislamiento por rol y el rate limiting.

> La suite de API **sincroniza antes de comprobar** los precios de demostración
> que usa (900 USD, 970 USD, 2450 USD…): si una corrida anterior quedó a
> medias, la suite falla por los datos y no por el código. Al terminar deja
> los precios como estaban.

> El orden importa: la prueba de la API es la última a propósito, porque agota
> el cupo de 20 intentos de login para comprobar el bloqueo. Si la ejecutas por
> separado, **reinicia el backend** antes de volver a iniciar sesión desde el
> navegador: los contadores viven en memoria.

El alta real del navegador solo se ejecuta si la suite recibe el código de
invitación por variable de entorno:

```bash
# PowerShell
$env:REGISTRATION_CODE='un-codigo-de-prueba'; npm run verificar:web
```

Sin esa variable la comprobación se omite y se avisa, porque el backend
responde `403` al registro cuando `REGISTRATION_CODE` no está definida.

### Limpiar las cuentas que crean las pruebas

Las suites de verificación dan de alta usuarios reales (para comprobar el
registro y la aprobación). Para borrarlos y dejar la base como estaba:

```bash
npm run limpiar:pruebas
```

El script **solo** borra cuentas cuyo correo casa con `verificacion.%`,
`prueba.%` o `test.%`; con cualquier otro patrón se niega a correr.

`npm run build` genera el bundle de producción en `frontend/dist`.

### Restablecer los datos de demostración

Las pruebas modifican datos reales: acumulan cotizaciones y cambian precios. Para
volver al estado inicial, detén el backend y ejecuta:

```bash
npm run reset
```

Esto **borra todas las tablas** de la base a la que apunte `DATABASE_URL` y
vuelve a cargar usuarios, puertos, tarifas (33 de importación y 15 de
exportación) y las 18 cotizaciones de ejemplo.

- A diferencia de SQLite, aquí no hace falta detener el backend para borrar:
  PostgreSQL opera con la base en línea. Aun así se recomienda, para no tener
  peticiones a medio camino.
- Por seguridad, el script **se niega a correr** si el nombre de la base no está
  en su lista de conocidos. Para forzar el borrado: `node scripts/reset-db.js --si`.

## Solución de problemas

**`Puerto 4000/4010 ya en uso`**
Ya existe otra aplicación en tu equipo. Cambia `PORT` en `backend/.env` y
actualiza el proxy de destino en `frontend/vite.config.js`.

**`ECONNREFUSED` o `FATAL: database ... does not exist`**
La cadena de `DATABASE_URL` no apunta a ninguna base. Comprueba la conexión con
`npm run db:check` desde `backend/`, que informa versión, tablas y registros
sin modificar nada.

**`no pg_hba.conf entry ... SSL off`**
Falta el parámetro SSL. En Neon y Render hay que usar `?sslmode=verify-full`.

**`El login responde 429`**
Se alcanzaron 20 intentos **fallidos** en 15 minutos. El bloqueo es por cuenta, no
por IP: un login correcto nunca lo agota, y los correos inexistentes se cuentan
por IP para frenar los ataques que prueban miles de cuentas. Si te bloquea a ti,
reinicia el backend para vaciar los contadores en memoria, o espera la ventana.

**`El frontend carga pero no hay datos`**
Comprueba que el backend esté arriba en `/api/v1/health` (ahora consulta la base
de verdad y devuelve 503 si no responde) y que `CORS_ORIGIN` incluya el origen
del frontend.

## Despliegue

La aplicación se publica en dos servicios, porque el frontend es estático y el
backend necesita un proceso Node y la base.

### 1. Base de datos (Neon)

Crea el proyecto en [neon.tech](https://neon.tech) y copia la cadena de conexión
**`-pooler`**. Es la base real: no lo.created Render, que además es redundante.

### 2. Backend en Render

- **Runtime:** Node
- **Root Directory:** `backend`
- **Build Command:** `npm install`
- **Start Command:** `npm start`
- **Health Check Path:** `/api/v1/health`

Variables de entorno:

| Variable | Valor |
| --- | --- |
| `DATABASE_URL` | La cadena `-pooler` de Neon, con `?sslmode=verify-full` |
| `JWT_SECRET` | Una propia, generada con `node -e "console.log(require('crypto').randomBytes(48).toString('base64url'))"` |
| `NODE_ENV` | `production` |
| `CORS_ORIGIN` | Los dominios de Vercel separados por coma, por ejemplo `https://cintac.vercel.app,https://cintac-abc123-usuario.vercel.app` |
| `REGISTRATION_CODE` | El código de invitación, mínimo 6 caracteres |
| `PORT` | Lo asigna Render; no lo fijes |

Al guardar la variable, Render reinicia el servicio por su cuenta: no hace falta
lanzar un despliegue a mano. Y **no hay migración que correr**: `server.js`
llama a `inicializarEsquema()` antes de escuchar, que ejecuta
`backend/src/db/schema.sql` entero con `CREATE TABLE IF NOT EXISTS`. La tabla
`usuarios_auditoria` aparece sola en el primer arranque tras el despliegue.

> `REGISTRATION_CODE` es la única puerta de un endpoint público, así que se
> comparte por un canal que no sea el repositorio. **Borrarla cierra el
> registro** sin tocar una línea de código: el sistema falla cerrado, no
> abierto. Para rotarla, edita la variable.

El proceso se detiene al arrancar si falta `DATABASE_URL` o si `JWT_SECRET` sigue
siendo el de desarrollo, para que el fallo sea visible en el log del despliegue
y no un `500` en cada petición.

La primera vez, carga los datos desde tu máquina (el seed corre contra la misma
base, no necesitas una segunda base):

```bash
cd backend && npm run seed
```

### 3. Frontend en Vercel

- **Framework Preset:** Vite
- **Root Directory:** `frontend`
- **Build Command:** `npm run build`
- **Output Directory:** `dist`

Variable de entorno:

| Variable | Valor |
| --- | --- |
| `VITE_API_URL` | `https://tu-backend.onrender.com/api/v1` |

La variable es obligatoria, no opcional: `frontend/src/api/client.js` resuelve la
URL base desde `VITE_API_URL` y cae en `/api/v1` solo si no está definida.

```js
const BASE_URL = (import.meta.env.VITE_API_URL ?? '/api/v1').replace(/\/+$/, '');
```

En desarrollo esa ruta relativa la resuelve el proxy de Vite contra
`localhost:4010`. En producción **no hay proxy**, así que `/api/v1` consultaría al
propio dominio de Vercel, que solo sirve archivos estáticos: respondería con el
`index.html` de la SPA y el login fallaría al leer ese HTML como JSON. Vite
incrusta el valor en el bundle al compilar, por eso hay que definirlo en el
panel de Vercel para **Production y Preview** antes de cada despliegue.

Dos síntomas sirven para diagnosticar:

| Síntoma | Causa |
| --- | --- |
| Login responde `404` | `VITE_API_URL` sin definir, o mal definida |
| Login responde `200` con `text/html` | La petición cayó en Vercel, no en la API |

Para comprobar el valor real que quedó incrustado, tras compilar:

```bash
cd frontend
VITE_API_URL=https://tu-backend.onrender.com/api/v1 npm run build
grep -ro "onrender.com" dist/assets | head
```

### Rutas internas de la SPA

La app usa rutas del navegador (`/login`, `/cotizaciones`, ...), pero un build de
Vite genera archivos estáticos y no existe un archivo llamado `login`. Por eso
`frontend/vercel.json` declara una reescritura de respaldo:

```json
{ "rewrites": [{ "source": "/((?!api/).*)", "destination": "/index.html" }] }
```

Vercel la aplica **solo cuando ninguna ruta coincide con un archivo del build**,
de modo que los assets siguen serviéndose normalmente. La exclusión de `api/` es
deliberada: deja que `/api/*` siga devolviendo `404` en lugar de un `200` con
HTML, que es mucho más difícil de interpretar al diagnosticar.

Sin este archivo, entrar directo a `/login` o refrescar en una ruta interna
devuelve la página `404` de Vercel.

Cuando cambies la URL de Vercel, vuelve a guardarla en `CORS_ORIGIN` del backend:
CORS usa `credentials: true`, por lo que no admite `*`.

## Base de datos

PostgreSQL, alojado en Neon. El esquema vive en un solo archivo,
`backend/src/db/schema.sql`: no hay variantes que mantener sincronizadas, que
era justo el riesgo del enfoque SQLite + PostgreSQL en paralelo.

El esquema se crea solo en el primer arranque (`CREATE TABLE IF NOT EXISTS`) y
se puebla con `npm run seed`, que es idempotente.

Cinco tablas:

| Tabla | Contenido |
| --- | --- |
| `usuarios` | Cuentas con rol (`ADMIN_COMEX` o `ANALISTA`) y hash bcrypt |
| `puertos` | Puertos disponibles |
| `tarifas_flete` | Precio, tránsito y capacidad por puerto de origen/destino, tipo de contenedor y tipo de operación |
| `cotizaciones_log` | Historial de cotizaciones con su desglose completo, la operación y los costos opcionales |
| `usuarios_auditoria` | Bitácora de altas, cambios y bajas de usuarios |

Decisiones de diseño relevantes para PostgreSQL:

- **El esquema se aplica en cada arranque, no solo el primero.** `schema.sql`
  usa `CREATE TABLE IF NOT EXISTS` y, para las columnas nuevas, bloques `DO`
  que consultan `information_schema`: PostgreSQL no tiene `ADD COLUMN IF NOT
  EXISTS` y el archivo se ejecuta completo en cada boot. Las columnas nuevas
  llevan `DEFAULT`, así que la migración de datos es automática: las tarifas y
  cotizaciones existentes quedaron como `IMPORTACION` sin ningún `UPDATE`.
- **La clave única de las tarifas incluye la operación**
  `(origen, destino, tipo_contenedor, tipo_operacion)`, porque la misma ruta
  tiene precio propio para importación y para exportación. La clave vieja se
  elimina consultando `pg_constraint`: PostgreSQL genera ese nombre a partir de
  las columnas y lo trunca a 63 caracteres, así que el nombre real en la base no
  es el que se espera.
- **`NUMERIC` e `int8` se convierten a `Number`** al leer. PostgreSQL los entrega
  como texto para no perder precisión; la app necesita aritmética normal, y los
  valores son magnitudes que caben holgadamente en un `Number` de JavaScript. La
  precisión exacta se conserva en la base.
- **Las búsquedas usan `ILIKE`.** En PostgreSQL `LIKE` distingue mayúsculas, a
  diferencia de SQLite, así que un filtro por "shanghai" habría dejado de
  encontrar "Shanghai" sin avisar.
- **Las escrituras usan `RETURNING`.** Evita el `SELECT` de verificación que
  hacía falta antes para obtener el id insertado.
- **La importación de tarifas escribe dentro de una transacción.** Las filas
  inválidas se omiten y se reportan; las válidas se confirman juntas. Si ocurre
  un error inesperado de base, la transacción revierte todo.
- **El pool es de 10 conexiones** (`max: 10`), acorde al plan gratuito de Neon y
  al único proceso Node que levanta Render.
- **La referencia correlativa no es una columna**: se deriva del `id`, que ya es
  correlativo. Así no hay una secuencia que mantener ni una columna que pueda
  quedar desalineada.

Para construir el esquema manualmente o crear una base vacía:

```bash
psql "$DATABASE_URL" -f backend/src/db/schema.sql
```

## Licencia

Proyecto académico. Datos de demostración ficticios, solo para fines
educativos.
