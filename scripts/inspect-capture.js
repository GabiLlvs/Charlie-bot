#!/usr/bin/env node
/**
 * Muestra la estructura cruda (campo por campo) de un mensaje capturado con
 * STICKER_CAPTURE=1, marcando los campos que el .proto de Baileys no conoce.
 *
 * Uso: node scripts/inspect-capture.js data/sticker-captures/<archivo>.bin
 */
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, join } from "node:path";
import { parseFields, tryParse } from "../src/proto-wire.js";

const require = createRequire(import.meta.url);
const PROTO_PATH = join(
  dirname(require.resolve("@whiskeysockets/baileys/package.json")),
  "WAProto",
  "WAProto.proto",
);

/* ---------- Esquema: nombres de campos sacados de WAProto.proto ---------- */

function parseSchema(text) {
  const messages = new Map(); // "Message.StickerMessage" → Map<num, {name, type}>
  const stack = [];
  for (const line of text.split("\n")) {
    const open = line.match(/^\s*(message|enum|oneof)\s+(\w+)\s*\{/);
    if (open) {
      const [, kind, name] = open;
      if (kind === "message") {
        const full = [...stack.filter((s) => s.kind === "message").map((s) => s.name), name].join(".");
        messages.set(full, new Map());
        stack.push({ kind, name, full });
      } else {
        stack.push({ kind, name });
      }
      continue;
    }
    if (/^\s*\}/.test(line)) {
      stack.pop();
      continue;
    }
    const field = line.match(/^\s*(?:optional|repeated|required)?\s*([\w.]+)\s+(\w+)\s*=\s*(\d+)\s*[;[]/);
    const owner = [...stack].reverse().find((s) => s.kind === "message");
    if (field && owner) {
      messages.get(owner.full).set(Number(field[3]), { name: field[2], type: field[1] });
    }
  }
  return messages;
}

function resolveType(messages, scope, type) {
  // Busca el tipo desde el scope más interno hacia afuera, como protobuf.
  const parts = scope.split(".");
  for (let i = parts.length; i >= 0; i--) {
    const candidate = [...parts.slice(0, i), type].join(".");
    if (messages.has(candidate)) return candidate;
  }
  return null;
}

function preview(buf) {
  const text = buf.toString("utf8");
  if (/^[\x20-\x7e -￿\n\r\t]*$/.test(text) && !text.includes("�")) {
    return JSON.stringify(text.length > 120 ? `${text.slice(0, 120)}…` : text);
  }
  const hex = buf.subarray(0, 32).toString("hex");
  return `<${buf.length} bytes> ${hex}${buf.length > 32 ? "…" : ""}`;
}

/* ---------- Impresión ---------- */

const unknownPaths = [];

function print(messages, fields, typeName, indent, path) {
  const schema = typeName ? messages.get(typeName) : null;
  for (const f of fields) {
    const known = schema?.get(f.num);
    const label = known ? `${known.name}` : schema ? "⚠ DESCONOCIDO" : "?";
    const fieldPath = `${path}/${known?.name ?? f.num}`;
    if (schema && !known) unknownPaths.push(fieldPath);
    const head = `${"  ".repeat(indent)}#${f.num} ${label}`;

    if (f.wire === 0) {
      console.log(`${head} = ${f.value}`);
      continue;
    }
    if (f.wire !== 2) {
      console.log(`${head} = 0x${Buffer.from(f.value).toString("hex")}`);
      continue;
    }

    const subType = known ? resolveType(messages, typeName, known.type) : null;
    const nested = known && !subType ? null : tryParse(f.value);
    // Campos conocidos de tipo string/bytes se muestran tal cual; los
    // desconocidos se intentan abrir como sub-mensaje.
    if (nested && (subType || !known)) {
      console.log(`${head} {${subType ? ` (${subType})` : ""}`);
      print(messages, nested, subType, indent + 1, fieldPath);
      console.log(`${"  ".repeat(indent)}}`);
    } else {
      console.log(`${head} = ${preview(Buffer.from(f.value))}`);
    }
  }
}

const file = process.argv[2];
if (!file) {
  console.error("Uso: node scripts/inspect-capture.js <captura.bin>");
  process.exit(1);
}

const messages = parseSchema(readFileSync(PROTO_PATH, "utf8"));
const raw = readFileSync(file);
console.log(`${file} — ${raw.length} bytes\n`);
print(messages, parseFields(raw), "Message", 0, "Message");

console.log(
  unknownPaths.length
    ? `\nCampos que Baileys no conoce:\n${unknownPaths.map((p) => `  - ${p}`).join("\n")}`
    : "\nNo hay campos desconocidos: todo lo que vino lo entiende Baileys.",
);
