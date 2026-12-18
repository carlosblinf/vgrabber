# Sitio público (GitHub Pages)

Genera la portada y la política de privacidad (es/en) a partir de `docs/privacy-policy.md` y `docs/privacy-policy.en.md`.

```bash
npm run site   # escribe site/dist (ignorado por git)
```

Se publica solo con `.github/workflows/pages.yml` al hacer push a `main`. Activación única: en GitHub, Settings → Pages → Source: **GitHub Actions**.
URL resultante: `https://carlosblinf.github.io/vgrabber/privacy/` (la que va en la ficha de la tienda).
`REPO_URL` (opcional) añade el enlace al repositorio en la portada; en Actions se toma de `GITHUB_REPOSITORY`.
