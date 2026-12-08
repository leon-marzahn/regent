const TAR_BLOCK = 512;

function writeOctal(buf, value, offset, length) {
  const str = value.toString(8).padStart(length - 1, "0");
  buf.write(str, offset, length - 1, "ascii");
  buf[offset + length - 1] = 0;
}

function isZeroBlock(buf, offset) {
  for (let i = 0; i < TAR_BLOCK; i++) {
    if (buf[offset + i] !== 0) return false;
  }
  return true;
}

function verifyTarChecksum(buf, offset) {
  const raw = buf
    .subarray(offset + 148, offset + 156)
    .toString("ascii")
    .replace(/\0.*$/, "")
    .trim();
  if (!/^[0-7]+$/.test(raw)) return false;
  const expected = parseInt(raw, 8);
  let sum = 0;
  for (let i = 0; i < TAR_BLOCK; i++) {
    sum += i >= 148 && i < 156 ? 0x20 : buf[offset + i];
  }
  return sum === expected;
}

export function packTar(entries) {
  const chunks = [];
  const mtime = Math.floor(Date.now() / 1000);
  for (const { name, data, typeflag = 0x30 } of entries) {
    const header = Buffer.alloc(TAR_BLOCK);
    header.write(name, 0, Math.min(name.length, 100), "ascii");
    writeOctal(header, 0o600, 100, 8);
    writeOctal(header, 0, 108, 8);
    writeOctal(header, 0, 116, 8);
    writeOctal(header, data.length, 124, 12);
    writeOctal(header, mtime, 136, 12);
    header.fill(0x20, 148, 156);
    header[156] = typeflag;
    header.write("ustar\0", 257, 6, "ascii");
    header.write("00", 263, 2, "ascii");
    let sum = 0;
    for (let i = 0; i < TAR_BLOCK; i++) sum += header[i];
    header.write(sum.toString(8).padStart(6, "0"), 148, 6, "ascii");
    header[154] = 0;
    header[155] = 0x20;
    chunks.push(header, data);
    const rem = data.length % TAR_BLOCK;
    if (rem) chunks.push(Buffer.alloc(TAR_BLOCK - rem));
  }
  chunks.push(Buffer.alloc(TAR_BLOCK * 2));
  return Buffer.concat(chunks);
}

export function unpackTar(buf, { allowedEntries } = {}) {
  if (buf.length < TAR_BLOCK * 2 || buf.length % TAR_BLOCK !== 0) {
    throw new Error("Invalid or corrupt tar buffer");
  }
  const entries = new Map();
  let offset = 0;
  while (offset < buf.length) {
    if (isZeroBlock(buf, offset)) {
      for (let i = offset; i < buf.length; i++) {
        if (buf[i] !== 0) throw new Error("Trailing non-zero bytes in tar archive");
      }
      break;
    }
    if (!verifyTarChecksum(buf, offset)) {
      throw new Error("Invalid tar header checksum");
    }
    const name = buf
      .subarray(offset, offset + 100)
      .toString("ascii")
      .replace(/\0.*$/, "");
    const typeflag = buf[offset + 156];
    const sizeRaw = buf
      .subarray(offset + 124, offset + 136)
      .toString("ascii")
      .replace(/\0.*$/, "")
      .trim();
    if (
      (allowedEntries && !allowedEntries.has(name)) ||
      entries.has(name) ||
      (typeflag !== 0x30 && typeflag !== 0) ||
      !/^[0-7]+$/.test(sizeRaw)
    ) {
      throw new Error("Unrecognized tar entry");
    }
    const size = parseInt(sizeRaw, 8);
    const dataStart = offset + TAR_BLOCK;
    if (!Number.isSafeInteger(size) || size < 0 || dataStart + size > buf.length) {
      throw new Error("Truncated tar entry");
    }
    entries.set(name, Buffer.from(buf.subarray(dataStart, dataStart + size)));
    offset = dataStart + Math.ceil(size / TAR_BLOCK) * TAR_BLOCK;
  }
  return entries;
}
