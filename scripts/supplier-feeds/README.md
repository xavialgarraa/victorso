# Sincronización de feeds FTP de distribuidores

Oxygen (donde corre la tienda) no puede hablar FTP — solo HTTP. Este script sí puede, porque corre en GitHub Actions (Node normal), no en Oxygen. Cada noche descarga el catálogo de cada distribuidor y lo deja troceado en Firestore (colección `distributor_feed_chunks` + `distributor_feed_meta`), que es de donde lee el panel en `/admin-interno/distribuidores`.

El workflow corre en un runner self-hosted (`vm-victorso-a1`, Oracle Cloud, IP fija 92.5.180.203) en vez del runner por defecto de GitHub, porque Zentralmedia y Midwich filtran las conexiones FTP por IP de origen y los runners de GitHub tienen IP variable.

## Secretos que hay que añadir en GitHub (Settings → Secrets and variables → Actions)

No los pongo yo por ti — añádelos tú directamente ahí:

- `FIREBASE_PROJECT_ID`, `FIREBASE_CLIENT_EMAIL`, `FIREBASE_PRIVATE_KEY` — los mismos valores que ya tienes en el `.env` de la web (la misma cuenta de servicio, mismo permiso de Firestore).
- `ZENTRALMEDIA_FTP_USER`, `ZENTRALMEDIA_FTP_PASSWORD`
- `MIDWICH_FTP_USER`, `MIDWICH_FTP_PASSWORD`
- `ALGAM_EMAIL`, `ALGAM_PASSWORD` — tu login normal de cliente en algamiberica.com (no es FTP: el script inicia sesión como lo haría un navegador contra su Keycloak y descarga el CSV de "Descargas → Productos" ya autenticado).

Audio-Technica queda fuera de momento: su servidor rechaza cualquier conexión que no venga de una IP ya autorizada por ellos. Ahora que el runner tiene IP fija (92.5.180.203), solo falta pedirles a ellos que la den de alta.

## Ejecutar a mano

```
cd scripts/supplier-feeds
npm install
FIREBASE_PROJECT_ID=... FIREBASE_CLIENT_EMAIL=... FIREBASE_PRIVATE_KEY=... \
ZENTRALMEDIA_FTP_USER=... ZENTRALMEDIA_FTP_PASSWORD=... \
MIDWICH_FTP_USER=... MIDWICH_FTP_PASSWORD=... \
ALGAM_EMAIL=... ALGAM_PASSWORD=... \
node sync-ftp-feeds.mjs
```

El workflow `.github/workflows/sync-supplier-feeds.yml` lo lanza solo cada noche; también se puede disparar a mano desde la pestaña Actions de GitHub ("Run workflow").
