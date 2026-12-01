import { startBot, stopBot } from "./whatsapp/bot.js";
import { installStickerCapture } from "./sticker-capture.js";
import { installSoundStickers } from "./sound-sticker.js";

// Primero los stickers con sonido: la captura los envuelve y sigue viendo los bytes crudos.
installSoundStickers();
installStickerCapture();

for (const signal of ["SIGTERM", "SIGINT"]) {
  process.once(signal, () => {
    stopBot().then(() => process.exit(0)).catch((err) => {
      console.error(err);
      process.exit(1);
    });
  });
}

startBot().catch((err) => {
  console.error(err);
  process.exit(1);
});
