/*
  Suite A33 — pantalla de acceso (/entrar/).
  Si ya hay sesión, redirige al destino (?next=) o a la portada.
*/
(function(){
  'use strict';

  var cuenta = window.A33Cuenta;
  var form = document.getElementById('entrar-form');
  var emailInput = document.getElementById('entrar-email');
  var passwordInput = document.getElementById('entrar-password');
  var submit = document.getElementById('entrar-submit');
  var msg = document.getElementById('entrar-msg');

  var params = new URLSearchParams(window.location.search);
  var next = cuenta.safeNext(params.get('next'));

  function show(text, kind){
    msg.textContent = text || '';
    msg.className = 'entrar-msg' + (kind ? ' is-' + kind : '');
  }

  function busy(on){
    submit.disabled = !!on;
    submit.textContent = on ? 'Entrando…' : 'Entrar';
  }

  // Una sola consulta: ¿ya hay sesión? ¿existe algún usuario? ¿responde el servidor?
  cuenta.api('GET', '/api/auth/me').then(function(res){
    if (res.ok && res.data.user){ window.location.replace(next); return; }
    if (res.status === 401 && res.data.setupRequired) show('Aún no hay usuarios. Crea el primero con: npm run user:create', 'info');
    else if (res.status !== 401) show('No se pudo conectar con el servidor. Revisa la conexión.', 'error');
    emailInput.focus();
  });

  form.addEventListener('submit', function(event){
    event.preventDefault();
    var email = String(emailInput.value || '').trim();
    var password = String(passwordInput.value || '');
    if (!email || !password){ show('Escribe tu correo y contraseña.', 'error'); return; }

    busy(true);
    show('');
    cuenta.login(email, password).then(function(res){
      if (res.ok){ window.location.replace(next); return; }
      busy(false);
      passwordInput.value = '';
      passwordInput.focus();
      if (res.status === 0) show('No se pudo conectar con el servidor. Revisa la conexión.', 'error');
      else show((res.data && res.data.message) || 'No se pudo iniciar sesión.', 'error');
    });
  });
})();
