const fs = require('node:fs');
const UPNG = require('../node_modules/png2icons/lib/UPNG.js');

const [, , inputPath, outputPath, outputSizeText, scaleText] = process.argv;
if (!inputPath || !outputPath || !outputSizeText || !scaleText) {
  throw new Error('Usage: node scripts/scale-template-icon.cjs input.png output.png outputSize scale');
}

const input = fs.readFileSync(inputPath);
const image = UPNG.decode(input.buffer.slice(input.byteOffset, input.byteOffset + input.byteLength));
const source = new Uint8Array(UPNG.toRGBA8(image)[0]);
const outputSize = Number(outputSizeText);
const scale = Number(scaleText);
const output = new Uint8Array(outputSize * outputSize * 4);

const alphaAt = (x, y) => {
  if (x < 0 || y < 0 || x >= image.width || y >= image.height) return 0;
  return source[(y * image.width + x) * 4 + 3];
};

for (let y = 0; y < outputSize; y += 1) {
  for (let x = 0; x < outputSize; x += 1) {
    const sourceX = ((x + 0.5) / outputSize * image.width - image.width / 2) / scale + image.width / 2 - 0.5;
    const sourceY = ((y + 0.5) / outputSize * image.height - image.height / 2) / scale + image.height / 2 - 0.5;
    const left = Math.floor(sourceX);
    const top = Math.floor(sourceY);
    const xBlend = sourceX - left;
    const yBlend = sourceY - top;
    const alpha = alphaAt(left, top) * (1 - xBlend) * (1 - yBlend)
      + alphaAt(left + 1, top) * xBlend * (1 - yBlend)
      + alphaAt(left, top + 1) * (1 - xBlend) * yBlend
      + alphaAt(left + 1, top + 1) * xBlend * yBlend;
    const offset = (y * outputSize + x) * 4;
    output[offset] = 0;
    output[offset + 1] = 0;
    output[offset + 2] = 0;
    output[offset + 3] = Math.round(alpha);
  }
}

fs.writeFileSync(outputPath, Buffer.from(UPNG.encode([output.buffer], outputSize, outputSize, 0, [], true)));
