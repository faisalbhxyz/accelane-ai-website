# Cyntch (Framer) local clone

This project uses Playwright to fetch `https://cyntch.framer.website/` and save a static snapshot to `dist/`, then serves it locally.

## Quickstart

```bash
npm install
npm run start
```

Then open `http://localhost:5173`.

## Commands

- `npm run clone`: re-snapshot into `dist/`
- `npm run serve`: serve `dist/` on port 5173

## Notes

This is a **static snapshot** approach. Some Framer sites can depend on dynamic APIs, cross-origin assets, or runtime features that don't fully work offline; this script captures same-origin assets + final HTML to get the page rendering locally as close as possible.

