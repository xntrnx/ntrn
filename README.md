# Galería con certificados de autenticidad

Sitio de un solo artista para mostrar y vender obra original. Cada obra tiene su
página, su precio y un certificado de autenticidad firmado digitalmente, con un
código QR único y un sello en la cadena de bloques de Bitcoin. Cualquiera puede
comprobarlo en su navegador.

- Los compradores se registran, guardan una dirección de envío en México
  (validada con el código postal) y pagan con Stripe.
- Al confirmarse el pago, el sitio genera sola la guía de envío (Estafeta, por
  medio de Envia.com) y registra la venta.
- Cada comprador ve sus compras, el seguimiento del envío, sus obras y sus
  certificados en **Mi cuenta**.
- El certificado de autenticidad acredita que la obra es auténtica; no nombra al
  dueño, así que no cambia cuando la obra se vende.
- El registro de propiedad (quién compró cada obra y quién la tiene ahora) se
  guarda aparte en la base de datos y se puede consultar en **Registro**.
- El administrador sube obras, fotografías y versiones digitales, firma
  certificados y lleva los pedidos desde un panel en el mismo sitio.

Las páginas son archivos estáticos (GitHub Pages). Los datos, las cuentas, los
archivos y la lógica de pagos y envíos viven en Supabase (proyecto **Galeria**).

## Contenido

- [Las páginas](#las-páginas)
- [Puesta en marcha](#puesta-en-marcha)
- [Publicar una obra](#publicar-una-obra)
- [Cuando alguien compra](#cuando-alguien-compra)
- [Pedidos en el panel](#pedidos-en-el-panel)
- [Reventas, regalos y herencias](#reventas-regalos-y-herencias)
- [El certificado](#el-certificado)
- [Tu llave de firma](#tu-llave-de-firma)
- [Qué protege y qué no](#qué-protege-y-qué-no)
- [Datos personales](#datos-personales)
- [Archivos del repositorio](#archivos-del-repositorio)
- [Probar en tu computadora](#probar-en-tu-computadora)

## Las páginas

| Página | Para | Qué hace |
| --- | --- | --- |
| `index.html` | Visitantes | Las obras publicadas, con filtro Todas / Disponibles, y tus datos de contacto. |
| `work.html?id=…` | Visitantes | Una obra: fotografías, ficha, precio, compra y enlace a su certificado. |
| `cuenta.html` | Compradores | Entrar, crear cuenta, recuperar contraseña. Compras con seguimiento, colección, direcciones y perfil. |
| `verify.html` | Todos | Sin parámetros: el registro público de obras y un comprobador de archivos de certificado. Con `?c=código`: el certificado, su verificación y la trazabilidad de la obra. Se imprime como documento. |
| `admin.html` | Tú | Panel: obras, pedidos, registro y transferencias, llave de firma y ajustes. Solo entra una cuenta marcada como administrador. |
| `legal.html` | Todos | Aviso de privacidad y términos de venta (plantilla: revísala). |

## Puesta en marcha

La base de datos, el almacenamiento y las funciones del servidor ya están
instalados en el proyecto de Supabase **Galeria**. Faltan los pasos que necesitan
tus cuentas y credenciales. Hazlos en este orden.

### 1. Publica el sitio

En GitHub: **Settings → Pages → Deploy from a branch**, rama `main`, carpeta
`/ (root)`. El archivo `CNAME` publica el sitio en el dominio
`https://unapausa-galeria.bond/`; en **Settings → Pages** activa también
*Enforce HTTPS*. A esa dirección se le llama **dirección del sitio** en lo que
sigue.

### 2. Configura el inicio de sesión (Supabase → Authentication)

- **URL Configuration → Site URL:** la dirección del sitio.
- **URL Configuration → Redirect URLs:** agrega `https://unapausa-galeria.bond/**`.
  Sin esto fallan los enlaces de confirmación y de nueva contraseña.
- **Sign In / Providers → Email:** deja activado *Confirm email*.
- **Emails → SMTP Settings:** el correo incluido en Supabase solo envía unos
  pocos mensajes por hora y solo a los miembros de tu equipo de Supabase: con él,
  tus compradores no recibirían el correo para confirmar su cuenta. Usa la cuenta
  de la galería, `unapausagaleria@gmail.com`:
  1. En esa cuenta de Google activa la verificación en dos pasos y crea una
     contraseña de aplicación en `myaccount.google.com/apppasswords`.
  2. Activa *Enable custom SMTP* con: Sender email `unapausagaleria@gmail.com`,
     Sender name `unapausa galería`, Host `smtp.gmail.com`, Port `465`, Username
     `unapausagaleria@gmail.com` y la contraseña de aplicación como Password.
  3. Gmail envía unos 500 correos al día. Si algún día no alcanza, cambia a un
     servicio de correo transaccional con tu dominio.

### 3. Stripe (pagos)

1. En el panel de Stripe, en **Developers → API keys**, copia la **Secret key**
   (`sk_live_…`, o `sk_test_…` para probar).
2. En **Developers → Webhooks → Add endpoint**:
   - URL: `https://gbaksxnabigpiymnrvzs.supabase.co/functions/v1/stripe-webhook`
   - Eventos: `checkout.session.completed`, `checkout.session.async_payment_succeeded`,
     `checkout.session.async_payment_failed` y `checkout.session.expired`.
   - Al crearlo, copia su **Signing secret** (`whsec_…`).
3. Los medios de pago se eligen en **Settings → Payment methods**. Tarjeta basta.
   Si activas OXXO, el pedido queda «esperando pago» y la obra apartada hasta que
   el comprador pague la ficha o venza.

Haz todo primero en **modo de prueba** de Stripe (tarjeta `4242 4242 4242 4242`)
y, cuando funcione, repite los pasos 1 y 2 en modo real.

### 4. Envia.com (guías)

Crea tu cuenta en Envia.com, agrega saldo (las guías se pagan de ahí) y copia tu
**API token** desde la sección de desarrolladores. Envia tiene un entorno de
pruebas que no genera guías reales.

### 5. Guarda las credenciales en Supabase

En Supabase: **Edge Functions → Secrets → Add new secret**. Nunca las pongas en
el código ni en este repositorio.

| Nombre | Valor |
| --- | --- |
| `STRIPE_SECRET_KEY` | La Secret key de Stripe. |
| `STRIPE_WEBHOOK_SECRET` | El Signing secret del webhook. |
| `ENVIA_API_TOKEN` | El token de Envia.com. |
| `ENVIA_ENV` | `production` para guías reales. Cualquier otro valor (o vacío) usa el entorno de pruebas de Envia. |

Hasta que existan, el sitio funciona pero no vende: al calcular el envío dice que
las compras en línea todavía no están activas.

### 6. Hazte administrador

Crea tu cuenta en `cuenta.html` como cualquier comprador y confirma tu correo.
Después, en Supabase: **SQL Editor**, ejecuta (con tu correo):

```sql
update public.profiles set is_admin = true where email = 'tu-correo@ejemplo.com';
```

Al volver a entrar verás **Admin** en el menú.

### 7. Llena los Ajustes del panel

En `admin.html`, pestaña **Ajustes**:

- **Sitio:** nombre de la galería (cabecera, pie, títulos y membrete del
  certificado impreso; viene como `unapausa galería`), nombre del artista (se
  firma en cada certificado), frase, texto de presentación, contacto, prefijo de
  referencias (por ejemplo `AB` da `AB-2026-001`) y la **dirección pública del
  sitio** (`https://unapausa-galeria.bond/`), que va en los códigos QR y a la que
  Stripe regresa al comprador. El correo de contacto y la dirección ya están
  puestos.
- **Envíos:** la dirección donde la paquetería recoge las obras, la paquetería
  (`estafeta`), el servicio preferido (`express`; si no hay para un destino se usa
  el más barato), si se asegura cada envío por el valor de la obra y un cargo fijo
  de embalaje.

### 8. Crea tu llave de firma

Pestaña **Llave de firma → Crear la llave de firma**. Elige una frase de al
menos 12 caracteres. Se descarga un archivo `llave-de-firma-XXXXXXXX.json`:
guárdalo con respaldo. Lee [Tu llave de firma](#tu-llave-de-firma).

> **Plan gratuito de Supabase:** un proyecto gratuito se pausa si pasa una semana
> sin actividad, y entonces el sitio no carga obras ni acepta compras hasta que lo
> reanudes desde el panel de Supabase. Para una tienda abierta conviene el plan Pro.

## Publicar una obra

En el panel, **Obras → Nueva obra**. El editor tiene seis pasos.

1. **Ficha y precio.** Título, año, técnica, medidas, edición, descripción y
   precio en pesos enteros. La referencia se propone sola y no cambia nunca.
   Anota también el peso y las medidas **del paquete ya embalado**: con ellas se
   cotiza la guía. Al guardar aparecen los demás pasos.
2. **Fotografías.** Cinco obligatorias: frente, reverso, firma, detalle y canto.
   Hasta seis adicionales. Se reducen a 2400 px en tu navegador antes de subirse,
   y la huella SHA-256 de cada una queda en el certificado.
3. **Versión digital (opcional).** Un archivo de hasta 50 MB (alta resolución,
   video, modelo 3D…). Queda privado: solo el poseedor actual lo descarga desde
   su cuenta. Su huella va en el certificado.
4. **Historia de propiedad.** Agrega la creación de la obra y notas como
   exposiciones o publicaciones. Las ventas y transferencias se agregan solas.
   Es parte del registro de la galería, no del certificado.
5. **Certificado.** Abre tu llave, pulsa **Preparar certificado**, revisa el
   borrador y pulsa **Firmar y emitir**. El servidor comprueba que lo firmado
   coincide con la obra, le asigna su código y QR, y sella su huella en Bitcoin.
   Desde ahí descargas el QR en SVG o PNG para imprimirlo y pegarlo al reverso
   de la obra.
6. **Publicación.** **Publicar y poner a la venta** se habilita cuando no falta
   nada (precio, fotos, paquete, dirección de origen y certificado al día).
   **Mostrar sin vender** la deja visible sin botón de compra; **Ocultar** la
   devuelve a borrador. Un borrador sin certificados se puede borrar.

Si cambias la ficha, las fotografías o la versión digital de una obra que ya
tiene certificado, el panel lo marca como **desactualizado**: firma una nueva
revisión. Una obra con certificado desactualizado no se puede comprar.

## Cuando alguien compra

1. El comprador elige su dirección y pulsa **Calcular envío**: el sitio cotiza
   con Envia y muestra el total.
2. Al pulsar **Pagar con tarjeta**, la obra queda apartada 30 minutos y se abre la
   página de pago de Stripe. Si no paga a tiempo o cancela, vuelve a estar
   disponible.
3. Stripe avisa al sitio cuando el pago se confirma (el webhook). Entonces:
   - el pedido pasa a **Pagado** y la obra a **Vendida**;
   - el comprador queda como poseedor y se agrega la venta a la historia, con su
     nombre público si lo autorizó o como «Colección privada, ciudad»;
   - se genera la guía en Envia y se guarda el PDF.
4. Empacas la obra con su certificado, pegas la guía y entregas el paquete. El
   certificado no se vuelve a firmar: sigue siendo el mismo.
5. El comprador sigue el envío en **Mi cuenta**. El estado se actualiza al
   consultarlo, y el pedido pasa a **Entregado** cuando la paquetería lo reporta.

## Pedidos en el panel

Pestaña **Pedidos**: cada pedido muestra comprador, dirección, cobro, envío,
guía y su historial. Acciones según el estado:

- **Generar guía**: si la guía automática falló (por ejemplo, sin saldo en Envia).
  Si Envia no respondió a tiempo, el pedido lo indica como **incierto**: la guía
  pudo crearse y cobrarse. Revisa primero en tu panel de Envia antes de generar otra.
- **Descargar guía (PDF)**, **Actualizar rastreo**, **Marcar como enviado**,
  **Marcar como entregado**.
- **Cancelar y reembolsar**: devuelve el pago completo por Stripe, intenta
  cancelar la guía en Envia y vuelve a poner la obra a la venta. Si el paquete ya
  salió, coordina la devolución con el comprador.

## Reventas, regalos y herencias

Cuando una obra cambia de manos fuera del sitio, en **Registro → Registrar una
transferencia** escribe cómo debe aparecer el nuevo poseedor y, si tiene cuenta en
el sitio, su correo (así verá la obra y su versión digital en su cuenta). Se
agrega a la historia de la obra. El certificado no cambia.

La misma pestaña muestra el poseedor actual de cada obra, su certificado vigente
y el estado del sello en Bitcoin, y tiene un botón para revisar los sellos pendientes.

## El certificado

El certificado acredita la autenticidad de la obra. No es un título de propiedad
ni nombra al dueño: acompaña a la obra aunque cambie de manos. El registro de
propiedad lo lleva la galería aparte y la página del certificado lo muestra como
información del registro, fuera de lo firmado.

Es un registro JSON con formato `ntrn.certificate/3` que contiene: artista,
título, año, técnica, medidas, edición, descripción, la huella SHA-256 de cada
fotografía, la de la versión digital, la fecha, el número de revisión, la huella
de la revisión que reemplaza y un código único de 16 caracteres.

- **Firma.** Se firma en tu navegador con tu llave Ed25519 sobre
  `ntrn.certificate/3` + salto de línea + el JSON canónico (llaves ordenadas,
  sin espacios). El servidor rechaza la emisión si la firma no corresponde a la
  llave activa o si el borrador ya no coincide con la obra.
- **Código y QR.** El QR apunta a `verify.html?c=código`. Esa página vuelve a
  comprobar la firma en el navegador de quien la abre, recalcula la huella de cada
  fotografía publicada y dice si el certificado es el vigente o fue reemplazado.
- **Revisiones.** Solo se emite una revisión nueva si cambian los datos de la obra
  (ficha, fotografías, versión digital o el nombre del artista). Enlaza con la
  anterior, y las anteriores siguen visibles como «reemplazadas».
- **Formato anterior.** Los certificados firmados antes con `ntrn.certificate/2`
  (que sí nombraban al poseedor) se siguen verificando. Para cambiar uno por el
  formato nuevo, firma una nueva revisión desde la obra.
- **Sello en Bitcoin.** La huella del certificado se envía a los calendarios
  públicos de OpenTimestamps y queda grabada en un bloque de Bitcoin en unas horas.
  Desde la página del certificado se descargan el archivo del certificado y la
  prueba `.ots`; con ellos cualquiera puede comprobar en opentimestamps.org que el
  certificado existía en esa fecha, sin depender de este sitio.

## Tu llave de firma

- El archivo de la llave está cifrado con tu frase (PBKDF2 + AES-GCM). Se
  descifra solo en tu navegador al abrirla y se olvida al cerrar la pestaña. Nunca
  se sube a ningún lado.
- Guarda el archivo y la frase **en lugares distintos**, con respaldo (por
  ejemplo, una memoria USB guardada y una copia en otro sitio). Si pierdes
  cualquiera de los dos no podrás firmar más, aunque los certificados emitidos
  siguen siendo válidos.
- **Reemplazar la llave:** crea una nueva. La anterior queda **retirada**: ya no
  firma, pero sus certificados siguen siendo válidos.
- **Revocar:** solo si la llave se perdió o alguien más la tiene. Todos los
  certificados firmados con ella aparecerán como **no válidos** hasta que firmes
  nuevas revisiones con otra llave.

## Qué protege y qué no

- **Protege** contra certificados falsos o alterados: cambiar una sola letra
  rompe la firma, y no se puede firmar sin tu archivo y tu frase.
- **Protege** contra cambiar las fotografías: las de la obra deben coincidir con
  las huellas firmadas.
- **Fija la fecha:** el sello en Bitcoin prueba que el certificado existía en ese
  momento, aunque este sitio desaparezca.
- **No prueba** por sí solo que una pieza física concreta sea la del certificado:
  eso lo apoyan las cinco fotografías registradas (firma, reverso, detalles) y el
  QR pegado a la obra. Quien dude puede comparar la pieza con esas fotografías.
- **Depende** de que tu cuenta de administrador y tu llave estén seguras: usa una
  contraseña única para tu cuenta y no compartas el archivo de la llave.
- Las funciones del servidor guardan las credenciales de Stripe y Envia; el
  navegador solo usa la llave pública de Supabase. Las reglas de la base (RLS)
  impiden que un comprador vea datos de otros o cambie precios, estados o
  propietarios.

## Datos personales

El sitio guarda nombre, correo, teléfono y direcciones de los compradores para
vender y enviar. `legal.html` trae un aviso de privacidad y unos términos de venta
**de plantilla**, que toman tu nombre, domicilio y correo de Ajustes. Revísalos con
un abogado y completa lo que está entre corchetes (IVA y facturación, tiempos de
entrega, devoluciones) antes de vender.

## Archivos del repositorio

| Archivo | Qué es |
| --- | --- |
| `index.html`, `work.html`, `cuenta.html`, `verify.html`, `admin.html`, `legal.html` | Las páginas. |
| `config.js` | Dirección del proyecto de Supabase y su llave pública (no es secreta). |
| `assets/core.js` | Compartido: conexión, formato y verificación del certificado, QR, formularios. |
| `assets/gallery.js`, `work.js`, `cuenta.js`, `verify.js`, `legal.js` | Lógica de cada página. |
| `assets/admin.js`, `assets/admin-works.js` | El panel: pedidos, registro, llave y ajustes; y el editor de obras. |
| `assets/site.css` | Todos los estilos. |
| `assets/vendor/` | Bibliotecas incluidas: cliente de Supabase y generador de QR. |
| `supabase/migrations/` | La base de datos: tablas, reglas de acceso, funciones y almacenamiento. |
| `supabase/functions/` | Funciones del servidor: `checkout` (cotizar y pagar), `stripe-webhook` (confirmar pagos), `orders` (guías, rastreo, cancelaciones), `account` (código postal, direcciones, descarga digital) y `certificates` (emitir y sellar en Bitcoin). `_shared/` tiene el código común. |

Para volver a instalar todo en otro proyecto de Supabase: aplica las migraciones
en orden, despliega cada función con `verify_jwt` desactivado (cada una comprueba
quién llama) y cambia `config.js` y la línea `Content-Security-Policy` de cada
página a la nueva dirección.

## Probar en tu computadora

Desde la carpeta del repositorio:

```bash
python3 -m http.server 8000
```

Abre `http://localhost:8000/`. Se conecta al mismo proyecto de Supabase, así que
lo que hagas ahí es real. Para entrar o confirmar cuentas desde ahí, agrega
`http://localhost:8000/**` a las Redirect URLs de Supabase.
