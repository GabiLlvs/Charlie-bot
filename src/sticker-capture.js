import { mkdirSync, writeFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { proto } from "@whiskeysockets/baileys";

/**
 * Captura temporal para estudiar los stickers con audio de WhatsApp.
 *
 * Baileys decodifica cada mensaje con proto.Message.decode y descarta los
 * campos que su .proto no conoce (como el audio de un sticker con sonido).
 * Envolvemos decode para guardar los bytes crudos ANTES de que se pierdan.
 *
 * Se activa solo con STICKER_CAPTURE=1. Solo guarda mensajes que contienen un
 * sticker (o mensajes que Baileys no reconoce en absoluto), con un tope de
 * archivos para no llenar el disco con contenido de chats.
 */

export const CAPTURE_ENABLED = process.env.STICKER_CAPTURE === "1";
export const CAPTURE_DIR =
  process.env.STICKER_CAPTURE_DIR || "./data/sticker-captures";
const MAX_CAPTURES = Number(process.env.STICKER_CAPTURE_MAX || 20);

let installed = false;

function containsSticker(value, depth = 0) {
  if (!value || typeof value !== "object" || depth > 8) return false;
  if (value.stickerMessage) return true;
  return Object.values(value).some((v) => containsSticker(v, depth + 1));
}

function hasKnownContent(msg) {
  return Object.keys(msg.toJSON?.() ?? msg).length > 0;
}

/** Bytes que Baileys tiró por no conocerlos (aprox: crudo vs. re-codificado). */
function unknownBytes(raw, msg) {
  try {
    return raw.length - proto.Message.encode(msg).finish().length;
  } catch {
    return -1;
  }
}

function countCaptures() {
  try {
    return readdirSync(CAPTURE_DIR).filter((f) => f.endsWith(".bin")).length;
  } catch {
    return 0;
  }
}

function save(raw, msg, lost) {
  if (countCaptures() >= MAX_CAPTURES) return;
  mkdirSync(CAPTURE_DIR, { recursive: true });
  const base = join(
    CAPTURE_DIR,
    `${new Date().toISOString().replace(/[:.]/g, "-")}-${process.hrtime.bigint() % 100000n}`,
  );
  writeFileSync(`${base}.bin`, raw);
  writeFileSync(`${base}.json`, JSON.stringify(msg.toJSON?.() ?? msg, null, 2));
  console.log(
    `[captura] Sticker guardado en ${base}.bin (${raw.length} bytes, ` +
      `${lost > 0 ? `${lost} bytes desconocidos para Baileys` : "sin campos desconocidos"}). ` +
      `Inspeccionar con: node scripts/inspect-capture.js ${base}.bin`,
  );
}

export function installStickerCapture() {
  if (!CAPTURE_ENABLED || installed) return;
  installed = true;

  const originalDecode = proto.Message.decode.bind(proto.Message);
  proto.Message.decode = function decodeWithCapture(reader, length) {
    const msg = originalDecode(reader, length);
    // Solo nos interesan buffers completos (las llamadas internas anidadas
    // pasan un Reader, no un Uint8Array).
    if (reader instanceof Uint8Array && length === undefined) {
      try {
        const raw = Buffer.from(reader);
        const lost = unknownBytes(raw, msg);
        const sticker = containsSticker(msg.toJSON?.() ?? msg);
        const unrecognized = !hasKnownContent(msg) && lost > 0;
        if (sticker || unrecognized) save(raw, msg, lost);
      } catch (err) {
        console.log(`[captura] No pude guardar el mensaje: ${err.message}`);
      }
    }
    return msg;
  };

  console.log(
    `[captura] Captura de stickers ACTIVA → ${CAPTURE_DIR} (máx. ${MAX_CAPTURES} archivos).`,
  );
}
