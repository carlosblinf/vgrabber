# Recursos gráficos de la ficha (Chrome Web Store)

Todo se genera con un script, sin dependencias, para que cualquiera pueda cambiar el diseño y regenerar:

```bash
npm run build                  # necesario: el script monta el popup real de .output/chrome-mv3
node store/build-assets.mjs    # CHROME_PATH=<ruta> si Chrome no está en la ubicación habitual
```

| Entrada | Qué es |
|---|---|
| `icon.svg` | Icono de la extensión (fuente única). |
| `scenes.mjs` | Datos **ficticios** de las capturas (títulos y dominios de ejemplo, `example.com`). No uses sitios ni títulos reales. |
| `build-assets.mjs` | Renderiza con Chrome headless (protocolo CDP, viewport exacto). |

| Salida | Destino |
|---|---|
| `public/icon/{16,32,48,128}.png` | Iconos del manifest (WXT los detecta solo). Se versionan porque forman parte del paquete. |
| `store/out/screenshot-{1,2,3}.png` | Capturas 1280×800 de la ficha (popup real con datos de ejemplo). |
| `store/out/promo-small-440x280.png` | Tile promocional pequeño. |
| `store/out/promo-marquee-1400x560.png` | Tile grande (opcional en la tienda). |
| `store/out/icon-128.png` | Icono de 128 px para la ficha. |

Las capturas muestran el popup **de verdad** (el bundle compilado) con un `chrome` simulado: si cambia la interfaz, regenera.
Antes de publicar, la persona debe aprobar el diseño y, si quiere, sustituir las capturas por capturas reales hechas en Chrome.
Los textos están en español; para la ficha en inglés (T-016) hay que duplicar `scenes.mjs`.
`store/` no entra en el paquete de la extensión (solo lo que genera `wxt build`).
