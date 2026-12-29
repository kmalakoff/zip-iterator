# Changelog

All notable changes to zip-iterator are documented here.

## [3.3.6] - 2026-12-28

### Fixed

- Stored entries written with a data descriptor no longer end early when their data contains zip signatures, such as a nested zip archive.

### Changed

- Requires extract-base-iterator 3.5.2 or later, which rejects archive entries whose path or link target would leave the destination folder.

## [3.3.5] - 2026-12-28

### Fixed

- Entries written with a data descriptor no longer fail with "unexpected end of file" (or a truncated archive error) when the compressed data contains zip signatures, such as a nested zip archive inside a zip (#72).

## [3.3.3] - 2026-11-23

### Fixed

- Failed entry extraction now closes the output file before reporting the source error, allowing immediate cleanup on Windows.

## [3.3.2] - 2026-11-23

### Fixed

- Stream buffering now resolves the temp directory via `extract-base-iterator`'s `tmpdir()` (`os-shim` fallback) instead of falling back to a hard-coded `'/tmp'` path on Node 0.8 Windows.

### Changed

- Raised minimum `extract-base-iterator` dependency to `^3.5.0`.
