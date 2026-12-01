/*
  Suite A33 — Configuración > Usuarios.
  CRUD contra el backend (/api/users): alta, edición, cambio de contraseña y desactivación.
  Sin permisos por ahora. Los usuarios no se borran (se conserva la autoría histórica).
*/
(function(){
  'use strict';

  var cuenta = window.A33Cuenta;
  if (!cuenta) return;

  var el = {
    tab: document.getElementById('cfg-tab-users'),
    list: document.getElementById('cfg-users-list'),
    count: document.getElementById('cfg-users-count'),
    form: document.getElementById('cfg-users-form'),
    formTitle: document.getElementById('cfg-users-form-title'),
    id: document.getElementById('cfg-users-id'),
    name: document.getElementById('cfg-users-name'),
    email: document.getElementById('cfg-users-email'),
    password: document.getElementById('cfg-users-password'),
    passwordLabel: document.getElementById('cfg-users-password-label'),
    save: document.getElementById('cfg-users-save'),
    cancel: document.getElementById('cfg-users-cancel'),
    status: document.getElementById('cfg-users-status')
  };
  if (!el.list || !el.form) return;

  var users = [];
  var loading = false;

  (function injectStyles(){
    var style = document.createElement('style');
    style.textContent = [
      '.cfg-users-list{list-style:none;margin:0 0 1.25rem;padding:0;display:grid;gap:.6rem;}',
      '.cfg-users-item{display:flex;flex-wrap:wrap;align-items:center;gap:.6rem 1rem;padding:.75rem .9rem;border-radius:14px;',
      'border:1px solid var(--a33-border-soft,rgba(255,255,255,.1));background:var(--a33-surface-2,#161616);}',
      '.cfg-users-item.is-inactive{opacity:.6;}',
      '.cfg-users-main{flex:1 1 14rem;min-width:0;}',
      '.cfg-users-main strong{display:block;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;}',
      '.cfg-users-main span{display:block;font-size:.82rem;color:var(--a33-muted,#bbb);overflow:hidden;text-overflow:ellipsis;}',
      '.cfg-users-actions{display:flex;gap:.5rem;flex-wrap:wrap;}',
      '.cfg-users-empty{padding:.75rem;color:var(--a33-muted,#bbb);font-size:.9rem;}',
      '.cfg-users-form .cfg-field{margin-bottom:.75rem;}',
      '.cfg-form-hint.is-error{color:var(--a33-danger,#ff6b6b);}'
    ].join('');
    document.head.appendChild(style);
  })();

  function setStatus(text, isError){
    el.status.textContent = text || '';
    el.status.classList.toggle('is-error', !!isError);
  }

  function handleAuthLoss(res){
    if (res && res.status === 401){ cuenta.irAEntrar(); return true; }
    return false;
  }

  function errorMessage(res, fallback){
    if (res.status === 0) return 'No se pudo conectar con el servidor.';
    return (res.data && res.data.message) || fallback;
  }

  function formatDate(iso){
    if (!iso) return '';
    try{ return new Date(iso).toLocaleDateString('es', { year: 'numeric', month: 'short', day: 'numeric' }); }
    catch(_){ return String(iso).slice(0, 10); }
  }

  function button(label, className, onClick, disabled){
    var b = document.createElement('button');
    b.type = 'button';
    b.className = 'cfg-btn cfg-btn-ghost cfg-btn-compact ' + (className || '');
    b.textContent = label;
    b.disabled = !!disabled;
    b.addEventListener('click', onClick);
    return b;
  }

  function render(){
    var me = cuenta.getUser();
    el.list.textContent = '';
    var active = users.filter(function(u){ return u.active; }).length;
    el.count.textContent = users.length ? (active + ' activo' + (active === 1 ? '' : 's') + ' · ' + users.length + ' total') : '—';

    if (!users.length){
      var empty = document.createElement('li');
      empty.className = 'cfg-users-empty';
      empty.textContent = loading ? 'Cargando usuarios…' : 'No hay usuarios.';
      el.list.appendChild(empty);
      return;
    }

    users.forEach(function(u){
      var isMe = !!(me && me.id === u.id);
      var li = document.createElement('li');
      li.className = 'cfg-users-item' + (u.active ? '' : ' is-inactive');

      var main = document.createElement('div');
      main.className = 'cfg-users-main';
      var name = document.createElement('strong');
      name.textContent = u.name + (isMe ? ' (tú)' : '');
      var meta = document.createElement('span');
      meta.textContent = u.email + ' · desde ' + formatDate(u.createdAt);
      main.appendChild(name);
      main.appendChild(meta);

      var badge = document.createElement('span');
      badge.className = 'cfg-badge cfg-badge--soft';
      badge.textContent = u.active ? 'Activo' : 'Inactivo';

      var actions = document.createElement('div');
      actions.className = 'cfg-users-actions';
      actions.appendChild(button('Editar', '', function(){ startEdit(u); }));
      if (u.active){
        actions.appendChild(button('Desactivar', '', function(){ setActive(u, false); }, isMe));
      }else{
        actions.appendChild(button('Activar', '', function(){ setActive(u, true); }));
      }

      li.appendChild(main);
      li.appendChild(badge);
      li.appendChild(actions);
      el.list.appendChild(li);
    });
  }

  function load(){
    loading = true;
    render();
    return cuenta.api('GET', '/api/users').then(function(res){
      loading = false;
      if (handleAuthLoss(res)) return;
      if (!res.ok){ users = []; render(); setStatus(errorMessage(res, 'No se pudo cargar la lista de usuarios.'), true); return; }
      users = Array.isArray(res.data.users) ? res.data.users : [];
      render();
    });
  }

  function resetForm(){
    el.id.value = '';
    el.name.value = '';
    el.email.value = '';
    el.password.value = '';
    el.formTitle.textContent = 'Nuevo usuario';
    el.passwordLabel.textContent = 'Contraseña (mínimo 8 caracteres)';
    el.save.textContent = 'Crear usuario';
    el.cancel.hidden = true;
  }

  function startEdit(u){
    el.id.value = String(u.id);
    el.name.value = u.name;
    el.email.value = u.email;
    el.password.value = '';
    el.formTitle.textContent = 'Editar usuario';
    el.passwordLabel.textContent = 'Nueva contraseña (déjala vacía para no cambiarla)';
    el.save.textContent = 'Guardar cambios';
    el.cancel.hidden = false;
    setStatus('');
    try{ el.form.scrollIntoView({ behavior: 'smooth', block: 'start' }); }catch(_){ }
    el.name.focus();
  }

  function setActive(u, active){
    var question = active
      ? '¿Activar a ' + u.name + '? Podrá volver a entrar a la Suite.'
      : '¿Desactivar a ' + u.name + '? No podrá entrar y se cerrarán sus sesiones abiertas.';
    if (!window.confirm(question)) return;
    cuenta.api('PATCH', '/api/users/' + u.id, { active: active }).then(function(res){
      if (handleAuthLoss(res)) return;
      if (!res.ok){ setStatus(errorMessage(res, 'No se pudo actualizar el usuario.'), true); return; }
      setStatus(active ? 'Usuario activado.' : 'Usuario desactivado.');
      load();
    });
  }

  el.form.addEventListener('submit', function(event){
    event.preventDefault();
    var id = el.id.value;
    var name = String(el.name.value || '').trim();
    var email = String(el.email.value || '').trim();
    var password = String(el.password.value || '');

    if (!name || !email){ setStatus('Nombre y correo son obligatorios.', true); return; }
    if (!id && password.length < 8){ setStatus('La contraseña debe tener al menos 8 caracteres.', true); return; }
    if (id && password && password.length < 8){ setStatus('La nueva contraseña debe tener al menos 8 caracteres.', true); return; }

    var request;
    if (id){
      var current = users.find(function(u){ return String(u.id) === id; }) || {};
      var patch = {};
      if (name !== current.name) patch.name = name;
      if (email.toLowerCase() !== String(current.email || '').toLowerCase()) patch.email = email;
      if (password) patch.password = password;
      if (!Object.keys(patch).length){ setStatus('No hay cambios para guardar.'); return; }
      request = cuenta.api('PATCH', '/api/users/' + id, patch);
    }else{
      request = cuenta.api('POST', '/api/users', { name: name, email: email, password: password });
    }

    el.save.disabled = true;
    request.then(function(res){
      el.save.disabled = false;
      if (handleAuthLoss(res)) return;
      if (!res.ok){ setStatus(errorMessage(res, 'No se pudo guardar el usuario.'), true); return; }
      setStatus(id ? 'Cambios guardados.' : 'Usuario creado.');
      resetForm();
      load();
    });
  });

  el.cancel.addEventListener('click', function(){ resetForm(); setStatus(''); });
  if (el.tab) el.tab.addEventListener('click', function(){ load(); });

  cuenta.ready().then(function(user){ if (user) load(); });
})();
