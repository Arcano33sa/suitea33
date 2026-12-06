'use strict';
/*
  Suite A33 — única función de Vercel de la API. Atiende todas las rutas /api/...
  (vercel.json las reescribe hacia aquí) y las reparte a los handlers de api/_rutas/.
  Ver api/_lib/router.js.
*/
const { dispatch } = require('./_lib/router');

module.exports = (req, res) => dispatch(req, res);
