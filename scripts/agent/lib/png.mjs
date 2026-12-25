// A small PNG reader and writer with no dependencies, enough for screenshots:
// 8- and 16-bit greyscale, RGB and RGBA, palettes of any depth, no interlace.
// Everything is decoded to 8-bit RGBA.

import zlib from "node:zlib";

const signature = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
const channelsByColorType = { 0: 1, 2: 3, 3: 1, 4: 2, 6: 4 };
const colorTypeNames = {
  0: "grey",
  2: "rgb",
  3: "palette",
  4: "grey+alpha",
  6: "rgba",
};

/** An error whose message is meant for the person running the tool. */
export class ImageError extends Error {}

const crcTable = (() => {
  const table = new Uint32Array(256);
  for (let index = 0; index < 256; index += 1) {
    let value = index;
    for (let bit = 0; bit < 8; bit += 1) {
      value = value & 1 ? 0xedb88320 ^ (value >>> 1) : value >>> 1;
    }
    table[index] = value >>> 0;
  }
  return table;
})();

function crc32(buffer) {
  let crc = 0xffffffff;
  for (const byte of buffer) crc = crcTable[(crc ^ byte) & 0xff] ^ (crc >>> 8);
  return (crc ^ 0xffffffff) >>> 0;
}

function paeth(left, up, upLeft) {
  const estimate = left + up - upLeft;
  const distanceLeft = Math.abs(estimate - left);
  const distanceUp = Math.abs(estimate - up);
  const distanceUpLeft = Math.abs(estimate - upLeft);
  if (distanceLeft <= distanceUp && distanceLeft <= distanceUpLeft) return left;
  return distanceUp <= distanceUpLeft ? up : upLeft;
}

function describeOtherFormat(buffer) {
  if (buffer[0] === 0xff && buffer[1] === 0xd8) return "a JPEG";
  if (buffer.subarray(0, 4).toString("latin1") === "RIFF") return "a WebP";
  if (buffer.subarray(0, 3).toString("latin1") === "GIF") return "a GIF";
  return "not a PNG";
}

/** Decodes a PNG file's bytes to `{ width, height, data }` with RGBA data. */
export function decodePng(buffer) {
  if (buffer.length < 8 || !buffer.subarray(0, 8).equals(signature)) {
    throw new ImageError(
      `the file is ${describeOtherFormat(buffer)}; this tool reads PNG only. ` +
        "Convert it first: `sips -s format png <in> --out <out.png>` on macOS, or `ffmpeg -i <in> <out.png>`.",
    );
  }
  let header = null;
  let palette = null;
  let transparency = null;
  const dataParts = [];
  for (let offset = 8; offset + 8 <= buffer.length; ) {
    const length = buffer.readUInt32BE(offset);
    const type = buffer.subarray(offset + 4, offset + 8).toString("latin1");
    const body = buffer.subarray(offset + 8, offset + 8 + length);
    if (type === "IHDR") {
      header = {
        width: body.readUInt32BE(0),
        height: body.readUInt32BE(4),
        bitDepth: body[8],
        colorType: body[9],
        interlace: body[12],
      };
    } else if (type === "PLTE") palette = body;
    else if (type === "tRNS") transparency = body;
    else if (type === "IDAT") dataParts.push(body);
    else if (type === "IEND") break;
    offset += 12 + length;
  }
  if (!header || dataParts.length === 0) {
    throw new ImageError("the PNG is incomplete (no header or no image data).");
  }
  const { width, height, bitDepth, colorType, interlace } = header;
  const channels = channelsByColorType[colorType];
  const depthSupported =
    colorType === 3
      ? [1, 2, 4, 8].includes(bitDepth)
      : [8, 16].includes(bitDepth);
  if (!channels || !depthSupported || interlace !== 0) {
    throw new ImageError(
      `this PNG variant is not supported (colour type ${colorType}, ${bitDepth}-bit${interlace ? ", interlaced" : ""}). ` +
        "Re-save it as a plain 8-bit PNG: `sips -s format png <in> --out <out.png>` or `ffmpeg -i <in> -pix_fmt rgba <out.png>`.",
    );
  }

  const raw = zlib.inflateSync(Buffer.concat(dataParts));
  const bytesPerPixel = Math.max(1, (channels * bitDepth) / 8);
  const rowBytes = Math.ceil((width * channels * bitDepth) / 8);
  if (raw.length < (rowBytes + 1) * height) {
    throw new ImageError("the PNG image data is shorter than its size says.");
  }
  const pixels = Buffer.alloc(rowBytes * height);
  for (let y = 0; y < height; y += 1) {
    const filter = raw[y * (rowBytes + 1)];
    const source = y * (rowBytes + 1) + 1;
    const target = y * rowBytes;
    for (let x = 0; x < rowBytes; x += 1) {
      const left = x >= bytesPerPixel ? pixels[target + x - bytesPerPixel] : 0;
      const up = y > 0 ? pixels[target - rowBytes + x] : 0;
      const upLeft =
        y > 0 && x >= bytesPerPixel
          ? pixels[target - rowBytes + x - bytesPerPixel]
          : 0;
      const predicted =
        filter === 1
          ? left
          : filter === 2
            ? up
            : filter === 3
              ? (left + up) >> 1
              : filter === 4
                ? paeth(left, up, upLeft)
                : 0;
      pixels[target + x] = (raw[source + x] + predicted) & 0xff;
    }
  }

  const data = new Uint8Array(width * height * 4);
  const step = bitDepth === 16 ? 2 : 1;
  for (let y = 0; y < height; y += 1) {
    for (let x = 0; x < width; x += 1) {
      const out = (y * width + x) * 4;
      if (colorType === 3) {
        const bitOffset = x * bitDepth;
        const byte = pixels[y * rowBytes + (bitOffset >> 3)];
        const index =
          (byte >> (8 - bitDepth - (bitOffset & 7))) & ((1 << bitDepth) - 1);
        data[out] = palette[index * 3];
        data[out + 1] = palette[index * 3 + 1];
        data[out + 2] = palette[index * 3 + 2];
        data[out + 3] =
          transparency && index < transparency.length
            ? transparency[index]
            : 255;
        continue;
      }
      const at = y * rowBytes + x * channels * step;
      const sample = (channel) => pixels[at + channel * step];
      if (colorType === 0 || colorType === 4) {
        data[out] = data[out + 1] = data[out + 2] = sample(0);
        data[out + 3] = colorType === 4 ? sample(1) : 255;
      } else {
        data[out] = sample(0);
        data[out + 1] = sample(1);
        data[out + 2] = sample(2);
        data[out + 3] = colorType === 6 ? sample(3) : 255;
      }
    }
  }
  return {
    width,
    height,
    data,
    format: `${colorTypeNames[colorType]} ${bitDepth}-bit`,
  };
}

function chunk(type, body) {
  const typed = Buffer.concat([Buffer.from(type, "latin1"), body]);
  const head = Buffer.alloc(4);
  head.writeUInt32BE(body.length);
  const tail = Buffer.alloc(4);
  tail.writeUInt32BE(crc32(typed));
  return Buffer.concat([head, typed, tail]);
}

/** Encodes `{ width, height, data }` (RGBA) as an 8-bit RGBA PNG. */
export function encodePng({ width, height, data }) {
  const header = Buffer.alloc(13);
  header.writeUInt32BE(width, 0);
  header.writeUInt32BE(height, 4);
  header[8] = 8;
  header[9] = 6;
  const rowBytes = width * 4;
  const raw = Buffer.alloc((rowBytes + 1) * height);
  for (let y = 0; y < height; y += 1) {
    raw.set(
      data.subarray(y * rowBytes, (y + 1) * rowBytes),
      y * (rowBytes + 1) + 1,
    );
  }
  return Buffer.concat([
    signature,
    chunk("IHDR", header),
    chunk("IDAT", zlib.deflateSync(raw)),
    chunk("IEND", Buffer.alloc(0)),
  ]);
}
