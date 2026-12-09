pdf.js (Mozilla) — vendored, unmodified, for PDF import in Capture.
Package: pdfjs-dist 6.5.438 (npm), legacy build. Licence: Apache-2.0 (see LICENSE).
Files renamed .mjs -> .js only so every static host serves them with a JavaScript MIME type.
Loaded on demand the first time a PDF is imported; nothing here runs otherwise.
Only the two library files are shipped. pdf.js's standard-font data is not needed for text
extraction, and its Chinese/Japanese/Korean character maps (169 binary .bcmap files) are left
out for now; Mind Map detects such PDFs and says so. To add CJK support later: copy
pdfjs-dist 6.5.438 legacy cmaps/ here and pass cMapUrl/cMapPacked in pdfToText().
sha256:
522ad2c83bc8a0010e7f0cc60d0892b77c8d2bf2c9702dc12288311d94270f42  pdf.min.js
b4c8353ded0d88d2e2009574a29eb4e0c3ff7e942ecdf51ef5f71566a9667f31  pdf.worker.min.js
