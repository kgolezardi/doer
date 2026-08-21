const fs = require('node:fs');
const path = require('node:path');
const { app, BrowserWindow } = require('electron');

const [, , inputPath, outputPath] = process.argv;

if (!inputPath || !outputPath) {
  throw new Error('Usage: electron scripts/rasterize-svg.cjs input.svg output.png');
}

app.whenReady().then(async () => {
  const svg = fs.readFileSync(path.resolve(inputPath), 'utf8');
  const window = new BrowserWindow({
    width: 1024,
    height: 1024,
    useContentSize: true,
    show: false,
    frame: false,
    transparent: true,
    backgroundColor: '#00000000',
    webPreferences: { offscreen: true },
  });
  const html = `<!doctype html><style>html,body{width:100%;height:100%;margin:0;background:transparent}svg{display:block;width:100%;height:100%}</style>${svg}`;

  await window.loadURL(`data:text/html;charset=utf-8,${encodeURIComponent(html)}`);
  const image = await window.webContents.capturePage();
  fs.writeFileSync(path.resolve(outputPath), image.toPNG());
  window.destroy();
  app.quit();
}).catch((error) => {
  console.error(error);
  app.exit(1);
});
