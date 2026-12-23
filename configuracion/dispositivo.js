/* Configuración > Dispositivo. Preferencia exclusiva de este navegador. */
(function(){
  'use strict';
  var sync = window.A33Sync;
  var form = document.getElementById('cfg-device-form');
  if (!sync || !form) return;
  var name = document.getElementById('cfg-device-name');
  var id = document.getElementById('cfg-device-id');
  var status = document.getElementById('cfg-device-status');
  function render(){ name.value = sync.deviceName(); id.value = sync.deviceId(); status.textContent = ''; }
  render();
  document.getElementById('cfg-tab-device').addEventListener('click', render);
  form.addEventListener('submit', function(event){
    event.preventDefault();
    try{ name.value = sync.setDeviceName(name.value); status.textContent = 'Nombre guardado para este navegador.'; }
    catch(error){ status.textContent = error.message || 'No se pudo guardar el nombre.'; }
  });
})();
