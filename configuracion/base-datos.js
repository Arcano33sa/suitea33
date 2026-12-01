/*
  Suite A33 — Configuración > Base de datos (Etapa 4 del refactor SQLite).
  Descarga una copia SQLite de la base del servidor (GET /api/db/download).
  Usa fetch para poder mostrar errores en pantalla en vez de descargar un JSON de error.
*/
(function(){
  'use strict';

  var cuenta = window.A33Cuenta;
  var btn = document.getElementById('cfg-database-download');
  var status = document.getElementById('cfg-database-status');
  if (!cuenta || !btn || !status) return;

  var busy = false;

  function setStatus(text, kind){
    status.textContent = text || '';
    if (kind) status.setAttribute('data-kind', kind); else status.removeAttribute('data-kind');
  }

  function fileNameFrom(res){
    var header = res.headers.get('Content-Disposition') || '';
    var m = /filename="([^"]+)"/.exec(header);
    return m ? m[1] : 'suite-a33.db';
  }

  function formatBytes(n){
    if (n < 1024) return n + ' B';
    if (n < 1024 * 1024) return (n / 1024).toFixed(1) + ' KB';
    return (n / (1024 * 1024)).toFixed(2) + ' MB';
  }

  function download(){
    if (busy) return;
    busy = true;
    btn.disabled = true;
    btn.textContent = 'Preparando copia...';
    setStatus('Generando la copia en el servidor...', 'info');

    window.fetch('/api/db/download', { credentials: 'same-origin', cache: 'no-store' }).then(function(res){
      if (res.status === 401){ cuenta.irAEntrar(); return null; }
      if (!res.ok){
        return res.json().catch(function(){ return {}; }).then(function(data){
          throw new Error(data && data.message ? data.message : 'El servidor respondió con un error (' + res.status + ').');
        });
      }
      var name = fileNameFrom(res);
      return res.blob().then(function(blob){
        var url = URL.createObjectURL(blob);
        var a = document.createElement('a');
        a.href = url;
        a.download = name;
        document.body.appendChild(a);
        a.click();
        a.remove();
        setTimeout(function(){ URL.revokeObjectURL(url); }, 10000);
        setStatus('Copia descargada: ' + name + ' (' + formatBytes(blob.size) + ').', 'ok');
      });
    }, function(){
      throw new Error('No se pudo conectar con el servidor. Revisa la conexión e intenta de nuevo.');
    }).catch(function(error){
      setStatus(error && error.message ? error.message : 'No se pudo descargar la copia.', 'error');
    }).then(function(){
      busy = false;
      btn.disabled = false;
      btn.textContent = 'Descargar SQLite';
    });
  }

  btn.addEventListener('click', download);

  // ---------- Etapa 5: subir los datos locales de este dispositivo ----------
  // Lee el respaldo completo (A33BackupContract, solo lectura), lo envía por partes con
  // huella SHA-256 y el servidor lo guarda aparte. No modifica nada en este navegador.
  var up = {
    tab: document.getElementById('cfg-tab-database'),
    device: document.getElementById('cfg-upload-device'),
    start: document.getElementById('cfg-upload-start'),
    status: document.getElementById('cfg-upload-status'),
    list: document.getElementById('cfg-upload-list')
  };
  if (!up.start || !up.status || !up.list || !up.device) return;

  var CHUNK_CHARS = 700000; // < 4,5 MB por petición aun con escapes JSON y UTF-8
  var uploading = false;

  (function injectStyles(){
    var style = document.createElement('style');
    style.textContent = [
      '.cfg-upload-list{list-style:none;margin:0;padding:0;display:grid;gap:.6rem;}',
      '.cfg-upload-item{display:flex;flex-wrap:wrap;align-items:center;gap:.4rem 1rem;padding:.7rem .9rem;border-radius:14px;',
      'border:1px solid var(--a33-border-soft,rgba(255,255,255,.1));background:var(--a33-surface-2,#161616);}',
      '.cfg-upload-main{flex:1 1 16rem;min-width:0;}',
      '.cfg-upload-main strong{display:block;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;}',
      '.cfg-upload-main small{display:block;color:var(--a33-muted,#bbb);}',
      '.cfg-upload-state{font-size:.75rem;border-radius:999px;padding:.15rem .6rem;border:1px solid currentColor;}',
      '.cfg-upload-item[data-status="completo"] .cfg-upload-state{color:#7fc98f;}',
      '.cfg-upload-item[data-status="rechazado"] .cfg-upload-state{color:#e88;}',
      '.cfg-upload-item[data-status="recibiendo"] .cfg-upload-state{color:var(--a33-gold,#ddbf64);}',
      '.cfg-upload-item a{color:var(--a33-gold,#ddbf64);font-size:.85rem;}'
    ].join('');
    document.head.appendChild(style);
  })();

  function setUp(text, kind){
    up.status.textContent = text || '';
    if (kind) up.status.setAttribute('data-kind', kind); else up.status.removeAttribute('data-kind');
  }

  function fmtDate(iso){
    var d = new Date(iso);
    if (isNaN(d.getTime())) return String(iso || '');
    var p = function(n){ return String(n).padStart(2, '0'); };
    return p(d.getDate()) + '/' + p(d.getMonth() + 1) + '/' + d.getFullYear() + ' ' + p(d.getHours()) + ':' + p(d.getMinutes());
  }

  var STATUS_LABEL = { completo: 'Completa', rechazado: 'Rechazada', recibiendo: 'Incompleta' };

  function renderList(uploads){
    up.list.textContent = '';
    if (!uploads.length){
      var empty = document.createElement('li');
      empty.className = 'cfg-form-hint';
      empty.textContent = 'Todavía no se ha subido ningún dispositivo.';
      up.list.appendChild(empty);
      return;
    }
    uploads.forEach(function(u){
      var li = document.createElement('li');
      li.className = 'cfg-upload-item';
      li.setAttribute('data-status', u.status);
      li.setAttribute('data-upload-id', String(u.id));
      var main = document.createElement('div');
      main.className = 'cfg-upload-main';
      var title = document.createElement('strong');
      title.textContent = '#' + u.id + ' · ' + u.deviceLabel;
      var meta = document.createElement('small');
      meta.textContent = fmtDate(u.createdAt) + ' · ' + (u.createdByName || 'Usuario') + ' · ' + formatBytes(u.totalBytes);
      main.appendChild(title);
      main.appendChild(meta);
      var detail = document.createElement('small');
      if (u.status === 'completo' && u.summary){
        detail.textContent = u.summary.indexedDBRecords + ' registros en ' + Object.keys(u.summary.databases || {}).length +
          ' bases locales · ' + u.summary.localStorageKeys + ' claves de configuración';
      } else if (u.status === 'rechazado'){
        detail.textContent = u.error || 'Rechazada.';
      } else {
        detail.textContent = 'Partes recibidas: ' + (u.receivedParts == null ? '?' : u.receivedParts) + ' de ' + u.totalParts + '.';
      }
      main.appendChild(detail);
      var state = document.createElement('span');
      state.className = 'cfg-upload-state';
      state.textContent = STATUS_LABEL[u.status] || u.status;
      li.appendChild(main);
      li.appendChild(state);
      if (u.status === 'completo'){
        var a = document.createElement('a');
        a.href = '/api/uploads/' + encodeURIComponent(u.id) + '?contenido=1';
        a.textContent = 'Descargar JSON';
        a.setAttribute('download', 'subida-' + u.id + '.json');
        li.appendChild(a);
      }
      up.list.appendChild(li);
    });
  }

  function loadList(){
    return cuenta.api('GET', '/api/uploads').then(function(res){
      if (res.status === 401){ cuenta.irAEntrar(); return; }
      if (!res.ok){ setUp(res.data.message || 'No se pudo cargar la lista de subidas.', 'error'); return; }
      renderList(res.data.uploads || []);
    });
  }

  function toHex(buffer){
    return Array.prototype.map.call(new Uint8Array(buffer), function(b){ return b.toString(16).padStart(2, '0'); }).join('');
  }

  // Corta por caracteres sin separar un par sustituto UTF-16 (emojis, etc.).
  function splitText(text){
    var parts = [];
    var i = 0;
    while (i < text.length){
      var end = Math.min(i + CHUNK_CHARS, text.length);
      if (end < text.length){
        var code = text.charCodeAt(end - 1);
        if (code >= 0xD800 && code <= 0xDBFF) end -= 1;
      }
      parts.push(text.slice(i, end));
      i = end;
    }
    return parts;
  }

  function call(method, path, body, attempts){
    return cuenta.api(method, path, body).then(function(res){
      if (res.status === 401){ cuenta.irAEntrar(); throw new Error('Sesión vencida.'); }
      if (res.status === 0 && attempts > 1) return call(method, path, body, attempts - 1);
      if (!res.ok){
        var err = new Error(res.data.message || ('El servidor respondió con un error (' + res.status + ').'));
        err.response = res;
        throw err;
      }
      return res.data;
    });
  }

  function startUpload(){
    if (uploading) return;
    var label = up.device.value.replace(/\s+/g, ' ').trim();
    if (!label){ setUp('Escribe un nombre para este dispositivo (por ejemplo, "iPad de caja").', 'error'); up.device.focus(); return; }
    if (!window.A33BackupContract || typeof window.A33BackupContract.buildFullBackup !== 'function'){
      setUp('No se encontró el motor de respaldo de esta pantalla.', 'error'); return;
    }
    if (!window.crypto || !window.crypto.subtle || typeof TextEncoder !== 'function'){
      setUp('Este navegador no permite calcular la huella SHA-256 (se requiere una conexión segura https).', 'error'); return;
    }
    uploading = true;
    up.start.disabled = true;
    up.start.textContent = 'Subiendo...';
    setUp('Leyendo los datos de este navegador...', 'info');

    var text, bytes, parts, uploadId;
    window.A33BackupContract.buildFullBackup().then(function(result){
      text = JSON.stringify(result.backup);
      bytes = new TextEncoder().encode(text);
      parts = splitText(text);
      return window.crypto.subtle.digest('SHA-256', bytes);
    }).then(function(digest){
      setUp('Preparando la subida (' + formatBytes(bytes.length) + ')...', 'info');
      return call('POST', '/api/uploads', { deviceLabel: label, totalParts: parts.length, totalBytes: bytes.length, sha256: toHex(digest) }, 2);
    }).then(function(data){
      uploadId = data.upload.id;
      var chain = Promise.resolve();
      parts.forEach(function(part, index){
        chain = chain.then(function(){
          setUp('Enviando parte ' + (index + 1) + ' de ' + parts.length + '...', 'info');
          return call('POST', '/api/uploads/' + uploadId, { type: 'part', index: index, data: part }, 3);
        });
      });
      return chain;
    }).then(function(){
      setUp('Verificando en el servidor...', 'info');
      return call('POST', '/api/uploads/' + uploadId, { type: 'complete' }, 2);
    }).then(function(data){
      var s = data.upload.summary || {};
      setUp('Subida #' + data.upload.id + ' completa y verificada: ' + s.indexedDBRecords + ' registros y ' + s.localStorageKeys +
        ' claves de configuración. Todavía no se aplican a la Suite.', 'ok');
    }).catch(function(error){
      setUp((error && error.message) || 'No se pudo subir los datos.', 'error');
    }).then(function(){
      uploading = false;
      up.start.disabled = false;
      up.start.textContent = 'Subir datos locales';
      return loadList();
    });
  }

  up.start.addEventListener('click', startUpload);
  if (up.tab) up.tab.addEventListener('click', loadList);
  cuenta.ready().then(function(user){ if (user) loadList(); });
})();
