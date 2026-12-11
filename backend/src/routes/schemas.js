/**
 * routes/schemas.js
 * -----------------------------------------------------------------
 * Esquemas Zod de entrada, en un solo archivo para que las reglas de
 * validacion se puedan revisar de un vistazo durante la defensa.
 *
 * Aqui es donde se bloquean los casos que menciona el enunciado:
 * pesos negativos, pesos cero y campos vacios.
 */

import { z } from 'zod';
import {
  DIAS_CONTINGENCIA_MAX,
  DOMINIO_CORREO,
  MONTO_MAXIMO_COSTO_ADICIONAL,
  PESO_MAXIMO_KG,
  TIPOS_CONTENEDOR,
  TIPOS_OPERACION,
} from '../utils/constantes.js';

/** Numero positivo finito, sin notacion cientifica ni valores absurdamente grandes. */
const numeroPositivo = (etiqueta, maximo) =>
  z.coerce
    .number({ message: `${etiqueta} debe ser numerico.` })
    .positive(`${etiqueta} debe ser mayor que cero.`)
    .finite(`${etiqueta} debe ser un numero valido.`)
    .refine((n) => n <= maximo, `${etiqueta} no puede superar ${maximo}.`);

/**
 * Numero positivo opcional. Un campo enviado vacio ('' o null) se interpreta
 * como "no informado" y no como cero: el valor de la carga es un dato que el
 * usuario puede no conocer al momento de cotizar.
 */
const numeroPositivoOpcional = (etiqueta, maximo) =>
  z.preprocess(
    (valor) => (valor === '' || valor === null ? undefined : valor),
    numeroPositivo(etiqueta, maximo).optional(),
  );

/**
 * Numero no negativo opcional.
 *
 * A diferencia de `numeroPositivoOpcional`, este SI acepta el cero: los
 * costos opcionales (flete local y gastos en puerto) valen cero cuando el
 * usuario no los conoce, y cero es un dato valido, no un dato faltante.
 */
const numeroNoNegativoOpcional = (etiqueta, maximo) =>
  z.preprocess(
    (valor) => (valor === '' || valor === null ? undefined : valor),
    z.coerce
      .number({ message: `${etiqueta} debe ser numerico.` })
      .min(0, `${etiqueta} no puede ser negativo.`)
      .finite(`${etiqueta} debe ser un numero valido.`)
      .refine((n) => n <= maximo, `${etiqueta} no puede superar ${maximo}.`)
      .optional(),
  );

/** IDs de base de datos: enteros positivos. */
const idPositivo = z.coerce
  .number({ message: 'Identificador invalido.' })
  .int('El identificador debe ser un numero entero.')
  .positive('El identificador debe ser mayor que cero.');

// ------------------------------------------------------------------
// POST /api/v1/auth/login
// ------------------------------------------------------------------
export const esquemaLogin = z
  .object({
    email: z
      .string({ message: 'El correo es obligatorio.' })
      .trim()
      .min(1, 'El correo es obligatorio.')
      .email('El formato del correo no es valido.')
      .max(160, 'El correo es demasiado largo.'),
    password: z
      .string({ message: 'La contrasena es obligatoria.' })
      .min(1, 'La contrasena es obligatoria.')
      .max(128, 'La contrasena es demasiado larga.'),
  })
  .strict('Campos no esperados en la solicitud.');

// ------------------------------------------------------------------
// POST /api/v1/cotizaciones/calcular
// ------------------------------------------------------------------
export const esquemaCalculo = z
  .object({
    peso_kg: numeroPositivo('El peso', PESO_MAXIMO_KG),

    valor_mercaderia_usd: numeroPositivoOpcional('El valor de la mercaderia', 500_000_000),

    /**
     * Costos opcionales que informa el usuario: traslado inland hasta el
     * puerto y gastos portuarios. Si no se informan valen cero, y el cero es
     * un dato valido (a diferencia del valor de la mercaderia, que no
     * informado significa "no conocido").
     */
    costo_flete_local: numeroNoNegativoOpcional('El flete local', MONTO_MAXIMO_COSTO_ADICIONAL),
    gastos_puerto: numeroNoNegativoOpcional('Los gastos en puerto', MONTO_MAXIMO_COSTO_ADICIONAL),

    puerto_origen_id: idPositivo,
    puerto_destino_id: idPositivo,

    /**
     * IMPORTACION: la carga entra al pais. EXPORTACION: la carga sale.
     * No es solo una etiqueta: cambia las tarifas disponibles, los puertos
     * que se ofrecen y la formula del total.
     */
    tipo_operacion: z.preprocess(
      (valor) => (valor === '' || valor === null ? undefined : valor),
      z
        .enum([...TIPOS_OPERACION], {
          message: 'Tipo de operacion no valido.',
        })
        .optional(),
    ),

    dias_contingencia: z.coerce
      .number({ message: 'Los dias de contingencia deben ser numericos.' })
      .int('Los dias de contingencia deben ser un numero entero.')
      .min(0, 'Los dias de contingencia no pueden ser negativos.')
      .max(DIAS_CONTINGENCIA_MAX, `Los dias de contingencia no pueden superar ${DIAS_CONTINGENCIA_MAX}.`)
      .default(0),

    /**
     * Si se omite (o llega vacio), el motor evalua todas las tarifas de la
     * ruta y elige la de menor costo. El valor explicito solo se usa para
     * forzar un tipo desde las opciones avanzadas.
     */
    tipo_contenedor: z.preprocess(
      (valor) => (valor === '' || valor === null ? undefined : valor),
      z
        .enum([...TIPOS_CONTENEDOR], {
          message: 'Tipo de contenedor no valido.',
        })
        .optional(),
    ),

    /** Si es false, el calculo se devuelve sin persistir (modo simulacion). */
    guardar: z.coerce.boolean().default(true),
  })
  .strict('Campos no esperados en la solicitud.');

// ------------------------------------------------------------------
// GET /api/v1/cotizaciones/historial  (query params)
// ------------------------------------------------------------------
export const esquemaHistorial = z.object({
  puerto_origen_id: idPositivo.optional(),
  puerto_destino_id: idPositivo.optional(),
  busqueda: z.string().trim().max(120).optional(),
  tipo_operacion: z.enum([...TIPOS_OPERACION]).optional(),
  desde: z.iso.date('La fecha de inicio debe tener formato YYYY-MM-DD.').optional(),
  hasta: z.iso.date('La fecha de termino debe tener formato YYYY-MM-DD.').optional(),
  pagina: z.coerce.number().int().min(1).default(1),
  porPagina: z.coerce.number().int().min(1).max(100).default(10),
});

// ------------------------------------------------------------------
// GET /api/v1/cotizaciones/:id
// ------------------------------------------------------------------
export const esquemaIdCotizacion = z.object({ id: idPositivo });

// ------------------------------------------------------------------
// GET /api/v1/puertos
// ------------------------------------------------------------------
export const esquemaConsultaPuertos = z.object({
  region: z.enum(['CHINA', 'EUROPA', 'AMERICA', 'CHILE']).optional(),
  tipo_operacion: z.enum([...TIPOS_OPERACION]).optional(),
});

// ------------------------------------------------------------------
// POST /api/v1/auth/registro
// ------------------------------------------------------------------
// Aqui esta la diferencia entre el login y el registro: el login acepta
// cualquier contrasena porque la Definio el administrador, pero una clave
// que elige el usuario en el momento debe medirse con un estandar minimo.
//
// Las cinco reglas salen de una sola expresion regular, para que la lista
// no pueda quedar medio actualizada. Los mensajes van campo a campo porque
// el formulario los pinta debajo del input que fallo.
export const esquemaRegistro = z
  .object({
    nombre: z
      .string({ message: 'El nombre es obligatorio.' })
      .trim()
      .min(1, 'El nombre es obligatorio.')
      .max(160, 'El nombre es demasiado largo.'),
    email: z
      .string({ message: 'El correo es obligatorio.' })
      .trim()
      .min(1, 'El correo es obligatorio.')
      .email('El formato del correo no es valido.')
      .max(160, 'El correo es demasiado largo.')
      // Uso interno exclusivo: solo las cuentas del dominio corporativo pueden
      // solicitar una cuenta. El dominio se compara en minusculas para que
      // "Alguien@CINTAC.CL" sea la misma cuenta que "alguien@cintac.cl".
      .refine(
        (correo) => correo.toLowerCase().endsWith(`@${DOMINIO_CORREO}`),
        `El correo debe ser del dominio @${DOMINIO_CORREO}.`,
      ),
    codigoInvitacion: z
      .string({ message: 'El codigo de invitacion es obligatorio.' })
      .trim()
      .min(1, 'El codigo de invitacion es obligatorio.')
      .max(120, 'El codigo de invitacion es demasiado largo.'),
    password: z
      .string({ message: 'La contrasena es obligatoria.' })
      .min(8, 'La contrasena debe tener al menos 8 caracteres.')
      .max(128, 'La contrasena es demasiado larga.')
      .regex(
        /^(?=.*[a-z])(?=.*[A-Z])(?=.*\d)(?=.*[^A-Za-z0-9])\S+$/,
        'Debe incluir al menos una minuscula, una mayuscula, un numero y un caracter especial.',
      ),
    passwordRepeticion: z
      .string({ message: 'Debe repetir la contrasena.' })
      .min(1, 'Debe repetir la contrasena.'),
  })
  .strict('Campos no esperados en la solicitud.')
  // La repeticion se compara como SCHEMA y no en el servicio: es una regla de
  // forma del dato, no una regla de negocio, asi que su error debe llegar
  // como 400 de validacion y no como una excepcion de servicio.
  .refine((datos) => datos.password === datos.passwordRepeticion, {
    message: 'Las contrasenas no coinciden.',
    path: ['passwordRepeticion'],
  });

// ------------------------------------------------------------------
// PATCH /api/v1/usuarios/:id/rol
// ------------------------------------------------------------------
export const esquemaCambioRol = z
  .object({
    rol: z.enum(['ADMIN_COMEX', 'ANALISTA'], {
      message: 'Rol no valido.',
      errorMap: () => ({ message: 'Rol no valido.' }),
    }),
  })
  .strict('Campos no esperados en la solicitud.');

// ------------------------------------------------------------------
// PATCH /api/v1/usuarios/:id/activo
// ------------------------------------------------------------------
// Se acepta el wrapper `{ activo: true }` y no un booleano suelto en el
// cuerpo para que la peticion sea explicita y extensible.
export const esquemaCambioActivo = z
  .object({
    activo: z.boolean({ message: 'Debe indicar true para activar o false para desactivar.' }),
  })
  .strict('Campos no esperados en la solicitud.');

// ------------------------------------------------------------------
// Parametros :id de las rutas de usuarios
// ------------------------------------------------------------------
export const esquemaIdUsuario = z.object({ id: idPositivo });

// ------------------------------------------------------------------
// Parametros :id de las rutas de puertos
// ------------------------------------------------------------------
export const esquemaIdPuerto = z.object({ id: idPositivo });

// ------------------------------------------------------------------
// POST /api/v1/puertos  (Crear nuevo puerto de origen/destino)
// ------------------------------------------------------------------
export const esquemaCrearPuerto = z
  .object({
    nombre: z
      .string({ message: 'El nombre del puerto es obligatorio.' })
      .trim()
      .min(2, 'El nombre debe tener al menos 2 caracteres.')
      .max(160, 'El nombre es demasiado largo.'),
    pais_origen: z
      .string({ message: 'El pais de origen es obligatorio.' })
      .trim()
      .min(2, 'El pais debe tener al menos 2 caracteres.')
      .max(80, 'El pais es demasiado largo.'),
    region: z.enum(['CHINA', 'EUROPA', 'AMERICA', 'CHILE'], {
      message: 'Region no valida. Valores permitidos: CHINA, EUROPA, AMERICA, CHILE.',
    }),
    codigo: z
      .string({ message: 'El codigo UN/LOCODE es obligatorio.' })
      .trim()
      .toUpperCase()
      .min(2, 'El codigo debe tener al menos 2 caracteres.')
      .max(12, 'El codigo no puede superar 12 caracteres.')
      .regex(/^[A-Z0-9]+$/, 'El codigo debe contener solo letras y numeros sin espacios.'),
    tarifa_inicial: z
      .object({
        puerto_destino_id: idPositivo,
        tipo_contenedor: z.enum([...TIPOS_CONTENEDOR]).default('40HC'),
        tipo_operacion: z.enum([...TIPOS_OPERACION]).default('IMPORTACION'),
        precio_usd: numeroPositivo('El precio de la tarifa inicial', 1_000_000),
        dias_viaje_base: z.coerce
          .number({ message: 'Los dias de viaje base deben ser numericos.' })
          .int('Los dias de viaje deben ser enteros.')
          .min(1, 'Los dias de viaje deben ser al menos 1.')
          .max(180, 'Los dias de viaje no pueden superar 180.'),
        capacidad_max_tn: z.coerce.number().positive().default(25),
      })
      .optional(),
  })
  .strict('Campos no esperados en la solicitud.');

// ------------------------------------------------------------------
// PUT /api/v1/puertos/:id  (Editar puerto existente)
// ------------------------------------------------------------------
export const esquemaEditarPuerto = z
  .object({
    nombre: z
      .string({ message: 'El nombre del puerto es obligatorio.' })
      .trim()
      .min(2, 'El nombre debe tener al menos 2 caracteres.')
      .max(160, 'El nombre es demasiado largo.'),
    pais_origen: z
      .string({ message: 'El pais de origen es obligatorio.' })
      .trim()
      .min(2, 'El pais debe tener al menos 2 caracteres.')
      .max(80, 'El pais es demasiado largo.'),
    region: z.enum(['CHINA', 'EUROPA', 'AMERICA', 'CHILE'], {
      message: 'Region no valida. Valores permitidos: CHINA, EUROPA, AMERICA, CHILE.',
    }),
    codigo: z
      .string({ message: 'El codigo UN/LOCODE es obligatorio.' })
      .trim()
      .toUpperCase()
      .min(2, 'El codigo debe tener al menos 2 caracteres.')
      .max(12, 'El codigo no puede superar 12 caracteres.')
      .regex(/^[A-Z0-9]+$/, 'El codigo debe contener solo letras y numeros sin espacios.'),
  })
  .strict('Campos no esperados en la solicitud.');