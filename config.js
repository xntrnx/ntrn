// config.js: conexión con Supabase. Todo aquí es público (lo ve cualquier
// visitante). La llave "publishable" solo permite lo que las reglas de la
// base de datos dejan hacer a un visitante o a un usuario con sesión.
// Nunca pongas aquí la llave secreta, la de Stripe ni la de Envia.
//
// El nombre del artista, los textos, el contacto y la dirección del sitio se
// editan en el panel de administración (admin.html → Ajustes).

window.SITE = {
  supabaseUrl: "https://gbaksxnabigpiymnrvzs.supabase.co",
  supabaseKey: "sb_publishable_vjJZ12Dk2oUoI_GskiACgg_uZL56DXv",
};
