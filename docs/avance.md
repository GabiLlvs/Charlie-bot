# Avance — Charlie-bot

Bitácora del proyecto (más reciente arriba). Completar en el mismo cambio que el código.

## 2026-12-01 — Stickers con sonido (`feat/sticker-con-sonido`)

**Contexto.** Baileys 7.0.0 (salió hoy) todavía no los soporta: el `.proto` no cambió y el issue WhiskeySockets/Baileys#2932 sigue abierto, sin respuesta de los mantenedores. WhatsApp los manda en un campo nuevo de primer nivel, `Message #134 → #1 Message → stickerMessage`, con `#24 = 0`, `#25` = emoji opcional y `#26` = `AudioMessage` (opus). El audio lleva además `contextInfo #74 { #1 = 1, #2 = mediaKey }`. Baileys descartaba el campo y el mensaje llegaba vacío. Validado con un sticker real: audio opus mono 48 kHz, 4,96 s, 20 KB.

**Captura (diagnóstico).**
- Con `STICKER_CAPTURE=1`, `src/sticker-capture.js` guarda los bytes crudos de los stickers en `data/sticker-captures/` (máximo 20 archivos) y `scripts/inspect-capture.js` los muestra campo por campo, marcando los que Baileys no conoce.
- Variable agregada a `.env.example` y `docker-compose.yml`, apagada por defecto. Los scripts se copian a la imagen.

**Recepción.**
- `src/sound-sticker.js` envuelve `proto.Message.decode`, recupera el sticker del `#134` y adjunta el audio (también dentro de `deviceSentMessage`). `getIncomingMedia` lo expone como `media.sound`.
- El bot lo registra en el log y, con la captura activa, baja el `.ogg`.

**Envío: video → sticker con sonido.**
- Si llega un video con audio, Charlie responde con un sticker con sonido. `extractStickerAudio` (`src/sticker.js`) extrae ogg/opus mono 48 kHz de hasta 5 s, sin metadata ni carátula. El mimetype tiene que ser exactamente `audio/ogg; codecs=opus`.
- `proto.Message.encode` envuelto: un `stickerMessage` con audio adjunto se emite dentro de `#134` como lo hace el cliente oficial. Funciona también anidado en `deviceSentMessage`.
- `sendSoundSticker` (`generateWAMessage` + `prepareWAMessageMedia` + `relayMessage`) corre dentro de `sendMessageSafe`, así mantiene los reintentos 463 y la espera de errores.
- Si el video no tiene audio (GIFs de WhatsApp) o el envío falla, sale el sticker común como antes.
- Límite: el audio se corta a 5 s y la animación no; con videos largos, el sonido no cubre todo el loop.

**Conexión.** La versión de WhatsApp Web se consulta al arrancar con `fetchLatestWaWebVersion`. La que trae fija Baileys rc14 daba error 405 al vincular un dispositivo nuevo. Si la consulta falla, se usa la de Baileys.

**Pruebas.** El parser de wire format se movió a `src/proto-wire.js`, compartido con el script. 11 pruebas nuevas (26 en total): decode, encode de ida y vuelta, `deviceSentMessage`, estructura igual a la captura real y extracción de audio de videos con y sin sonido.

**Pendiente.**
- Confirmar en un teléfono que el sticker enviado suena.
- Un sticker animado recibido (WebP animado) hace fallar a ffmpeg al reconvertirlo. El problema ya existía.
- Cuando Baileys agregue soporte oficial (#2932), sacar los parches de `proto.Message`.

## 2026-10-29 — `dev`

- Rechazo de varias imágenes: texto seguido del sticker transparente de Charlie enojado, incluido en `src/assets/` y en Docker.
- Álbumes identificados por la asociación al mensaje padre; hijos demorados y mensajes duplicados no generan stickers adicionales. Cola de procesamiento en lugar de descartar mensajes mientras el bot está ocupado.
- Reconexiones: cancelar lotes de sockets anteriores y cerrar por SIGTERM sin desvincular, esperando el guardado de credenciales. Mantener `append` para aceptar mensajes entregados tras estar offline.
- Integrada la corrección de duplicados de `main` (2026-10-23): la deduplicación ahora vive en el handler compartido y cubre `notify` + `append`, incluso tras una reconexión dentro del mismo proceso.
- Docker: revisión del commit en imagen y logs, instrucciones de recreación conservando el volumen de sesión. FFmpeg respeta `FFMPEG_BIN` y maneja errores al iniciar el proceso.
- Instalados Docker Desktop 4.97.0, Docker 29.9.2, Compose 5.6.1 y WSL 2.7.14 en Windows; motor Linux operativo tras el reinicio. Build de `charlie-bot:latest` y `docker compose config --quiet` aprobados. Las 15 pruebas pasan también dentro del contenedor, con usuario sin privilegios y filesystem read-only; conversión real de PNG, GIF y MP4 a WebP 512×512 verificada con FFmpeg. Queda pendiente el despliegue y envío real en el servidor.

## 2026-10-23

- Fix: una sola respuesta por foto — solo `messages.upsert` tipo `notify` y dedupe por `key.id` (evitaba sticker doble con notify+append).

## 2026-10-18 — `dev`

- Landing estática de portfolio en `portfolio/`, independiente del bot y sin dependencias adicionales.

## 2026-10-18 — `dev`

- Rama `dev` en origin como integración / test. `main` queda para stage / producción.
- Features y fixes de ahora en más nacen de `dev` y vuelven a `dev` por PR; promoción a `main` cuando esté estable.
- Arranque de skills personales (Cursor) y de esta bitácora para no perder contexto al crecer.

## 2026-10-14 — `main`

- Bot inicial (Baileys 7): foto/GIF → sticker WebP 512×512; sin respuesta en grupos.
- Textos de “de a una foto” y número +54 en README.
- Docker multi-stage (`node:24-alpine`, usuario no-root, volumen de sesión, rootfs read-only) — PR #1.
