/**
 * Lector mínimo del wire format de protobuf, para leer campos que el .proto
 * de Baileys todavía no conoce (los descarta al decodificar).
 */

export function readVarint(buf, pos) {
  let result = 0n;
  let shift = 0n;
  while (true) {
    if (pos >= buf.length) throw new Error("varint truncado");
    const byte = buf[pos++];
    result |= BigInt(byte & 0x7f) << shift;
    if (!(byte & 0x80)) return [result, pos];
    shift += 7n;
    if (shift > 70n) throw new Error("varint demasiado largo");
  }
}

/** Lista plana de campos { num, wire, value }. Lanza si el buffer no es válido. */
export function parseFields(buf) {
  const fields = [];
  let pos = 0;
  while (pos < buf.length) {
    let key;
    [key, pos] = readVarint(buf, pos);
    const num = Number(key >> 3n);
    const wire = Number(key & 7n);
    if (num === 0) throw new Error("campo 0");
    if (wire === 0) {
      let v;
      [v, pos] = readVarint(buf, pos);
      fields.push({ num, wire, value: v });
    } else if (wire === 1) {
      if (pos + 8 > buf.length) throw new Error("fixed64 truncado");
      fields.push({ num, wire, value: buf.subarray(pos, pos + 8) });
      pos += 8;
    } else if (wire === 2) {
      let len;
      [len, pos] = readVarint(buf, pos);
      const end = pos + Number(len);
      if (end > buf.length) throw new Error("bytes truncados");
      fields.push({ num, wire, value: buf.subarray(pos, end) });
      pos = end;
    } else if (wire === 5) {
      if (pos + 4 > buf.length) throw new Error("fixed32 truncado");
      fields.push({ num, wire, value: buf.subarray(pos, pos + 4) });
      pos += 4;
    } else {
      throw new Error(`wire type ${wire} no soportado`);
    }
  }
  return fields;
}

export function tryParse(buf) {
  if (!buf?.length) return null;
  try {
    return parseFields(buf);
  } catch {
    return null;
  }
}

/** Último valor length-delimited del campo `num` (protobuf: gana el último). */
export function bytesField(fields, num) {
  let found = null;
  for (const f of fields ?? []) if (f.num === num && f.wire === 2) found = f.value;
  return found;
}

/* ---------- Escritura ---------- */

export function encodeVarint(n) {
  let v = BigInt(n);
  const out = [];
  while (v > 0x7fn) {
    out.push(Number(v & 0x7fn) | 0x80);
    v >>= 7n;
  }
  out.push(Number(v));
  return Buffer.from(out);
}

/** Campo length-delimited (wire type 2) completo: tag + largo + bytes. */
export function lenField(num, bytes) {
  return Buffer.concat([encodeVarint((num << 3) | 2), encodeVarint(bytes.length), Buffer.from(bytes)]);
}

/** Campo varint (wire type 0) completo. */
export function varintField(num, value) {
  return Buffer.concat([encodeVarint(num << 3), encodeVarint(value)]);
}
