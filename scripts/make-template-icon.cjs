const fs = require('node:fs');
const UPNG = require('../node_modules/png2icons/lib/UPNG.js');

const [, , inputPath, outputPath] = process.argv;
if (!inputPath || !outputPath) {
  throw new Error('Usage: node scripts/make-template-icon.cjs input.png output.png');
}

const input = fs.readFileSync(inputPath);
const image = UPNG.decode(input.buffer.slice(input.byteOffset, input.byteOffset + input.byteLength));
const source = new Uint8Array(UPNG.toRGBA8(image)[0]);
const template = new Uint8Array(source.length);

for (let offset = 0; offset < source.length; offset += 4) {
  const luminance = Math.round(source[offset] * 0.2126 + source[offset + 1] * 0.7152 + source[offset + 2] * 0.0722);
  template[offset] = 0;
  template[offset + 1] = 0;
  template[offset + 2] = 0;
  template[offset + 3] = Math.round(source[offset + 3] * (255 - luminance) / 255);
}

fs.writeFileSync(outputPath, Buffer.from(UPNG.encode([template.buffer], image.width, image.height, 0, [], true)));
