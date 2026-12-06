'use strict';
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const path = require('node:path');

(async () => {
  for (const name of ['index.html', 'configuracion/script.js']) {
    const source = fs.readFileSync(path.join(__dirname, '..', name), 'utf8');
    const start = source.indexOf('let jsonExportBusy = false;');
    const end = source.indexOf('function showToast', start);
    const downloads = [], notices = [], timers = [];
    let shared, resolveShare;
    const navigator = {};
    const context = vm.createContext({
      Blob, File, navigator,
      URL: { createObjectURL(blob) { downloads.push(blob); return 'blob:test'; }, revokeObjectURL() { throw Error('Revocación prematura'); } },
      document: { body: { appendChild() {} }, createElement() { return { click() {}, remove() {} }; } },
      showToast: text => notices.push(text), setTimeout: fn => timers.push(fn),
    });
    vm.runInContext(source.slice(start, end), context);
    const save = context.downloadTextFile;
    assert.equal(await save('respaldo.json', '{"historico":1}'), true);
    assert.equal(await downloads[0].text(), '{"historico":1}');
    assert.equal(timers.length, 0, 'Sin caducidad mientras se elige destino');
    navigator.canShare = ({ files }) => files[0].type === 'application/json';
    navigator.share = ({ files }) => { shared = files[0]; return new Promise(resolve => { resolveShare = resolve; }); };
    const pending = save('respaldo.json', '{"historico":2}');
    assert.equal(shared.name, 'respaldo.json');
    assert.equal(await shared.text(), '{"historico":2}');
    assert.equal(await save('duplicado.json', '{}'), false);
    resolveShare();
    assert.equal(await pending, true);
    navigator.share = async () => { throw Object.assign(Error('Cancelado'), { name: 'AbortError' }); };
    assert.equal(await save('cancelado.json', '{}'), false);
    assert.equal(downloads.length, 1, 'Cancelar no inicia descarga alternativa');
    navigator.share = async () => { throw Error('Archivo rechazado'); };
    assert.equal(await save('alternativa.json', '{}'), true);
    assert.equal(downloads.length, 2);
    navigator.canShare = () => false;
    assert.equal(await save('sin-soporte.json', '{}'), true);
    assert.equal(downloads.length, 3);
    assert.equal(notices.length, 0);
    console.log('PASS ' + name + ': JSON íntegro, compartir, cancelación, doble clic y descarga alternativa sin revocación prematura.');
  }
})().catch(error => { console.error(error); process.exitCode = 1; });
