# R4 P0/P1 synthetic fixtures

This directory contains only synthetic documents and synthetic event records created for isolated R4 tests.
It does not contain copied user memories, legacy handoff documents, or a production event store.

- `fixtures/documents/` is passed directly to `new LedgerDocumentStore(rootDir)`.
- `fixtures/events.json` is the synthetic availability catalogue; the storage module does not import the production event store.
- Document IDs deliberately use the R4 six-digit date and four-digit sequence shape; they are not timestamps of real work.
- Each test copies these seeds into a unique temporary runtime directory; the tracked fixtures remain unchanged. The modules are not imported by the production plugin.

Do not use these files for migration, deletion, or as a continuation source.
