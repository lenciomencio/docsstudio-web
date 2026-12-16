# DocsStudio Web

Installable, offline-first PWA version of DocsStudio (the Android app lives in ../pixelpad).
Everything runs in the browser: files are never uploaded anywhere. Works on iPhone (Safari →
Share → Add to Home Screen) and on desktop browsers.

## Editors
- **PDF** (pdf.js + pdf-lib): view, fill AcroForm fields, text / ink / highlight annotations,
  finger-drawn signatures (saved for reuse), rotate / delete / reorder pages, merge PDFs, export.
- **Word .docx** (mammoth import, docx export): bold / italic / underline, H1–H3, lists,
  alignment, images, simple tables; export .docx and PDF (DejaVu Sans embedded, Serbian Latin + Cyrillic).
- **Excel .xlsx** (SheetJS I/O + own formula engine): multiple sheets, cell editing, add/delete
  rows & columns with reference shifting, live formulas (SUM, AVERAGE, MIN, MAX, COUNT, COUNTA,
  IF, AND, OR, NOT, ROUND, ABS, SQRT, POWER, MOD, PRODUCT, CONCAT, LEN, UPPER, LOWER, cross-sheet refs), export .xlsx / .csv.
- **PowerPoint .pptx** (pptxgenjs export, JSZip import): slides with title / text boxes / images /
  background colour, reorder / duplicate / delete slides, slideshow mode.

## Develop
    npm install
    npm run dev        # http://localhost:5173
    npm run build      # static site in dist/ (relative base, deploy anywhere, e.g. GitHub Pages)
    npm test           # vitest: formula engine + format round-trips
    npm run e2e        # Playwright smoke test (iPhone 12 emulation, Chromium) → ../docsstudio-web-screens
