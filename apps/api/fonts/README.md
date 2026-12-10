Fonts used when invoices are turned into PDFs (LibreOffice inside the API container).

- `IBMPlexSans-ExtraLight*.ttf` — IBM Plex Sans ExtraLight, © IBM, SIL Open Font License 1.1 (`OFL-IBM-Plex.txt`).
  Unmodified fonts from the official `@ibm/plex-sans` 2.0.0 package (WOFF2 unwrapped to TTF).
- `60-rax-invoice-fonts.conf` — maps the template's font names to the installed families.

Calibri is Microsoft's and can't be shipped; the image installs Carlito (metric-compatible) instead.
If a template uses another font, add its .ttf/.otf here (licence permitting) and rebuild the image.
