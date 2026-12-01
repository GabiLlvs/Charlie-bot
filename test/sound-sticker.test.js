import assert from "node:assert/strict";
import { test } from "node:test";
import { proto } from "@whiskeysockets/baileys";
import {
  decodeWithSoundSticker,
  findSoundSticker,
  getStickerSound,
} from "../src/sound-sticker.js";
import { getIncomingMedia } from "../src/whatsapp/message-utils.js";

const decode = (buf) => proto.Message.decode(buf);

function varint(n) {
  const out = [];
  while (n > 0x7f) {
    out.push((n & 0x7f) | 0x80);
    n >>>= 7;
  }
  out.push(n);
  return Buffer.from(out);
}

/** Campo length-delimited (wire type 2). */
const field = (num, bytes) =>
  Buffer.concat([varint((num << 3) | 2), varint(bytes.length), Buffer.from(bytes)]);

const audio = proto.Message.AudioMessage.encode({
  url: "https://mmg.whatsapp.net/x",
  mimetype: "audio/ogg; codecs=opus",
  seconds: 3,
  directPath: "/v/t62/x",
}).finish();

function soundStickerMessage({ withAudio = true } = {}) {
  const sticker = Buffer.concat([
    proto.Message.StickerMessage.encode({ mimetype: "image/webp", width: 512, height: 512 }).finish(),
    field(25, Buffer.from("🎵")),
    ...(withAudio ? [field(26, audio)] : []),
  ]);
  const inner = Buffer.concat([
    field(26, sticker),
    proto.Message.encode({ messageContextInfo: { messageSecret: Buffer.from("s") } }).finish(),
  ]);
  return field(134, field(1, inner));
}

test("sin el campo 134, Baileys pierde el sticker con sonido", () => {
  const msg = decode(soundStickerMessage());
  assert.equal(msg.stickerMessage, null);
});

test("recupera el sticker, el audio y el emoji del campo 134", () => {
  const msg = decodeWithSoundSticker(soundStickerMessage(), decode);
  assert.equal(msg.stickerMessage.mimetype, "image/webp");
  assert.equal(msg.messageContextInfo.messageSecret.toString(), "s");

  const sound = getStickerSound(msg.stickerMessage);
  assert.equal(sound.emoji, "🎵");
  assert.equal(sound.audio.mimetype, "audio/ogg; codecs=opus");
  assert.equal(sound.audio.seconds, 3);
  assert.equal(sound.audio.directPath, "/v/t62/x");
});

test("el audio sobrevive a la copia que hace Baileys y llega a getIncomingMedia", () => {
  const decoded = decodeWithSoundSticker(soundStickerMessage(), decode);
  const message = Object.assign({}, decoded);
  const media = getIncomingMedia({ key: { id: "1", remoteJid: "x" }, message });
  assert.equal(media.mimetype, "image/webp");
  assert.equal(media.sound.audio.seconds, 3);
});

test("sticker en el envoltorio pero sin audio: queda como sticker común", () => {
  const msg = decodeWithSoundSticker(soundStickerMessage({ withAudio: false }), decode);
  assert.equal(msg.stickerMessage.width, 512);
  assert.equal(getStickerSound(msg.stickerMessage), null);
});

test("también lo recupera dentro de deviceSentMessage (enviado desde el celular del bot)", () => {
  const raw = field(31, field(2, soundStickerMessage()));
  const msg = decodeWithSoundSticker(raw, decode);
  const sent = msg.deviceSentMessage.message;
  assert.equal(getStickerSound(sent.stickerMessage).audio.seconds, 3);
});

test("mensajes normales y basura no cambian ni rompen la decodificación", () => {
  const normal = proto.Message.encode({ conversation: "hola" }).finish();
  assert.equal(decodeWithSoundSticker(normal, decode).conversation, "hola");
  assert.equal(findSoundSticker(Buffer.from([0xff, 0xff, 0xff])), null);
  assert.equal(findSoundSticker(field(134, Buffer.from([0x0a, 0x50]))), null);
});

/* ---------- Envío ---------- */

import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import ffmpegPath from "ffmpeg-static";
import { SOUND, encodeWithSoundSticker, installSoundStickers } from "../src/sound-sticker.js";
import { extractStickerAudio } from "../src/sticker.js";
import { parseFields } from "../src/proto-wire.js";

const encode = (m, w) => proto.Message.encode(m, w);

function outgoingSticker() {
  const stickerMessage = proto.Message.StickerMessage.fromObject({
    mimetype: "image/webp", width: 512, height: 512, isAnimated: true,
  });
  stickerMessage[SOUND] = {
    audio: proto.Message.AudioMessage.fromObject({
      mimetype: "audio/ogg; codecs=opus", seconds: 4, mediaKey: Buffer.alloc(32, 7),
    }),
    emoji: null,
  };
  return { stickerMessage, messageContextInfo: { messageSecret: Buffer.alloc(32, 1) } };
}

test("envío: el sticker va dentro de #134 y messageContextInfo queda afuera, como el cliente oficial", () => {
  const raw = Buffer.from(encodeWithSoundSticker(outgoingSticker(), undefined, encode).finish());
  const top = parseFields(raw).map((f) => f.num);
  assert.deepEqual(top.sort((a, b) => a - b), [35, 134]);

  const found = findSoundSticker(raw);
  const audioFields = parseFields(found.audio);
  const ctx = parseFields(audioFields.find((f) => f.num === 17).value);
  const f74 = parseFields(ctx.find((f) => f.num === 74).value);
  assert.equal(f74.find((f) => f.num === 1).value, 1n);
  assert.deepEqual(Buffer.from(f74.find((f) => f.num === 2).value), Buffer.alloc(32, 7));
});

test("envío: lo que codificamos se vuelve a leer con audio (ida y vuelta)", () => {
  const raw = encodeWithSoundSticker(outgoingSticker(), undefined, encode).finish();
  const back = decodeWithSoundSticker(raw, decode);
  assert.equal(back.stickerMessage.isAnimated, true);
  assert.equal(getStickerSound(back.stickerMessage).audio.seconds, 4);
});

test("envío: con el parche instalado también funciona anidado en deviceSentMessage", () => {
  installSoundStickers();
  const raw = proto.Message.encode({
    deviceSentMessage: { destinationJid: "x@s.whatsapp.net", message: outgoingSticker() },
  }).finish();
  const back = proto.Message.decode(raw);
  assert.equal(getStickerSound(back.deviceSentMessage.message.stickerMessage).audio.seconds, 4);
  // Mensajes normales no cambian.
  const plain = proto.Message.encode({ conversation: "hola" }).finish();
  assert.equal(proto.Message.decode(plain).conversation, "hola");
});

function makeVideo(t, withAudio) {
  const bin = process.env.FFMPEG_BIN || ffmpegPath;
  const dir = mkdtempSync(join(tmpdir(), "charlie-test-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const out = join(dir, "v.mp4");
  const args = ["-f", "lavfi", "-i", "testsrc=size=128x128:rate=10:duration=7"];
  if (withAudio) args.push("-f", "lavfi", "-i", "sine=frequency=440:duration=7", "-c:a", "aac");
  args.push("-c:v", "libx264", "-pix_fmt", "yuv420p", "-shortest", "-y", out);
  const r = spawnSync(bin, args);
  assert.equal(r.status, 0, String(r.stderr));
  return readFileSync(out);
}

test("extrae el audio de un video como ogg/opus de hasta 5 s", async (t) => {
  const result = await extractStickerAudio(makeVideo(t, true), "video/mp4");
  assert.equal(result.audio.subarray(0, 4).toString(), "OggS");
  assert.ok(result.audio.includes(Buffer.from("OpusHead")));
  assert.equal(result.seconds, 5);
});

test("video sin audio (como los GIF de WhatsApp): no hay sticker con sonido", async (t) => {
  assert.equal(await extractStickerAudio(makeVideo(t, false), "video/mp4"), null);
  assert.equal(await extractStickerAudio(Buffer.from("x"), "image/jpeg"), null);
});
