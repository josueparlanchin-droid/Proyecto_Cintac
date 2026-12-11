/**
 * db/schema.sql
 * -----------------------------------------------------------------
 * Esquema de la base de datos (PostgreSQL).
 *
 * Convencion de nombres: snake_case en tablas y columnas, FKs explicitas.
 *
 * El motor es PostgreSQL desde la migracion a Neon: se eliminaron los
 * `PRAGMA`, el `AUTOINCREMENT` y las fechas como TEXT.
 *
 * Diferencias de tipo frente a la version SQLite que usaba el MVP:
 *   SERIAL     en vez de INTEGER PRIMARY KEY AUTOINCREMENT
 *   TIMESTAMPTZ en vez de TEXT con datetime('now')
 *   BOOLEAN    en vez de INTEGER 0/1
 *   NUMERIC    en vez de REAL (dinero: evita errores de coma flotante)
 *
 * Sobre NUMERIC: Postgres devuelve los numeric como texto para no perder
 * precision. El driver los convierte a Number en config/db.js, porque el
 * motor de calculo necesita operar aritmeticamente con ellos.
 */

-- ------------------------------------------------------------------
-- usuarios: credenciales de acceso y rol del analista
--   rol = 'ADMIN_COMEX' -> Jefatura Comex (acceso total)
--   rol = 'ANALISTA'    -> Analista Comex (opera, no elimina)
-- ------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS usuarios (
  id          SERIAL PRIMARY KEY,
  nombre      VARCHAR(160) NOT NULL,
  email       VARCHAR(160) NOT NULL UNIQUE,
  password    VARCHAR(255) NOT NULL,       -- hash bcrypt, NUNCA en texto plano
  rol         VARCHAR(20)  NOT NULL DEFAULT 'ANALISTA'
             CHECK (rol IN ('ADMIN_COMEX', 'ANALISTA')),
  activo      BOOLEAN      NOT NULL DEFAULT TRUE,
  creado_en   TIMESTAMPTZ  NOT NULL DEFAULT NOW()
);

-- UNIQUE ya crea indice sobre email; este indice propio es redundante.
-- Se conserva como indice explicito unicamente si mas adelante se busca
-- por una expresion, por ejemplo LOWER(email). Ver README (PostgreSQL).

-- ------------------------------------------------------------------
-- puertos: catalogo de puertos de origen y destino.
--   La validez de una ruta la define la existencia de una tarifa en
--   tarifas_flete, no la region del puerto: hay rutas Chile -> Peru
--   ademas de las rutas China/Europa/America -> Chile.
-- ------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS puertos (
  id           SERIAL PRIMARY KEY,
  nombre       VARCHAR(160) NOT NULL,
  pais_origen  VARCHAR(80)  NOT NULL,
  region       VARCHAR(20)  NOT NULL
               CHECK (region IN ('CHINA', 'EUROPA', 'AMERICA', 'CHILE')),
  codigo       VARCHAR(12)  NOT NULL UNIQUE   -- ejemplo: CNSHA
);

CREATE INDEX IF NOT EXISTS idx_puertos_region ON puertos (region);

-- ------------------------------------------------------------------
-- tarifas_flete: precio por ruta, tipo de contenedor y tipo de operacion.
--   capacidad_max_tn proviene de la DATA, no de un numero magico en el
--   codigo: por eso el limite de 25 tn es auditable y configurable.
--
--   tipo_operacion separa IMPORTACION de EXPORTACION: la misma ruta en
--   sentido inverso tiene otro precio, asi que la clave unica incluye la
--   operacion y no solo origen, destino y tipo de contenedor.
-- ------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS tarifas_flete (
  id                  SERIAL PRIMARY KEY,
  puerto_origen_id    INTEGER      NOT NULL REFERENCES puertos (id) ON DELETE CASCADE,
  puerto_destino_id   INTEGER      NOT NULL REFERENCES puertos (id) ON DELETE CASCADE,
  tipo_contenedor     VARCHAR(8)   NOT NULL DEFAULT '40HC'
                      CHECK (tipo_contenedor IN ('20', '40', '40HC', '40RF')),
  tipo_operacion      VARCHAR(12)  NOT NULL DEFAULT 'IMPORTACION'
                      CHECK (tipo_operacion IN ('IMPORTACION', 'EXPORTACION')),
  precio_usd          NUMERIC(12,2) NOT NULL CHECK (precio_usd > 0),
  dias_viaje_base     INTEGER      NOT NULL CHECK (dias_viaje_base > 0),
  capacidad_max_tn    NUMERIC(6,2)  NOT NULL DEFAULT 25 CHECK (capacidad_max_tn > 0),
  actualizado_en      TIMESTAMPTZ  NOT NULL DEFAULT NOW(),
  CONSTRAINT tarifas_flete_unica
    UNIQUE (puerto_origen_id, puerto_destino_id, tipo_contenedor, tipo_operacion)
);

CREATE INDEX IF NOT EXISTS idx_tarifas_ruta
  ON tarifas_flete (puerto_origen_id, puerto_destino_id);

-- ------------------------------------------------------------------
-- cotizaciones_log: bitacora inmutable de cada simulacion realizada.
-- Se guardan los factores del calculo (no solo el resultado) para que
-- el informe pueda reconstruirse y auditarse meses despues.
-- ------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS cotizaciones_log (
  id                       SERIAL PRIMARY KEY,
  usuario_id               INTEGER      NOT NULL REFERENCES usuarios (id) ON DELETE RESTRICT,

  -- Datos de la carga
  peso_kg                  NUMERIC(14,3) NOT NULL CHECK (peso_kg > 0),
  toneladas                NUMERIC(14,3) NOT NULL CHECK (toneladas > 0),
  cantidad_contenedores    INTEGER      NOT NULL CHECK (cantidad_contenedores > 0),

  -- Ruta
  puerto_origen_id         INTEGER      NOT NULL REFERENCES puertos (id) ON DELETE RESTRICT,
  puerto_destino_id        INTEGER      NOT NULL REFERENCES puertos (id) ON DELETE RESTRICT,
  tipo_contenedor          VARCHAR(8)   NOT NULL DEFAULT '40HC',
  dias_viaje_base          INTEGER      NOT NULL,

  -- Tipo de operacion comercial
  tipo_operacion           VARCHAR(12)  NOT NULL DEFAULT 'IMPORTACION'
                           CHECK (tipo_operacion IN ('IMPORTACION', 'EXPORTACION')),

  -- Factores del calculo
  valor_mercaderia_usd     NUMERIC(14,2) CHECK (valor_mercaderia_usd IS NULL OR valor_mercaderia_usd > 0),
  capacidad_max_tn         NUMERIC(6,2)  NOT NULL,
  precio_contenedor_usd    NUMERIC(12,2) NOT NULL,
  dias_contingencia        INTEGER      NOT NULL DEFAULT 0 CHECK (dias_contingencia >= 0),

  -- Costos opcionales informados por el usuario (0 si no se informan)
  costo_flete_local        NUMERIC(14,2) NOT NULL DEFAULT 0 CHECK (costo_flete_local >= 0),
  gastos_puerto            NUMERIC(14,2) NOT NULL DEFAULT 0 CHECK (gastos_puerto >= 0),

  -- Resultados
  costo_flete_usd          NUMERIC(14,2) NOT NULL,
  seguro_usd               NUMERIC(14,2) NOT NULL,
  valor_cif_usd            NUMERIC(14,2) NOT NULL,
  impuesto_19_cif_usd      NUMERIC(14,2) NOT NULL,
  costo_total_usd          NUMERIC(14,2) NOT NULL,
  dias_transito            INTEGER      NOT NULL,

  fecha_creacion           TIMESTAMPTZ  NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_cotizaciones_usuario  ON cotizaciones_log (usuario_id);
CREATE INDEX IF NOT EXISTS idx_cotizaciones_fecha    ON cotizaciones_log (fecha_creacion DESC);
CREATE INDEX IF NOT EXISTS idx_cotizaciones_origen   ON cotizaciones_log (puerto_origen_id);

-- ------------------------------------------------------------------
-- usuarios_auditoria: bitacora de las acciones de administracion.
--   Sin esta tabla, un cambio de rol o una baja son indistinguibles de
--   una carga directa de base de datos. Es lo que permite reconstruir
--   "quien dejo a este analista sin acceso y cuando".
--
--   Se guarda `administrador_email` ADEMAS del id: si esa cuenta se
--   elimina o se degrada, el registro historico sigue siendo legible.
--
--   ON DELETE CASCADE sobre el objetivo porque el usuario puede ser
--   borrado en el futuro y no queremos huerfanos. ON DELETE SET NULL
--   sobre el responsable para no perder trazabilidad cuando el propio
--   administrador desaparece.
-- ------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS usuarios_auditoria (
  id                  SERIAL PRIMARY KEY,
  usuario_objetivo_id INTEGER      NOT NULL REFERENCES usuarios (id) ON DELETE CASCADE,
  administrador_id    INTEGER      REFERENCES usuarios (id) ON DELETE SET NULL,
  administrador_email VARCHAR(160),
  accion              VARCHAR(30)  NOT NULL
                      CHECK (accion IN ('REGISTRO', 'ACTIVAR', 'DESACTIVAR', 'CAMBIAR_ROL')),
  rol_anterior        VARCHAR(20)  CHECK (rol_anterior IS NULL OR rol_anterior IN ('ADMIN_COMEX', 'ANALISTA')),
  rol_nuevo           VARCHAR(20)  CHECK (rol_nuevo    IS NULL OR rol_nuevo    IN ('ADMIN_COMEX', 'ANALISTA')),
  detalle             TEXT,
  creado_en           TIMESTAMPTZ  NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_auditoria_objetivo ON usuarios_auditoria (usuario_objetivo_id);
CREATE INDEX IF NOT EXISTS idx_auditoria_fecha    ON usuarios_auditoria (creado_en DESC);

-- ------------------------------------------------------------------
-- Migracion idempotente: el valor de la carga paso de obligatorio a
-- opcional. CREATE TABLE IF NOT EXISTS no modifica una tabla ya creada,
-- asi que estas sentencias se ejecutan en cada arranque para dejar la
-- columna nullable y con el CHECK correcto en bases existentes.
-- ------------------------------------------------------------------
ALTER TABLE cotizaciones_log ALTER COLUMN valor_mercaderia_usd DROP NOT NULL;
ALTER TABLE cotizaciones_log DROP CONSTRAINT IF EXISTS cotizaciones_log_valor_mercaderia_usd_check;
ALTER TABLE cotizaciones_log
  ADD CONSTRAINT cotizaciones_log_valor_mercaderia_usd_check
  CHECK (valor_mercaderia_usd IS NULL OR valor_mercaderia_usd > 0);

-- ------------------------------------------------------------------
-- Migracion idempotente: separacion entre IMPORTACION y EXPORTACION y
-- costos opcionales (flete local y gastos en puerto).
--
-- PostgreSQL no tiene `ADD COLUMN IF NOT EXISTS`, y este archivo se
-- ejecuta COMPLETO en cada arranque (config/db.js llama a
-- inicializarEsquema() antes de listen). Por eso cada columna se agrega
-- dentro de un bloque DO que consulta information_schema: si la columna
-- ya existe, el ALTER no se ejecuta y el arranque siguiente tampoco
-- falla.
--
-- El DEFAULT hace el trabajo de la migracion de datos: las cotizaciones y
-- las tarifas que ya existen quedan como IMPORTACION sin ningun UPDATE.
-- ------------------------------------------------------------------
DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM information_schema.columns
    WHERE table_name = 'cotizaciones_log' AND column_name = 'tipo_operacion'
  ) THEN
    ALTER TABLE cotizaciones_log
      ADD COLUMN tipo_operacion VARCHAR(12) NOT NULL DEFAULT 'IMPORTACION'
      CHECK (tipo_operacion IN ('IMPORTACION', 'EXPORTACION'));
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM information_schema.columns
    WHERE table_name = 'cotizaciones_log' AND column_name = 'costo_flete_local'
  ) THEN
    ALTER TABLE cotizaciones_log
      ADD COLUMN costo_flete_local NUMERIC(14,2) NOT NULL DEFAULT 0
      CHECK (costo_flete_local >= 0);
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM information_schema.columns
    WHERE table_name = 'cotizaciones_log' AND column_name = 'gastos_puerto'
  ) THEN
    ALTER TABLE cotizaciones_log
      ADD COLUMN gastos_puerto NUMERIC(14,2) NOT NULL DEFAULT 0
      CHECK (gastos_puerto >= 0);
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM information_schema.columns
    WHERE table_name = 'tarifas_flete' AND column_name = 'tipo_operacion'
  ) THEN
    ALTER TABLE tarifas_flete
      ADD COLUMN tipo_operacion VARCHAR(12) NOT NULL DEFAULT 'IMPORTACION'
      CHECK (tipo_operacion IN ('IMPORTACION', 'EXPORTACION'));
  END IF;
END $$;

-- ------------------------------------------------------------------
-- La clave unica de las tarifas pasa a incluir la operacion: la misma
-- ruta puede tener precio de importacion y de exportacion.
--
-- NO se usa `DROP CONSTRAINT IF EXISTS <nombre>` porque PostgreSQL
-- genera ese nombre a partir de las columnas y lo TRUNCA a 63
-- caracteres: el nombre real en la base no es el que se espera. Por eso
-- se busca en el catalogo cualquier UNIQUE de la tabla que mention las
-- columnas de la clave vieja y que NO mencione tipo_operacion, y se
-- elimina por el nombre que la base realmente tiene.
-- ------------------------------------------------------------------
DO $$
DECLARE
  constraint_vieja TEXT;
BEGIN
  SELECT conname INTO constraint_vieja
  FROM pg_constraint
  WHERE conrelid = 'tarifas_flete'::regclass
    AND contype = 'u'
    AND pg_get_constraintdef(oid) LIKE '%puerto_origen_id%'
    AND pg_get_constraintdef(oid) LIKE '%tipo_contenedor%'
    AND pg_get_constraintdef(oid) NOT LIKE '%tipo_operacion%'
  LIMIT 1;

  IF constraint_vieja IS NOT NULL THEN
    EXECUTE format('ALTER TABLE tarifas_flete DROP CONSTRAINT %I', constraint_vieja);
  END IF;
END $$;

CREATE UNIQUE INDEX IF NOT EXISTS tarifas_flete_unica
  ON tarifas_flete (puerto_origen_id, puerto_destino_id, tipo_contenedor, tipo_operacion);

CREATE INDEX IF NOT EXISTS idx_cotizaciones_tipo_operacion
  ON cotizaciones_log (tipo_operacion);
