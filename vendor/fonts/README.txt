Mind Map typefaces (v1.9, Observatory design)

Newsreader, IBM Plex Sans and IBM Plex Mono, under the SIL Open Font License 1.1
(licence texts in this folder). The font files themselves are embedded in
pwa/fonts.css as base64 data, so the app ships as text files only and the
fonts work offline. The original woff2 files are in the approved Observatory
build (observatory-final-v2.zip, vendor/fonts/).

To regenerate pwa/fonts.css from those woff2 files, run from the repository root:
  python3 tools/build-fonts-css.py <folder with the woff2 files>
