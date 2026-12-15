/**
 * scripts/verificar-frontend.js
 * -----------------------------------------------------------------
 * Prueba de renderizado real con Chrome headless.
 *
 * Comprueba que la aplicacion React monta, que el login funciona y que
 * la pantalla del cotizador pinta el resultado del calculo. La API ya
 * esta verificada aparte con `npm run verificar`.
 *
 * Requiere que esten levantados:
 *   - backend  en http://localhost:4010
 *   - frontend en http://localhost:5173
 *   - Google Chrome instalado
 *
 * Uso:  node scripts/verificar-frontend.js
 */

import { spawn } from 'node:child_process';
import { mkdtempSync, rmSync, existsSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createConnection } from 'node:net';
import * as XLSX from 'xlsx';

const FRONTEND = 'http://localhost:5173';
const API = 'http://localhost:4010';

const CHROME =
  [
    join(process.env.ProgramFiles ?? '', 'Google', 'Chrome', 'Application', 'chrome.exe'),
    join(process.env['ProgramFiles(x86)'] ?? '', 'Google', 'Chrome', 'Application', 'chrome.exe'),
    join(process.env.LOCALAPPDATA ?? '', 'Google', 'Chrome', 'Application', 'chrome.exe'),
    join(process.env.ProgramFiles ?? '', 'Microsoft', 'Edge', 'Application', 'msedge.exe'),
  ].find((ruta) => ruta && existsSync(ruta)) ?? null;

// ------------------------------------------------------------------
let total = 0;
let fallos = 0;

function comprobar(descripcion, condicion, detalle = '') {
  total += 1;
  if (condicion) {
    console.log(`  OK    ${descripcion}${detalle ? `\n          ${detalle}` : ''}`);
  } else {
    fallos += 1;
    console.log(` [FALLA] ${descripcion}${detalle ? `\n          ${detalle}` : ''}`);
  }
}

/**
 * Comprueba que un puerto escucha algo.
 *
 * Vite 8 se enlaza solo en IPv6 (`[::1]`), mientras el backend Express
 * usa IPv4, asi que se prueban ambos: si solo se consultara 127.0.0.1 el
 * script declararia caido un servidor que si responde en el navegador.
 */
async function puertoAbierto(puerto) {
  for (const host of ['127.0.0.1', '::1', 'localhost']) {
    const abierto = await new Promise((resolve) => {
      const socket = createConnection({ port: puerto, host });
      const cerrar = (resultado) => {
        socket.destroy();
        resolve(resultado);
      };
      socket.setTimeout(1500);
      socket.on('connect', () => cerrar(true));
      socket.on('timeout', () => cerrar(false));
      socket.on('error', () => cerrar(false));
    });

    if (abierto) return true;
  }
  return false;
}

/** Espera a que Chrome escuche el puerto de depuracion. */
async function esperarPuerto(puerto, intentos = 40) {
  for (let i = 0; i < intentos; i += 1) {
    if (await puertoAbierto(puerto)) return true;
    await new Promise((r) => setTimeout(r, 250));
  }
  return false;
}

/** POST al protocolo de debugging de Chrome. */
async function cdp(puerto, metodo, params = {}, sessionId) {
  const respuesta = await fetch(`http://127.0.0.1:${puerto}/json/${sessionId ? `version` : 'version'}`, {
    method: metodo === 'POST' ? 'POST' : 'GET',
    headers: { 'Content-Type': 'application/json' },
    body: metodo === 'POST' ? JSON.stringify(params) : undefined,
  });
  return respuesta.json();
}

async function main() {
  console.log(`\nVerificando frontend en ${FRONTEND}\n${'='.repeat(70)}`);

  if (!CHROME) {
    console.error('No se encontro Google Chrome ni Microsoft Edge en este equipo.');
    process.exit(1);
  }

  console.log(`Navegador: ${CHROME}`);

  const [apiViva, frontVivo] = await Promise.all([puertoAbierto(4010), puertoAbierto(5173)]);
  if (!apiViva || !frontVivo) {
    console.error(`\nEl frontend y el backend deben estar corriendo (npm run dev).`);
    console.error(`  API 4010: ${apiViva ? 'OK' : 'CAIDA'} | Frontend 5173: ${frontVivo ? 'OK' : 'CAIDO'}`);
    process.exit(1);
  }

  const perfil = mkdtempSync(join(tmpdir(), 'cintac-chrome-'));
  const puertoDepuracion = 9223;

  const chrome = spawn(
    CHROME,
    [
      '--headless=new',
      `--remote-debugging-port=${puertoDepuracion}`,
      `--user-data-dir=${perfil}`,
      '--no-first-run',
      '--no-default-browser-check',
      '--disable-gpu',
      '--disable-extensions',
      '--window-size=1366,768', // Resolucion tipica de notebook
      'about:blank',
    ],
    { stdio: 'ignore' },
  );

  const limpiar = () => {
    try { chrome.kill(); } catch { /* ya termino */ }
    try { rmSync(perfil, { recursive: true, force: true }); } catch { /* nada que limpiar */ }
  };

  try {
    if (!(await esperarPuerto(puertoDepuracion))) {
      throw new Error('Chrome no abrio el puerto de depuracion.');
    }

    // --- Crear una pestana y adjuntarse a ella ---
    const version = await cdp(puertoDepuracion, 'GET');
    const wsUrl = version.webSocketDebuggerUrl;

    if (typeof globalThis.WebSocket !== 'function') {
      throw new Error(
        'Este script requiere Node 22+ con WebSocket nativo (disponible en Node ' + process.version + ').',
      );
    }

    const socket = new globalThis.WebSocket(wsUrl);
    await new Promise((res, rej) => {
      socket.addEventListener('open', res, { once: true });
      socket.addEventListener('error', rej, { once: true });
    });

    let mensajeId = 0;
    const pendientes = new Map();
    let idSesion = null;
    const erroresConsola = [];

    socket.addEventListener('message', (evento) => {
      const mensaje = JSON.parse(evento.data);

      if (mensaje.id && pendientes.has(mensaje.id)) {
        const { resolver, rechazo } = pendientes.get(mensaje.id);
        pendientes.delete(mensaje.id);
        if (mensaje.error) rechazo(new Error(`${mensaje.error.message} (${mensaje.error.code ?? '?'})`));
        else resolver(mensaje.result);
        return;
      }

      // Errores de la aplicacion: un import fallido o un error de render
      // aparecen aqui. Se guarda la descripcion completa, no solo el texto.
      if (mensaje.method === 'Runtime.exceptionThrown') {
        const d = mensaje.params?.exceptionDetails ?? {};
        erroresConsola.push(d.exception?.description ?? d.text ?? 'excepcion');
      }
    });

    const enviar = (metodo, params = {}) =>
      new Promise((resolver, rechazo) => {
        mensajeId += 1;
        pendientes.set(mensajeId, { resolver, rechazo });

        const mensaje = { id: mensajeId, method: metodo, params };

        // Chrome exige que sessionId sea string si viene: enviarlo como
        // null en los comandos de nivel navegador devuelve error -32600.
        if (typeof idSesion === 'string') mensaje.sessionId = idSesion;

        socket.send(JSON.stringify(mensaje));
      });

    // Adjuntar a una pestana nueva.
    const creado = await enviar('Target.createTarget', { url: 'about:blank' });
    if (!creado?.targetId) throw new Error(`Target.createTarget devolvio: ${JSON.stringify(creado)}`);

    const adjunto = await enviar('Target.attachToTarget', { targetId: creado.targetId, flatten: true });
    if (!adjunto?.sessionId) throw new Error(`Target.attachToTarget devolvio: ${JSON.stringify(adjunto)}`);
    idSesion = adjunto.sessionId;

    await enviar('Page.enable');
    await enviar('Runtime.enable');
    await enviar('Log.enable');

    /** Evalua una expresion en la pagina y devuelve su valor. */
    async function evaluar(expresion) {
      const r = await enviar('Runtime.evaluate', {
        expression: expresion,
        returnByValue: true,
        awaitPromise: true,
      });

      if (r?.exceptionDetails) {
        throw new Error(r.exceptionDetails.text + ' :: ' + (r.exceptionDetails.exception?.description ?? ''));
      }
      return r?.result?.value;
    }

    async function navegar(url, esperaMs = 2500) {
      await enviar('Page.navigate', { url });
      await new Promise((r) => setTimeout(r, esperaMs));
    }

    /**
     * Escribe valores en varios campos por su id.
     *
     * Dos detalles importantes:
     *  - Se invoca el setter del prototipo, no `campo.value = x`, porque React
     *    rastrea el valor con su propio tracker: asignar la propiedad
     *    directamente no dispara `onChange` y el estado no se actualiza.
     *  - Devuelve `"falta:<id>"` en vez de lanzar si el campo no existe. Asi un
     *    fallo de interfaz se reporta como comprobacion fallida y legible, en
     *    lugar de abortar el script con un `Illegal invocation` incomprensible.
     */
    async function llenar(campos) {
      return evaluar(`
        (() => {
          const campos = ${JSON.stringify(campos)};
          const setter = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, 'value').set;
          for (const [id, valor] of campos) {
            const campo = document.getElementById(id);
            if (!campo) return 'falta:' + id;
            setter.call(campo, valor);
            campo.dispatchEvent(new Event('input', { bubbles: true }));
          }
          return true;
        })()
      `);
    }

    // ==================================================================
    console.log('\n1. MONTAJE DE LA APLICACION');
    // ==================================================================

    await navegar(`${FRONTEND}/login`);

    const tieneRoot = await evaluar(`document.getElementById('root').children.length > 0`);
    comprobar('React monta la aplicacion dentro de #root', tieneRoot === true);

    const titulo = await evaluar(`document.title`);
    comprobar('El documento tiene el titulo institucional', /Cintac/i.test(titulo ?? ''), `title="${titulo}"`);

    // Uso interno exclusivo: la aplicacion no debe indexarse.
    const metaRobots = await evaluar(`
      document.querySelector('meta[name="robots"]')?.getAttribute('content') ?? ''
    `);
    comprobar(
      'El documento declara que no debe indexarse (uso interno)',
      /noindex/i.test(metaRobots) && /nofollow/i.test(metaRobots),
      `meta robots="${metaRobots}"`,
    );

    const robotsTxt = await fetch(`${FRONTEND}/robots.txt`).then((r) => r.text());
    comprobar(
      'robots.txt prohibe el rastreo de toda la aplicacion',
      /user-agent:\s*\*/i.test(robotsTxt) && /disallow:\s*\//i.test(robotsTxt),
      robotsTxt.split('\n')[0]?.trim(),
    );

    const textoLogin = await evaluar(`document.body.innerText`);
    comprobar('Se muestra el modulo de acceso a la aplicacion', /CINTAC/i.test(textoLogin ?? ''));

    // El selector de perfil se elimino: el rol lo determina la cuenta, no la
    // pantalla. Ademas, un selector que rellena las credenciales de los
    // usuarios de demostracion deja las claves de la aplicacion escritas en
    // pantalla, que es exactamente lo que la siguiente comprobacion prohibe.
    //
    // La consulta al DOM va dentro de `evaluar`: este script corre en Node y no
    // tiene `document`. Escribirlo aqui lanzaria ReferenceError.
    const haySelector = await evaluar(`document.querySelector('.selector-rol') !== null`);
    comprobar('El acceso ya NO ofrece tarjetas de perfil por rol', haySelector === false);
    comprobar(
      'El acceso no ofrece perfiles de rol seleccionables',
      !/Jefatura Comex/i.test(textoLogin ?? '') && !/Analista Comex/i.test(textoLogin ?? ''),
      `texto: ${JSON.stringify((textoLogin ?? '').slice(0, 160))}`,
    );

    const credencialesVisibles = ['jefe@cintac.cl', 'Jefatura2026', 'analista@cintac.cl', 'Analista2026'].filter(
      (secreto) => (textoLogin ?? '').includes(secreto),
    );
    comprobar(
      'La pantalla de acceso no imprime correo ni contrasena',
      credencialesVisibles.length === 0,
      credencialesVisibles.length > 0 ? `expuestos: ${credencialesVisibles.join(', ')}` : '',
    );

    const enlaceRegistro = await evaluar(`
      (() => {
        const enlace = [...document.querySelectorAll('a')]
          .find((a) => a.getAttribute('href') === '/registro');
        return enlace ? enlace.textContent.trim() : null;
      })()
    `);
    comprobar(
      'El acceso ofrece el enlace al registro con codigo de invitacion',
      Boolean(enlaceRegistro),
      `enlace: ${enlaceRegistro}`,
    );

    const camposVacios = await evaluar(`
      (() => {
        const correo = document.getElementById('email')?.value ?? 'NO_EXISTE';
        const clave = document.getElementById('password')?.value ?? 'NO_EXISTE';
        return correo === '' && clave === '';
      })()
    `);
    comprobar('Los campos de correo y contrasena parten vacios', camposVacios === true);

    // ==================================================================
    console.log('\n2. INICIO DE SESION (Jefatura Comex)');
    // ==================================================================

    const camposLogin = await llenar([
      ['email', 'jefe@cintac.cl'],
      ['password', 'Jefatura2026'],
    ]);

    if (camposLogin !== true) {
      console.error(`\nNo se pudo escribir en los campos del formulario: ${camposLogin}`);
      console.error('El formulario de login no esta en pantalla. Suele significar que el');
      console.error('backend no responde o que el frontend quedo en una ruta inesperada.');
      throw new Error('Formulario de login no disponible');
    }

    await evaluar(`document.querySelector('form').requestSubmit(), true`);

    await new Promise((r) => setTimeout(r, 3000));

    const urlTrasLogin = await evaluar(`window.location.pathname`);

    // Un 429 en el login deja al usuario en la pantalla de acceso. Se detecta
    // para explicar la causa en vez de reportar fallos en cascada.
    if (urlTrasLogin === '/login') {
      const mensajeError = await evaluar(`document.querySelector('.alerta--error')?.innerText ?? ''`);
      throw new Error(
        `El login no completo (sigue en /login). ${mensajeError ? 'La aplicacion muestra: "' + mensajeError.trim() + '"' : ''}`.trim(),
      );
    }

    comprobar('El login redirige al cotizador', urlTrasLogin === '/cotizador', `ruta="${urlTrasLogin}"`);

    const textoTrasLogin = await evaluar(`document.body.innerText`);
    comprobar('La barra superior muestra al usuario autenticado', /Carla Mendoza/.test(textoTrasLogin ?? ''));
    comprobar('La barra superior indica el rol', /Jefatura Comex/.test(textoTrasLogin ?? ''));
    comprobar('El enlace Tarifas es visible para Jefatura', /Tarifas/.test(textoTrasLogin ?? ''));
    comprobar('El enlace Usuarios es visible para Jefatura', /Usuarios/.test(textoTrasLogin ?? ''));

    // ==================================================================
    console.log('\n3. PANTALLA DE USUARIOS (Jefatura Comex)');
    // ==================================================================

    await navegar(`${FRONTEND}/usuarios`, 3000);

    const arbolUsuarios = await evaluar(`document.getElementById('root').children.length > 0`);
    comprobar('La pantalla de Usuarios no se queda en blanco', arbolUsuarios === true);

    const rutaUsuarios = await evaluar(`window.location.pathname`);
    comprobar('Jefatura accede a /usuarios', rutaUsuarios === '/usuarios', `ruta="${rutaUsuarios}"`);

    const hayTablaUsuarios = await evaluar(`document.querySelector('.tabla--usuarios') !== null`);
    comprobar('Se dibuja la tabla de cuentas', hayTablaUsuarios === true);

    const filasUsuarios = await evaluar(`document.querySelectorAll('.tabla--usuarios tbody tr').length`);
    comprobar('La tabla de cuentas trae filas', Number(filasUsuarios) > 0, `filas=${filasUsuarios}`);

    const hayBitacora = await evaluar(`document.querySelector('.tabla--bitacora') !== null`);
    comprobar('Se dibuja la bitacora de accesos', hayBitacora === true);

    // La propia cuenta no debe poder modificarse. El boton se deshabilita en
    // vez de desaparecer, asi que se busca el de la fila propia y se mira su
    // atributo `disabled`.
    const propiaDeshabilitada = await evaluar(`
      (() => {
        const filas = [...document.querySelectorAll('.tabla--usuarios tbody tr')];
        const propia = filas.find((f) => f.innerText.includes('(usted)'));
        if (!propia) return 'sin fila propia';
        const botones = [...propia.querySelectorAll('.acciones-fila button')];
        return botones.length > 0 && botones.every((b) => b.disabled);
      })()
    `);
    comprobar(
      'La cuenta propia no puede modificarse a si misma',
      propiaDeshabilitada === true,
      `resultado=${propiaDeshabilitada}`,
    );

    const accionesPresentes = await evaluar(`
      (() => {
        const textos = [...document.querySelectorAll('.tabla--usuarios .acciones-fila button')]
          .map((b) => b.textContent.trim());
        return [...new Set(textos)].sort();
      })()
    `);
    const hayPromover = (accionesPresentes ?? []).some((t) => /Promover|Degradar/.test(t));
    const hayEstado = (accionesPresentes ?? []).some((t) => /Desactivar|Reactivar/.test(t));
    comprobar('Hay control para cambiar el rol', hayPromover, `acciones=${JSON.stringify(accionesPresentes)}`);
    comprobar('Hay control para desactivar y reactivar', hayEstado, `acciones=${JSON.stringify(accionesPresentes)}`);

    // ==================================================================
    console.log('\n4. PANTALLA DE TARIFAS (Jefatura Comex)');
    // ==================================================================

    /**
     * Estas comprobaciones existen porque las anteriores no llegaban a abrir
     * esta pantalla: verificaban que el enlace estuviera visible y que el
     * Analista fuera expulsado, pero nadie renderizaba /tarifas como Jefatura.
     * Por eso una excepcion al montar la tabla dejo la pagina en blanco
     * durante dos revisiones seguidas sin que la suite lo notara.
     *
     * Se comprueba que el arbol de React siga vivo ademas del texto, porque
     * una pantalla en blanco y una pantalla vacia dan el mismo resultado si
     * solo se mira el contenido.
     */
    await navegar(`${FRONTEND}/tarifas`, 3000);

    const arbolVivo = await evaluar(`document.getElementById('root').children.length > 0`);
    comprobar('La pantalla de Tarifas no se queda en blanco', arbolVivo === true);

    const hayTabla = await evaluar(`document.querySelector('.tabla') !== null`);
    comprobar('Se dibuja la tabla de rutas tarifadas', hayTabla === true);

    const filasTarifas = await evaluar(`document.querySelectorAll('.tabla tbody tr').length`);
    comprobar('La tabla de tarifas trae filas', Number(filasTarifas) > 0, `filas=${filasTarifas}`);

    const textoTarifas = (await evaluar(`document.body.innerText`)) ?? '';
    comprobar(
      'La tabla muestra los encabezados y los datos de la ruta',
      // `innerText` aplica `text-transform` de la hoja de estilos, asi que los
      // rotulos pueden llegar en mayuscula: la comparacion va sin distinguir.
      /origen/i.test(textoTarifas) && /destino/i.test(textoTarifas) && /usd/i.test(textoTarifas),
    );

    const hayCargador = await evaluar(`document.querySelector('.cargador') !== null`);
    comprobar('La tabla de tarifas deja de mostrar el indicador de carga', hayCargador === false);

    // ---------------- CARGA MASIVA DE PLANILLA ----------------
    // Se sube un archivo .xlsx REAL por el input de archivos, con el mismo
    // mecanismo que usa la persona usuaria (DOM.setFileInputFiles adjunta el
    // archivo al input y el navegador lo sube con el formulario).
    //
    // Esta comprobacion existe porque el flujo estaba roto: el formulario
    // leia `evento.target.files`, pero el evento de `submit` es del
    // FORMULARIO, que no tiene `.files`. El archivo nunca llegaba al
    // servidor y la pantalla no mostraba nada visible: ni error, ni spinner,
    // ni resultado.
    const crearPlanilla = (filas, nombreArchivo) => {
      const libro = XLSX.utils.book_new();
      XLSX.utils.book_append_sheet(
        libro,
        XLSX.utils.aoa_to_sheet([
          [
            'puerto_origen',
            'puerto_destino',
            'tipo_contenedor',
            'tipo_operacion',
            'precio_usd',
            'dias_viaje_base',
            'capacidad_max_tn',
          ],
          ...filas,
        ]),
        'Tarifas',
      );
      const ruta = join(tmpdir(), nombreArchivo);
      writeFileSync(ruta, XLSX.write(libro, { type: 'buffer', bookType: 'xlsx' }));
      return ruta;
    };

    /** Adjunta un archivo al input #archivo y pulsa "Procesar planilla". */
    const procesarPlanilla = async (rutaArchivo) => {
      await enviar('DOM.enable');

      // Se espera a que la aplicacion este quieta: mientras dura una carga
      // (y la recarga posterior de la tabla) el boton dice "Procesando
      // planilla...". Adjuntar el archivo antes de tiempo seria borrado por
      // la carga anterior al terminar.
      for (let intento = 0; intento < 100; intento += 1) {
        const listo = await evaluar(`
          (() => {
            const boton = [...document.querySelectorAll('button')].find(b => b.textContent.includes('Procesar planilla'));
            return Boolean(boton) && !boton.disabled;
          })()
        `);
        if (listo) break;
        await new Promise((r) => setTimeout(r, 100));
      }

      // Se adjunta el archivo por REFERENCIA AL OBJETO y no por nodeId: si la
      // tabla se re-renderiza entre la consulta y el comando, el nodeId
      // quedaria apuntando a un nodo desligado del documento y el archivo se
      // adjuntaria en la nada (el sintoma: "seleccione un archivo" aunque la
      // suite lo habia adjuntado).
      const referencia = await enviar('Runtime.evaluate', {
        expression: `document.getElementById('archivo')`,
        returnByValue: false,
      });

      const objectId = referencia?.result?.objectId;
      if (!objectId) return { adjunto: false };

      await enviar('DOM.setFileInputFiles', { files: [rutaArchivo], objectId });

      const archivosAdjuntos = await evaluar(`document.getElementById('archivo')?.files?.length ?? 0`);
      if (Number(archivosAdjuntos) === 0) return { adjunto: false };

      // Se cierra cualquier alerta anterior: si no, el vigilante de abajo
      // podria leer el mensaje de la carga previa y creer que esta ya termino.
      await evaluar(`
        (() => {
          const cerrar = document.querySelector('.alerta button[aria-label="Cerrar mensaje"]');
          if (cerrar) cerrar.click();
          return true;
        })()
      `);
      await new Promise((r) => setTimeout(r, 150));


      // Se pulsa el boton y se vigila la pantalla: el estado de carga debe
      // aparecer y, al terminar, una alerta debe decir cuantas rutas se
      // procesaron.
      await evaluar(`
        (() => {
          const boton = [...document.querySelectorAll('button')].find(b => b.textContent.includes('Procesar planilla'));
          boton?.click();
          return true;
        })()
      `);

      let vioCargando = false;
      let alerta = null;

      for (let intento = 0; intento < 120; intento += 1) {
        const estado = await evaluar(`
          (() => {
            const boton = [...document.querySelectorAll('button')].find(b => b.textContent.includes('Procesando') || b.textContent.includes('Procesar planilla'));
            const caja = document.querySelector('.alerta--exito, .alerta--advertencia, .alerta--error');
            return {
              boton: boton?.textContent.replace(/\\s+/g, ' ').trim() ?? '',
              alerta: caja ? caja.innerText.replace(/\\s+/g, ' ').trim() : '',
            };
          })()
        `);

        if ((estado?.boton ?? '').includes('Procesando')) vioCargando = true;
        if (estado?.alerta) {
          alerta = estado.alerta;
          break;
        }

        await new Promise((r) => setTimeout(r, 25));
      }

      return { adjunto: true, vioCargando, alerta };
    };

    const rutaPlanilla = crearPlanilla(
      [
        ['CLSAI', 'PECLL', '20', 'IMPORTACION', 915, 5, 23],
        ['CLSAV', 'CNTAO', '40HC', 'EXPORTACION', 2800, 34, 25],
      ],
      `cintac-planilla-${Date.now()}.xlsx`,
    );

    const proceso = await procesarPlanilla(rutaPlanilla);

    comprobar(
      'El archivo .xlsx se adjunta al formulario de la planilla',
      proceso?.adjunto === true,
      `adjunto=${proceso?.adjunto}`,
    );

    comprobar(
      'El boton muestra el estado de carga al procesar la planilla',
      proceso?.vioCargando === true,
      `estado="${proceso?.vioCargando}"`,
    );

    comprobar(
      'La interfaz confirma cuantas rutas se procesaron',
      /se procesaron 2 rutas/i.test(proceso?.alerta ?? ''),
      `alerta="${(proceso?.alerta ?? '').slice(0, 120)}"`,
    );

    // La lista de rutas se recarga sola: el precio nuevo tiene que verse en la
    // tabla sin que el usuario recargue la pagina. Se espera a que la fila
    // aparezca, porque durante la recarga la tabla se sustituye por el
    // indicador de carga.
    let precioEnTabla = '';
    for (let intento = 0; intento < 100; intento += 1) {
      precioEnTabla = await evaluar(`
        (() => {
          const fila = [...document.querySelectorAll('.tabla tbody tr')].find(tr => tr.innerText.includes('CLSAI') && tr.innerText.includes('PECLL') && tr.innerText.includes('20'));
          return fila ? fila.innerText.replace(/\\s+/g, ' ').trim() : '';
        })()
      `);
      if (precioEnTabla) break;
      await new Promise((r) => setTimeout(r, 100));
    }

    comprobar(
      'La tabla de rutas se recarga sola con el precio importado',
      /915/.test(precioEnTabla ?? ''),
      `fila="${(precioEnTabla ?? '').slice(0, 120)}"`,
    );

    // Se restaura el precio original para no dejar la base de demostracion
    // alterada por la suite.
    await procesarPlanilla(
      crearPlanilla(
        [['CLSAI', 'PECLL', '20', 'IMPORTACION', 900, 5, 23]],
        `cintac-planilla-restaurar-${Date.now()}.xlsx`,
      ),
    );
    rmSync(rutaPlanilla, { force: true });

    // Camino de error: una planilla cuya UNICA fila es invalida. La API
    // responde 400 y la pantalla debe explicar el motivo por fila y dejar el
    // boton listo para reintentar (no debe quedar el spinner girando).
    const procesoInvalido = await procesarPlanilla(
      crearPlanilla(
        [['CLVAP', 'CNSHA', '40HC', 'TRANSITO', 2620, 32, 25]],
        `cintac-planilla-invalida-${Date.now()}.xlsx`,
      ),
    );

    comprobar(
      'Una planilla invalida muestra el error detallado por fila',
      /no se pudo procesar la planilla/i.test(procesoInvalido?.alerta ?? '') &&
        /tipo_operacion invalido/i.test(procesoInvalido?.alerta ?? ''),
      `alerta="${(procesoInvalido?.alerta ?? '').slice(0, 140)}"`,
    );

    let botonListo = null;
    for (let intento = 0; intento < 100; intento += 1) {
      botonListo = await evaluar(`
        (() => {
          const boton = [...document.querySelectorAll('button')].find(b => b.textContent.includes('Procesar planilla') || b.textContent.includes('Procesando'));
          return boton ? { texto: boton.textContent.trim(), deshabilitado: boton.disabled } : null;
        })()
      `);
      if (botonListo && !botonListo.deshabilitado && !/Procesando/.test(botonListo.texto)) break;
      await new Promise((r) => setTimeout(r, 100));
    }

    comprobar(
      'El boton vuelve a su estado normal despues de un error',
      botonListo?.deshabilitado === false && !/Procesando/.test(botonListo?.texto ?? ''),
      `boton="${JSON.stringify(botonListo)}"`,
    );

    // Se vuelve al cotizador: las secciones siguientes operan sobre esa
    // pantalla, que es adonde redirige el login.
    await navegar(`${FRONTEND}/cotizador`);

    // ==================================================================
    console.log('\n5. CONVERSION kg -> tn EN VIVO');
    // ==================================================================

    const tipoInicial = await evaluar(`document.getElementById('tipo')?.value ?? ''`);
    comprobar('El tipo de contenedor inicia en automatico', tipoInicial === 'auto', `valor="${tipoInicial}"`);

    const opcionesTipo = await evaluar(`
      Array.from(document.getElementById('tipo')?.options ?? []).map(o => o.textContent.trim())
    `);
    comprobar(
      'La opcion Automatico esta disponible en las opciones avanzadas',
      Array.isArray(opcionesTipo) && opcionesTipo.some((texto) => /automatico/i.test(texto)),
      `opciones=${JSON.stringify(opcionesTipo)}`,
    );

    const conversionInicial = await llenar([['peso', '50000']]);

    await new Promise((r) => setTimeout(r, 700));

    const textoConversion = await evaluar(`document.querySelector('.conversion')?.innerText ?? ''`);
    comprobar(
      'Al escribir 50.000 kg la interfaz muestra 50 tn al instante',
      /50,000/.test(textoConversion ?? ''),
      `texto="${(textoConversion ?? '').replace(/\n/g, ' ')}"`,
    );
    void conversionInicial;

    // ==================================================================
    console.log('\n6. CALCULO Y PANEL DE RESULTADOS');
    // ==================================================================

    // El calculo real lo hace el backend: se pulsa "Calcular cotizacion".
    const campoValor = await llenar([['valor', '88000']]);
    if (campoValor !== true) throw new Error(`No se encontro el campo de valor: ${campoValor}`);

    await new Promise((r) => setTimeout(r, 300));

    const botonTexto = await evaluar(`
      Array.from(document.querySelectorAll('button')).find(b => b.textContent.includes('Calcular cotizacion'))?.textContent ?? ''
    `);
    comprobar('El boton de calcular esta habilitado con datos validos', !botonTexto.includes('undefined'), `texto="${botonTexto.trim()}"`);

    await evaluar(`
      Array.from(document.querySelectorAll('button'))
        .find(b => b.textContent.includes('Calcular cotizacion'))
        ?.click()
    `);

    await new Promise((r) => setTimeout(r, 2500));

    const textoResultado = await evaluar(`document.body.innerText`);

    /**
     * `innerText` aplica `text-transform`, y los rotulos de los indicadores
     * estan en mayusculas por CSS. Por eso las comparaciones son sin distincion
     * de mayusculas y acentos.
     */
    const texto = (textoResultado ?? '').toLowerCase();

    comprobar('El panel muestra la ruta simulada', /cntao|cnsha|cnngb|clvap|clsai/.test(texto));
    comprobar('Se muestra la cantidad de contenedores calculada', texto.includes('contenedores'));
    comprobar(
      'El panel indica que el tipo fue elegido automaticamente',
      texto.includes('elegido automaticamente'),
    );
    comprobar(
      'El panel explica cuando solo hay una tarifa disponible',
      texto.includes('unica tarifa disponible'),
    );
    comprobar('Se muestra el flete maritimo', texto.includes('flete maritimo'));
    comprobar('Se muestra el impuesto de 19% sobre CIF', texto.includes('impuesto 19% cif'));
    comprobar('Se muestra el tiempo de transito', texto.includes('tiempo de transito'));
    comprobar('Se muestra el costo total', texto.includes('costo total'));

    // El selector de operacion es un dato estructural de la cotizacion: esta
    // visible sin abrir "Opciones avanzadas" y arranca en importacion.
    const operacionInicial = await evaluar(`
      (() => {
        const select = document.getElementById('tipoOperacion');
        return { valor: select?.value ?? '', opciones: select?.options.length ?? 0 };
      })()
    `);
    comprobar(
      'El selector de tipo de operacion existe y arranca en importacion',
      operacionInicial.valor === 'IMPORTACION' && operacionInicial.opciones === 2,
      `valor="${operacionInicial.valor}", opciones=${operacionInicial.opciones}`,
    );

    // Los costos opcionales se suman al total y se muestran desglosados.
    await llenar([
      ['fleteLocal', '800'],
      ['gastosPuerto', '350'],
    ]);
    await new Promise((r) => setTimeout(r, 300));
    await evaluar(`
      Array.from(document.querySelectorAll('button'))
        .find(b => b.textContent.includes('Calcular cotizacion'))
        ?.click()
    `);
    await new Promise((r) => setTimeout(r, 2500));

    const desgloseConExtras = await evaluar(`
      (() => {
        const filas = Array.from(document.querySelectorAll('.desglose__fila')).map(fila => ({
          etiqueta: fila.querySelector('.desglose__etiqueta')?.textContent.replace(/\\s+/g, ' ').trim() ?? '',
          valor: fila.querySelector('.desglose__valor')?.textContent.trim() ?? '',
        }));
        const total = filas.find(f => f.etiqueta.includes('Costo total'));
        return { filas, total: total?.valor ?? '' };
      })()
    `);

    const filaFleteLocal = desgloseConExtras.filas.find((f) => f.etiqueta.includes('Flete local'));
    const filaGastos = desgloseConExtras.filas.find((f) => f.etiqueta.includes('Gastos en puerto'));

    comprobar(
      'El desglose muestra el flete local informado',
      filaFleteLocal?.valor.includes('800') === true,
      `valor="${filaFleteLocal?.valor ?? ''}"`,
    );
    comprobar(
      'El desglose muestra los gastos en puerto informados',
      filaGastos?.valor.includes('350') === true,
      `valor="${filaGastos?.valor ?? ''}"`,
    );

    // 50.000 kg = 50 tn -> exactamente 2 contenedores de 25 tn.
    const valorContenedores = await evaluar(`
      (() => {
        const stat = Array.from(document.querySelectorAll('.stat'))
          .find(s => s.textContent.includes('Contenedores'));
        return stat?.querySelector('.stat__valor')?.textContent?.trim() ?? '';
      })()
    `);
    comprobar(
      '50.000 kg se asigna a 2 contenedores (limite de 25 tn respetado)',
      valorContenedores === '2',
      `valor="${valorContenedores}"`,
    );

    const cajasContenedor = await evaluar(`document.querySelectorAll('.contenedor-caja').length`);
    comprobar('Se dibujan 2 cajas de contenedor', cajasContenedor === 2, `cajas=${cajasContenedor}`);

    const hayBotonPDF = await evaluar(`
      Array.from(document.querySelectorAll('button')).some(b => b.textContent.includes('Exportar informe PDF'))
    `);
    comprobar('Esta disponible el boton para exportar el informe PDF', hayBotonPDF === true);

    // La base de calculo vive dentro de un <details> plegado, y `innerText`
    // no lee contenido oculto: hay que abrirlo antes de comprobarlo.
    await evaluar(`
      (() => {
        const d = Array.from(document.querySelectorAll('details')).find(x => x.textContent.includes('base de calculo'));
        if (d) d.open = true;
        return Boolean(d);
      })()
    `);
    await new Promise((r) => setTimeout(r, 400));

    const hayFormula = await evaluar(`document.body.innerText.includes('ceil(')`);
    comprobar('Se puede desplegar la base de calculo aplicada', hayFormula === true);

    // Ruta con tarifas para ambos tipos: aqui se comprueba el ejemplo del
    // negocio, 18 tn -> 1 x 20 pies porque cuesta menos que 1 x 40.
    await navegar(`${FRONTEND}/cotizador`);

    const seleccionCallao = await evaluar(`
      (() => {
        const seleccionar = (id, etiqueta) => {
          const select = document.getElementById(id);
          const option = Array.from(select?.options ?? []).find(o => o.textContent.trim() === etiqueta);
          if (!select || !option) return false;
          const setter = Object.getOwnPropertyDescriptor(window.HTMLSelectElement.prototype, 'value').set;
          setter.call(select, option.value);
          select.dispatchEvent(new Event('change', { bubbles: true }));
          return true;
        };
        return {
          origen: seleccionar('origen', 'San Antonio - Chile'),
          destino: seleccionar('destino', 'Callao - Peru'),
        };
      })()
    `);
    comprobar(
      'Se puede seleccionar San Antonio -> Callao',
      seleccionCallao?.origen === true && seleccionCallao?.destino === true,
      JSON.stringify(seleccionCallao),
    );

    await llenar([['peso', '18000']]);
    await new Promise((r) => setTimeout(r, 400));
    await evaluar(`
      Array.from(document.querySelectorAll('button'))
        .find(b => b.textContent.includes('Calcular cotizacion'))
        ?.click()
    `);
    await new Promise((r) => setTimeout(r, 2500));

    const resultadoCallao = await evaluar(`
      (() => {
        const stats = Array.from(document.querySelectorAll('.stat'));
        const contenedores = stats.find(s => /contenedores/i.test(s.textContent));
        const flete = stats.find(s => /flete maritimo/i.test(s.textContent));
        return {
          texto: document.body.innerText.toLowerCase(),
          cantidad: contenedores?.querySelector('.stat__valor')?.textContent.trim() ?? '',
          tipo: contenedores?.querySelector('.stat__detalle')?.textContent.trim() ?? '',
          flete: flete?.querySelector('.stat__valor')?.textContent.trim() ?? '',
          comparativa: document.body.textContent.includes('Comparativa de tarifas evaluadas'),
        };
      })()
    `);
    comprobar(
      'El panel muestra la ruta San Antonio -> Callao',
      resultadoCallao?.texto.includes('san antonio') && resultadoCallao?.texto.includes('callao'),
    );
    comprobar(
      '18.000 kg en Callao elige 1 contenedor de 20 pies',
      resultadoCallao?.cantidad === '1' && /^20\b/.test(resultadoCallao?.tipo ?? ''),
      `cantidad="${resultadoCallao?.cantidad ?? ''}", tipo="${resultadoCallao?.tipo ?? ''}"`,
    );
    comprobar('El flete de 18.000 kg en Callao es USD 900', /900/.test(resultadoCallao?.flete ?? ''), `valor="${resultadoCallao?.flete ?? ''}"`);
    comprobar('La ruta Callao muestra la comparativa de tarifas', resultadoCallao?.comparativa === true);

    // ---------------- Operacion: exportacion ----------------
    // Al cambiar el tipo de operacion se recargan los puertos: en exportacion
    // el origen es un puerto chileno y el destino uno exterior.
    await evaluar(`
      (() => {
        const select = document.getElementById('tipoOperacion');
        const setter = Object.getOwnPropertyDescriptor(window.HTMLSelectElement.prototype, 'value').set;
        setter.call(select, 'EXPORTACION');
        select.dispatchEvent(new Event('change', { bubbles: true }));
        return true;
      })()
    `);
    await new Promise((r) => setTimeout(r, 2500));

    const estadoExportacion = await evaluar(`
      (() => {
        const origen = document.getElementById('origen');
        const destino = document.getElementById('destino');
        return {
          titulo: document.querySelector('.pagina__titulo')?.textContent.trim() ?? '',
          origen: origen?.selectedOptions[0]?.textContent ?? '',
          destino: destino?.selectedOptions[0]?.textContent ?? '',
        };
      })()
    `);

    comprobar(
      'Al cambiar a exportacion el titulo se actualiza',
      /exportacion/i.test(estadoExportacion.titulo),
      `titulo="${estadoExportacion.titulo}"`,
    );
    comprobar(
      'En exportacion el origen preseleccionado es un puerto chileno',
      /san antonio|valparaiso|san vicente/i.test(estadoExportacion.origen),
      `origen="${estadoExportacion.origen}"`,
    );
    comprobar(
      'En exportacion el destino preseleccionado es exterior',
      /shanghai|shenzhen|qingdao|rotterdam|hamburgo|miami|valencia/i.test(estadoExportacion.destino),
      `destino="${estadoExportacion.destino}"`,
    );

    // La nota tecnica de los limites de contenedor y de buque. Vive dentro de
    // "Opciones avanzadas", que esta plegado: se lee el textContent para que
    // el contenido oculto tambien cuente.
    const notaTecnica = await evaluar(`
      (() => {
        const nota = document.querySelector('.nota-tecnica');
        return nota ? nota.textContent.replace(/\\s+/g, ' ').trim() : '';
      })()
    `);
    comprobar(
      'La nota tecnica informa el limite del contenedor y la capacidad del buque',
      notaTecnica.includes('23 tn') &&
        notaTecnica.includes('25 tn') &&
        notaTecnica.includes('24.000') &&
        notaTecnica.includes('12.000'),
      `nota="${notaTecnica.slice(0, 120)}"`,
    );

    // ==================================================================
    console.log('\n7. HISTORIAL Y AISLAMIENTO POR ROL');
    // ==================================================================

    await evaluar(`
      Array.from(document.querySelectorAll('a')).find(a => a.textContent.includes('Historial'))?.click()
    `);
    await new Promise((r) => setTimeout(r, 2500));

    const textoHistorial = (await evaluar(`document.body.innerText`)) ?? '';
    const historial = textoHistorial.toLowerCase();

    comprobar('La vista de historial carga registros', /COT-\d+/.test(textoHistorial));
    comprobar('Jefatura ve el aviso de vista completa', historial.includes('vista completa'));
    comprobar('Jefatura dispone del boton Eliminar', historial.includes('eliminar'));
    comprobar('El historial muestra la paginacion', /mostrando .* cotizaciones/.test(historial));
    comprobar('Las metricas agregadas se muestran', historial.includes('facturacion simulada'));

    // El historial distingue el tipo de operacion y muestra la referencia
    // correlativa con un unico formato (COT-0193).
    const insigniaOperacion = await evaluar(`
      document.querySelectorAll('.insignia--importacion, .insignia--exportacion').length
    `);
    comprobar('El historial muestra la insignia de tipo de operacion', Number(insigniaOperacion) > 0, `insignias=${insigniaOperacion}`);

    // El buscador del historial admite la referencia correlativa.
    const primeraReferencia = await evaluar(`
      (() => {
        const celda = document.querySelector('.tabla tbody td strong');
        return celda ? celda.textContent.trim() : '';
      })()
    `);
    await llenar([['f-busqueda', primeraReferencia]]);
    await evaluar(`document.querySelector('.filtros button[type="submit"]')?.click()`);
    await new Promise((r) => setTimeout(r, 2000));

    const trasBuscarReferencia = await evaluar(`
      (() => {
        const filas = document.querySelectorAll('.tabla tbody tr');
        const textos = Array.from(document.querySelectorAll('.tabla tbody td strong')).map(t => t.textContent.trim());
        return { filas: filas.length, textos };
      })()
    `);
    comprobar(
      'La busqueda por referencia correlativa (COT-0193) encuentra la cotizacion',
      trasBuscarReferencia.filas === 1 && trasBuscarReferencia.textos.includes(primeraReferencia),
      `busqueda="${primeraReferencia}" -> ${trasBuscarReferencia.filas} fila(s)`,
    );

    // El panel de impacto operacional (solo para Jefatura).
    const impacto = await evaluar(`
      (() => {
        const barras = document.querySelectorAll('.impacto__barra');
        return {
          barras: barras.length,
          manual: document.querySelector('.impacto__barra--manual')?.textContent ?? '',
          sistema: document.querySelector('.impacto__barra--sistema')?.textContent ?? '',
          cifras: document.querySelectorAll('.impacto__cifra').length,
        };
      })()
    `);
    comprobar(
      'El panel de impacto operacional muestra el comparativo de tiempo',
      impacto.barras === 2 && impacto.cifras >= 3,
      `barras=${impacto.barras}, cifras=${impacto.cifras}`,
    );

    // ==================================================================
    console.log('\n8. SESION DEL ANALISTA (sin permisos de administracion)');
    // ==================================================================

    await evaluar(`window.localStorage.removeItem('cintac_comex_token')`);
    await navegar(`${FRONTEND}/login`);
    await new Promise((r) => setTimeout(r, 1500));

    // El acceso ya no tiene selector de perfil: el correo se escribe como
    // cualquier otro campo. Antes se hacia clic en la tarjeta "Analista Comex"
    // y el formulario se rellenaba solo.
    await llenar([
      ['email', 'analista@cintac.cl'],
      ['password', 'Analista2026'],
    ]);
    await evaluar(`document.querySelector('form').requestSubmit(), true`);

    await new Promise((r) => setTimeout(r, 3000));

    const textoAnalista = (await evaluar(`document.body.innerText`)) ?? '';
    const enlacesAnalista = (await evaluar(`
      Array.from(document.querySelectorAll('.barra__navegacion a')).map(a => a.textContent.trim())
    `)) ?? [];
    comprobar('El Analista accede a la aplicacion', /cotizacion de importacion/i.test(textoAnalista));
    comprobar('El Analista ve su nombre en la barra', /diego fuentes/i.test(textoAnalista));
    comprobar(
      'El enlace Tarifas NO aparece para el Analista',
      !enlacesAnalista.some((texto) => /tarifas/i.test(texto)),
      `enlaces=${JSON.stringify(enlacesAnalista)}`,
    );
    comprobar(
      'El enlace Usuarios NO aparece para el Analista',
      !enlacesAnalista.some((texto) => /usuarios/i.test(texto)),
      `enlaces=${JSON.stringify(enlacesAnalista)}`,
    );

    await evaluar(`window.location.href = '${FRONTEND}/tarifas'`);
    await new Promise((r) => setTimeout(r, 2500));

    const urlAnalistaTarifas = await evaluar(`window.location.pathname`);
    comprobar(
      'El Analista es redirigido si intenta abrir /tarifas directamente',
      urlAnalistaTarifas === '/cotizador',
      `ruta="${urlAnalistaTarifas}"`,
    );

    // Escribir /usuarios a mano es el caso interesante: el enlace no existe
    // para el Analista, asi que la unica forma de probarlo es por URL. La ruta
    // esta protegida en App.jsx y el endpoint responde 403 en el backend; son
    // dos capas distintas y ambas se necesitan.
    await evaluar(`window.location.href = '${FRONTEND}/usuarios'`);
    await new Promise((r) => setTimeout(r, 2500));

    const urlAnalistaUsuarios = await evaluar(`window.location.pathname`);
    comprobar(
      'El Analista es redirigido si intenta abrir /usuarios directamente',
      urlAnalistaUsuarios === '/cotizador',
      `ruta="${urlAnalistaUsuarios}"`,
    );

    // ==================================================================
    console.log('\n9. PANTALLA DE REGISTRO');
    // ==================================================================

    // Se visita sin sesion y con el codigo deliberadamente incorrecto: lo que
    // se comprueba es el formulario, el medidor y que la pantalla exista. El
    // alta efectiva se prueba en la suite de API, que es donde se puede
    // configurar REGISTRATION_CODE de forma controlada.
    await evaluar(`window.localStorage.removeItem('cintac_comex_token')`);
    await navegar(`${FRONTEND}/registro`, 2500);

    const rutaRegistro = await evaluar(`window.location.pathname`);
    comprobar('La pantalla de registro es accesible sin sesion', rutaRegistro === '/registro', `ruta="${rutaRegistro}"`);

    const arbolRegistro = await evaluar(`document.getElementById('root').children.length > 0`);
    comprobar('La pantalla de registro no se queda en blanco', arbolRegistro === true);

    const camposRegistro = await evaluar(`
      ['nombre', 'email-registro', 'codigoInvitacion', 'password-registro', 'passwordRepeticion']
        .every((id) => document.getElementById(id) !== null)
    `);
    comprobar('El formulario tiene los cinco campos', camposRegistro === true);

    // El codigo de invitacion es una credencial: se escribe en un campo de tipo
    // password, no visible al escribir.
    const codigoOculto = await evaluar(`
      (document.getElementById('codigoInvitacion')?.type ?? '') === 'password'
    `);
    comprobar('El codigo de invitacion se escribe de forma oculta', codigoOculto === true);

    const medidorPresente = await evaluar(`document.querySelectorAll('.medidor__item').length`);
    comprobar('Se muestra el medidor de requisitos', Number(medidorPresente) === 5, `items=${medidorPresente}`);

    // Con una contrasena debil, el boton de envio debe seguir deshabilitado:
    // es el primer filtro, y hace falta que el usuario escriba para comprobar
    // que el filtro responde.
    await llenar([['password-registro', 'debil']]);
    await new Promise((r) => setTimeout(r, 400));

    // "debil" tiene 5 caracteres y solo minusculas, asi que cumple exactamente
    // UNA regla: la de minuscula. Esperar 0 seria incorrecto, y esperar menos
    // que 5 es lo que demuestra que el medidor discrimina regla por regla en
    // vez de marcarlas todas en bloque.
    const cumplidosConDebil = await evaluar(`document.querySelectorAll('.medidor__item--cumple').length`);
    comprobar(
      'El medidor marca solo la regla que la contrasena debil si cumple',
      Number(cumplidosConDebil) === 1,
      `cumple=${cumplidosConDebil} (se espera 1: la de minuscula)`,
    );

    const botonDeshabilitado = await evaluar(`
      (() => {
        const boton = [...document.querySelectorAll('button[type="submit"]')][0];
        return boton ? boton.disabled : 'NO_EXISTE';
      })()
    `);
    comprobar('El boton de alta sigue deshabilitado con contrasena debil', botonDeshabilitado === true, `disabled=${botonDeshabilitado}`);

    // Ahora una contrasena que cumple las cinco reglas: el medidor debe
    // marcar todas y el boton seguir deshabilitado porque faltan los demas
    // campos. Asi se comprueba que el medidor responde sin depender del
    // backend.
    await llenar([['password-registro', 'Segura#2026'], ['passwordRepeticion', 'Segura#2026']]);
    await new Promise((r) => setTimeout(r, 400));

    const cumplidosConFuerte = await evaluar(`document.querySelectorAll('.medidor__item--cumple').length`);
    comprobar('El medidor acepta una contrasena que cumple todo', Number(cumplidosConFuerte) === 5, `cumple=${cumplidosConFuerte}`);

    const textoRegistro = (await evaluar(`document.body.innerText`)) ?? '';
    comprobar('La pantalla ofrece volver al inicio de sesion', /Iniciar sesion/i.test(textoRegistro));

    // ---------------- Alta real: el caso que mas se rompio ----------------
    //
    // El bug que motiva esta comprobacion: el backend responde 201 con
    // `{ pendiente: true }` y SIN token, porque la cuenta nace con
    // `activo = FALSE`. El frontend asumia que si habia token, lo guardaba y
    // pedia despues /auth/me; ese 401 final se mostraba como ERROR aunque el
    // alta se hubiera hecho bien y la solicitud SI llegara a Jefatura.
    //
    // Solo se puede ejecutar con REGISTRATION_CODE configurado en el entorno
    // de esta suite: sin el, la comprobacion se omite y se avisa.
    const codigoRegistro = process.env.REGISTRATION_CODE ?? '';

    if (!codigoRegistro) {
      console.log('          (omitida: defina REGISTRATION_CODE para probar el alta real)');
    } else {
      const correoPrueba = `verificacion.registro.${Date.now()}@cintac.cl`;

      await llenar([
        ['nombre', 'Verificacion Registro'],
        ['email-registro', correoPrueba],
        ['codigoInvitacion', codigoRegistro],
        ['password-registro', 'Verificacion#2026'],
        ['passwordRepeticion', 'Verificacion#2026'],
      ]);
      await new Promise((r) => setTimeout(r, 400));

      const botonListo = await evaluar(`
        (() => {
          const boton = [...document.querySelectorAll('button[type="submit"]')][0];
          return boton ? !boton.disabled : null;
        })()
      `);
      comprobar(
        'El boton de alta se habilita con los cinco campos completos',
        botonListo === true,
        `habilitado=${botonListo}`,
      );

      await evaluar(`document.querySelector('form').requestSubmit(), true`);
      await new Promise((r) => setTimeout(r, 2000));

      const resultadoAlta = await evaluar(`
        (() => {
          const alertaError = document.querySelector('.alerta--error');
          const alertaExito = document.querySelector('.alerta--exito');
          return {
            error: alertaError ? alertaError.innerText.replace(/\\s+/g, ' ').trim() : '',
            exito: alertaExito ? alertaExito.innerText.replace(/\\s+/g, ' ').trim() : '',
            token: window.localStorage.getItem('cintac_comex_token'),
          };
        })()
      `);

      comprobar(
        'El alta pendiente confirma la solicitud en vez de mostrar un error',
        resultadoAlta.exito.includes('Solicitud enviada') && resultadoAlta.error === '',
        `exito="${resultadoAlta.exito}" error="${resultadoAlta.error}"`,
      );

      comprobar(
        'El alta pendiente NO abre sesion (no queda token en el navegador)',
        !resultadoAlta.token,
        `token=${resultadoAlta.token === null ? 'ausente' : `"${resultadoAlta.token}"`}`,
      );

      // Y desde el lado de la API: la solicitud tiene que estar esperando la
      // aprobacion. Si el alta se perdiera, Jefatura no tendria nada que
      // aprobar y el usuario se quedaria sin feedback.
      const sesionAdmin = await (
        await fetch(`${API}/api/v1/auth/login`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ email: 'jefe@cintac.cl', password: 'Jefatura2026' }),
        })
      ).json();

      const listado = await (
        await fetch(`${API}/api/v1/usuarios`, {
          headers: { Authorization: `Bearer ${sesionAdmin.datos.token}` },
        })
      ).json();

      const solicitud = listado.datos.usuarios.find((u) => u.email === correoPrueba);
      comprobar(
        'La solicitud llega a la bandeja de solicitudes pendientes de Jefatura',
        Boolean(solicitud) && solicitud.activo === false,
        `cuenta=${solicitud ? `encontrada (activo=${solicitud.activo})` : 'NO ENCONTRADA'}`,
      );

      console.log(
        `          (cuenta de prueba: ${correoPrueba} -> se elimina con "npm run limpiar:pruebas")`,
      );
    }

    // ==================================================================
    console.log('\n10. PERSISTENCIA DE SESION AL RECARGAR');
    // ==================================================================

    // La seccion anterior entro a /registro SIN sesion, quitando el token a
    // proposito. Antes de comprobar la persistencia hay que recuperar una: sin
    // sesion, /historial redirige a /login y la comprobacion mediria lo
    // contrario de lo que dice. Se vuelve a entrar como Analista.
    await evaluar(`window.localStorage.removeItem('cintac_comex_token')`);
    await navegar(`${FRONTEND}/login`, 1500);
    await llenar([
      ['email', 'analista@cintac.cl'],
      ['password', 'Analista2026'],
    ]);
    await evaluar(`document.querySelector('form').requestSubmit(), true`);
    await new Promise((r) => setTimeout(r, 3000));

    await navegar(`${FRONTEND}/historial`, 2500);
    const rutaTrasRecarga = await evaluar(`window.location.pathname`);
    comprobar('Recargar no expulsa al usuario de la sesion', rutaTrasRecarga === '/historial', `ruta="${rutaTrasRecarga}"`);

    // ==================================================================
    console.log('\n11. ERRORES DE CONSOLA');
    // ==================================================================
    comprobar(
      'La aplicacion no lanzo excepciones durante la prueba',
      erroresConsola.length === 0,
      erroresConsola.length ? erroresConsola.slice(0, 3).map((e) => `\n          ${String(e).split('\n')[0]}`).join('') : 'sin excepciones',
    );

    // ==================================================================
    socket.close();
  } finally {
    limpiar();
  }

  console.log(`\n${'='.repeat(70)}`);
  console.log(`Comprobaciones ejecutadas: ${total}`);
  console.log(`Fallidas: ${fallos}`);
  console.log(fallos === 0 ? 'RESULTADO: el frontend renderiza y se comporta como se espera.\n' : 'RESULTADO: hay comprobaciones fallidas.\n');

  process.exit(fallos === 0 ? 0 : 1);
}

main().catch((error) => {
  console.error('\nError al verificar el frontend:', error.message);
  process.exit(1);
});