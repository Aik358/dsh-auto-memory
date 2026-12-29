const fs = require('node:fs'),
  path = require('node:path');
for (const [folder, name] of [
  ['.', 'F-board'],
  ['workbench', 'F-workbench'],
]) {
  const read = (f) => fs.readFileSync(path.join(__dirname, folder, f), 'utf8').replace(/\r\n/g, '\n');
  const html = read('index.html').replace(
    /<script src="(\w+\.js)"><\/script>/g,
    (_, file) => '<script>' + read(file) + '</script>',
  );
  const file = path.join(__dirname, name + '.html');
  if (process.argv.includes('--check'))
    require('node:assert/strict').equal(readOutput(file) === html, true, name + ' needs rebuilding');
  else fs.writeFileSync(file, html);
}
function readOutput(file) {
  return fs.readFileSync(file, 'utf8').replace(/\r\n/g, '\n');
}
