import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import {
  downloadMediaMessage,
  generateWAMessage,
  prepareWAMessageMedia,
  proto,
} from "@whiskeysockets/baileys";
import { bytesField, lenField, tryParse, varintField } from "./proto-wire.js";

/**
 * Stickers con sonido de WhatsApp (todavía no soportados por Baileys 7.0.0).
 *
 * Llegan envueltos en un campo nuevo de primer nivel que el .proto no conoce:
 *   Message #134 { #1 Message { stickerMessage(#26) { …, #25 emoji, #26 AudioMessage } } }
 * Baileys lo descarta y el mensaje queda vacío. Acá lo recuperamos de los
 * bytes crudos antes de que se pierdan. Estructura según pruebas de la
 * comunidad (WhiskeySockets/Baileys#2932), no documentación oficial.
 */

const SOUND_WRAPPER = 134;
const WRAPPED_MESSAGE = 1;
const STICKER = 26;
const DEVICE_SENT = 31;
const DEVICE_SENT_MESSAGE = 2;
const STICKER_EMOJI = 25;
const STICKER_AUDIO = 26;

/** Clave del audio en el stickerMessage. Symbol enumerable: sobrevive a Object.assign/spread. */
export const SOUND = Symbol.for("charlie.soundSticker");

let installed = false;

/** Busca el envoltorio en un Message crudo. Devuelve sus partes o null. */
export function findSoundSticker(raw) {
  const wrapper = bytesField(tryParse(raw), SOUND_WRAPPER);
  const inner = bytesField(tryParse(wrapper), WRAPPED_MESSAGE);
  const sticker = bytesField(tryParse(inner), STICKER);
  if (!inner || !sticker) return null;
  const stickerFields = tryParse(sticker);
  const emoji = bytesField(stickerFields, STICKER_EMOJI);
  return {
    inner,
    emoji: emoji ? Buffer.from(emoji).toString("utf8") : null,
    audio: bytesField(stickerFields, STICKER_AUDIO),
  };
}

/** Completa `msg` (ya decodificado por Baileys) con el sticker con sonido de `raw`. */
function restore(msg, raw, decode) {
  const found = findSoundSticker(raw);
  if (!found || msg.stickerMessage) return;

  const inner = decode(found.inner);
  for (const [key, value] of Object.entries(inner)) {
    if (msg[key] == null) msg[key] = value;
  }
  if (!found.audio || !msg.stickerMessage) return;
  try {
    msg.stickerMessage[SOUND] = {
      audio: proto.Message.AudioMessage.decode(found.audio),
      emoji: found.emoji,
    };
  } catch {
    /* audio ilegible: queda como sticker común */
  }
}

/** Decodifica un Message crudo recuperando stickers con sonido (directo o deviceSentMessage). */
export function decodeWithSoundSticker(raw, decode) {
  const msg = decode(raw);
  try {
    restore(msg, raw, decode);
    const sentRaw = bytesField(tryParse(bytesField(tryParse(raw), DEVICE_SENT)), DEVICE_SENT_MESSAGE);
    if (sentRaw && msg.deviceSentMessage?.message) {
      restore(msg.deviceSentMessage.message, sentRaw, decode);
    }
  } catch {
    /* nunca romper la recepción por esto */
  }
  return msg;
}

/** AudioMessage como lo manda el cliente oficial: + contextInfo #74 { #1 = 1, #2 = mediaKey }. */
function encodeStickerAudio(audio) {
  const bytes = proto.Message.AudioMessage.encode(audio).finish();
  if (!audio.mediaKey?.length) return Buffer.from(bytes);
  const extra = Buffer.concat([varintField(1, 1), lenField(2, audio.mediaKey)]);
  // Un segundo #17 se fusiona con el contextInfo que ya hubiera (regla de protobuf).
  return Buffer.concat([bytes, lenField(17, lenField(74, extra))]);
}

/** Bytes del campo #134 completo (sin el tag) para un stickerMessage con sonido. */
export function encodeSoundStickerWrapper(stickerMessage, sound) {
  const sticker = Buffer.concat([
    proto.Message.StickerMessage.encode(stickerMessage).finish(),
    varintField(24, 0),
    ...(sound.emoji ? [lenField(STICKER_EMOJI, Buffer.from(sound.emoji))] : []),
    lenField(STICKER_AUDIO, encodeStickerAudio(sound.audio)),
  ]);
  return lenField(WRAPPED_MESSAGE, lenField(STICKER, sticker));
}

/** Codifica un Message; si su sticker tiene sonido, lo emite dentro de #134. */
export function encodeWithSoundSticker(message, writer, encode) {
  const sound = message?.stickerMessage?.[SOUND];
  if (!sound) return encode(message, writer);
  const { stickerMessage, ...rest } = message;
  const out = encode(rest, writer);
  out.uint32((SOUND_WRAPPER << 3) | 2).bytes(encodeSoundStickerWrapper(stickerMessage, sound));
  return out;
}

/** Instala decode y encode de stickers con sonido sobre proto.Message (una sola vez). */
export function installSoundStickers() {
  if (installed) return;
  installed = true;
  const originalDecode = proto.Message.decode.bind(proto.Message);
  proto.Message.decode = function decodeSoundSticker(reader, length) {
    // Solo buffers completos: los sub-mensajes anidados llegan como Reader.
    if (!(reader instanceof Uint8Array) || length !== undefined) {
      return originalDecode(reader, length);
    }
    return decodeWithSoundSticker(reader, (buf) => originalDecode(buf));
  };

  // Baileys llama a proto.Message.encode en cada envío (y anidado en deviceSentMessage).
  const originalEncode = proto.Message.encode.bind(proto.Message);
  proto.Message.encode = function encodeSoundSticker(message, writer) {
    return encodeWithSoundSticker(message, writer, originalEncode);
  };
}

export const STICKER_AUDIO_MIMETYPE = "audio/ogg; codecs=opus";

/**
 * Envía `sticker` (WebP) con `audio` (ogg/opus) como sticker con sonido.
 * Mismo camino que sock.sendMessage, pero adjuntando el audio antes de relayMessage.
 */
export async function sendSoundSticker(sock, jid, { sticker, audio, seconds }, options = {}) {
  const upload = sock.waUploadToServer;
  const fullMsg = await generateWAMessage(jid, { sticker }, {
    userJid: sock.user.id,
    upload,
    quoted: options.quoted,
  });
  const { audioMessage } = await prepareWAMessageMedia(
    { audio, mimetype: STICKER_AUDIO_MIMETYPE, seconds },
    { upload },
  );
  const stickerMessage = fullMsg.message.stickerMessage;
  stickerMessage.isAnimated = true;
  stickerMessage[SOUND] = { audio: audioMessage, emoji: null };
  await sock.relayMessage(jid, fullMsg.message, { messageId: fullMsg.key.id });
  return fullMsg;
}

/** { audio: AudioMessage, emoji } si el sticker trae sonido. */
export function getStickerSound(stickerMessage) {
  return stickerMessage?.[SOUND] ?? null;
}

export async function downloadStickerAudio(waMessage, sound, sock, logger) {
  const data = await downloadMediaMessage(
    { key: waMessage.key, message: { audioMessage: sound.audio } },
    "buffer",
    {},
    { logger, reuploadRequest: sock.updateMediaMessage },
  );
  return Buffer.isBuffer(data) ? data : Buffer.from(data);
}

export async function saveStickerAudio(dir, waMessage, audio) {
  await mkdir(dir, { recursive: true });
  const file = join(dir, `${waMessage.key.id ?? Date.now()}-audio.ogg`);
  await writeFile(file, audio);
  return file;
}
