import assert from 'assert';
import cr from 'cr';
import fs from 'fs';
import { safeRm } from 'fs-remove-compat';
import mkdirp from 'mkdirp-classic';
import path from 'path';

import url from 'url';
import ZipIterator from 'zip-iterator';
import { downloadFixture, getFixturePath } from '../lib/download.ts';

const __dirname = path.dirname(typeof __filename !== 'undefined' ? __filename : url.fileURLToPath(import.meta.url));
const DATA_DIR = path.join(__dirname, '..', 'data');
const TMP_DIR = path.join(__dirname, '..', '..', '.tmp');
const FORMATS_TMP = path.join(TMP_DIR, 'formats');

/**
 * Helper to extract all entries to a temp directory and collect results
 * Uses the PUBLIC API (entry.create) - not private stream access
 */
function extractAndCollect(zipPath: string, callback: (err: Error | null, results?: Array<{ path: string; type: string; content?: string }>) => void): void {
  const extractDir = path.join(FORMATS_TMP, `extract-${Date.now()}-${Math.random().toString(36).slice(2)}`);
  const zip = new ZipIterator(zipPath);
  const results: Array<{ path: string; type: string; content?: string }> = [];

  mkdirp(extractDir, (mkErr) => {
    if (mkErr) return callback(mkErr);

    zip.forEach(
      (entry, next) => {
        results.push({ path: entry.path, type: entry.type });

        // Use public API to create the entry
        entry.create(extractDir, {}, (err?: Error | null) => {
          if (err) return next(err);
          next();
        });
      },
      { callbacks: true },
      (err): void => {
        if (err) return callback(err);

        // Read back the file contents
        for (let i = 0; i < results.length; i++) {
          const result = results[i];
          if (result.type === 'file') {
            const fullPath = path.join(extractDir, result.path);
            try {
              result.content = cr(fs.readFileSync(fullPath).toString());
            } catch (_readErr) {
              // File might not exist if extraction failed
              result.content = '';
            }
          }
        }

        callback(null, results);
      }
    );
  });
}

interface CodedError extends Error {
  code?: string;
}

/**
 * Helper to attempt extraction and expect an error with specific code
 */
function expectExtractionError(zipPath: string, expectedErrorMatch: RegExp, expectedCode: string, callback: (err: Error | null) => void): void {
  const extractDir = path.join(FORMATS_TMP, `extract-err-${Date.now()}-${Math.random().toString(36).slice(2)}`);
  const zip = new ZipIterator(zipPath);

  mkdirp(extractDir, (mkErr) => {
    if (mkErr) return callback(mkErr);

    let foundError: CodedError | null = null;

    zip.forEach(
      (entry, next) => {
        entry.create(extractDir, {}, (err?: Error | null) => {
          if (err) {
            foundError = err as CodedError;
            return next(err);
          }
          next();
        });
      },
      { callbacks: true },
      (err): void => {
        const errorToCheck = (err || foundError) as CodedError | null;
        if (errorToCheck && expectedErrorMatch.test(errorToCheck.message)) {
          // Verify error code property
          if (errorToCheck.code !== expectedCode) {
            callback(new Error(`Expected error code '${expectedCode}', got '${errorToCheck.code}'`));
            return;
          }
          // Expected error found with correct code
          callback(null);
        } else if (errorToCheck) {
          // Wrong error
          callback(new Error(`Expected error matching ${expectedErrorMatch}, got: ${errorToCheck.message}`));
        } else {
          callback(new Error(`Expected error matching ${expectedErrorMatch}, but no error occurred`));
        }
      }
    );
  });
}

describe('formats', () => {
  beforeEach((done) => {
    safeRm(FORMATS_TMP, () => {
      mkdirp(FORMATS_TMP, done);
    });
  });

  describe('STORE compression', () => {
    it('should extract STORE compressed entry with correct content', (done) => {
      extractAndCollect(path.join(DATA_DIR, 'store.zip'), (err, results) => {
        if (err) return done(err);
        assert.strictEqual(results?.length, 1);
        assert.strictEqual(results?.[0].path, 'test.txt');
        assert.strictEqual(results?.[0].type, 'file');
        assert.strictEqual(results?.[0].content, 'STORE compression test content\n');
        done();
      });
    });
  });

  describe('data descriptor (DEFLATE)', () => {
    it('should extract from file path with correct content', (done) => {
      extractAndCollect(path.join(DATA_DIR, 'data-descriptor.zip'), (err, results) => {
        if (err) return done(err);
        assert.strictEqual(results?.length, 1);
        assert.strictEqual(results?.[0].path, 'test.txt');
        assert.strictEqual(results?.[0].type, 'file');
        assert.strictEqual(results?.[0].content, 'Data descriptor DEFLATE test content\n');
        done();
      });
    });

    it('should extract from stream with correct content', (done) => {
      const extractDir = path.join(FORMATS_TMP, 'stream-extract');
      const zipPath = path.join(DATA_DIR, 'data-descriptor.zip');
      const zip = new ZipIterator(fs.createReadStream(zipPath));
      let foundPath = '';
      let foundType = '';

      mkdirp(extractDir, (mkErr) => {
        if (mkErr) return done(mkErr);

        zip.forEach(
          (entry, next) => {
            foundPath = entry.path;
            foundType = entry.type;
            entry.create(extractDir, {}, (err?: Error | null) => {
              if (err) return next(err);
              next();
            });
          },
          { callbacks: true },
          (err): void => {
            if (err) return done(err);
            assert.strictEqual(foundPath, 'test.txt');
            assert.strictEqual(foundType, 'file');
            const content = cr(fs.readFileSync(path.join(extractDir, 'test.txt')).toString());
            assert.strictEqual(content, 'Data descriptor DEFLATE test content\n');
            done();
          }
        );
      });
    });
  });

  describe('data descriptor (DEFLATE) containing a nested zip', () => {
    // Incompressible nested zip data is emitted as stored deflate blocks, so the
    // nested archive's PK signatures appear inside the compressed stream (#72)
    it('should not mistake signatures inside compressed data for the end of the entry', (done) => {
      const extractDir = path.join(FORMATS_TMP, 'nested-zip-extract');
      const zip = new ZipIterator(path.join(DATA_DIR, 'nested-zip-data-descriptor.zip'));
      const paths: string[] = [];

      mkdirp(extractDir, (mkErr) => {
        if (mkErr) return done(mkErr);

        zip.forEach(
          (entry, next) => {
            paths.push(entry.path);
            entry.create(extractDir, {}, (err?: Error | null) => {
              if (err) return next(err);
              next();
            });
          },
          { callbacks: true },
          (err): void => {
            if (err) return done(err);
            assert.strictEqual(paths.join(','), 'inner/svd_data.zip,after.txt');
            assert.strictEqual(fs.statSync(path.join(extractDir, 'inner', 'svd_data.zip')).size, 20114);
            assert.strictEqual(fs.readFileSync(path.join(extractDir, 'after.txt')).toString(), 'after entry\n');
            done();
          }
        );
      });
    });
  });

  describe('data descriptor (STORE) with zip signatures in the data', () => {
    // The nested zip carries PK local headers and PK\x07\x08 descriptors inside a STORE entry
    // that itself has a data descriptor; none of them may end the entry early.
    function extractNested(zipPath: string, expectedEntries: string, done: (err?: Error) => void): void {
      const extractDir = path.join(FORMATS_TMP, `nested-store-${Date.now()}-${Math.random().toString(36).slice(2)}`);
      const zip = new ZipIterator(zipPath);
      const paths: string[] = [];

      mkdirp(extractDir, (mkErr) => {
        if (mkErr) return done(mkErr);
        zip.forEach(
          (entry, next) => {
            paths.push(entry.path);
            entry.create(extractDir, {}, (err?: Error | null) => next(err || undefined));
          },
          { callbacks: true },
          (err): void => {
            if (err) return done(err);
            try {
              assert.strictEqual(paths.join(','), expectedEntries);
              const source = fs.readFileSync(path.join(DATA_DIR, 'nested-zip-store-source.zip'));
              assert.strictEqual(fs.readFileSync(path.join(extractDir, 'inner', 'nested.zip')).toString('hex'), source.toString('hex'));
              assert.strictEqual(fs.readFileSync(path.join(extractDir, 'after.txt')).toString(), 'after entry\n');
              done();
            } catch (e) {
              done(e as Error);
            }
          }
        );
      });
    }

    it('should not end the entry at a signature inside the data', (done) => {
      extractNested(path.join(DATA_DIR, 'nested-zip-store-data-descriptor.zip'), 'inner/nested.zip,after.txt', done);
    });

    it('should not end the entry at a signature inside the data of a ZIP64 entry', (done) => {
      extractNested(path.join(DATA_DIR, 'nested-zip-store-data-descriptor-zip64.zip'), 'inner/nested.zip,after.txt', done);
    });

    it('should not end the entry at a signature inside the data without the descriptor signature', (done) => {
      const archive = fs.readFileSync(path.join(DATA_DIR, 'nested-zip-store-data-descriptor.zip'));
      const outerSizes = [fs.statSync(path.join(DATA_DIR, 'nested-zip-store-source.zip')).size, 'after entry\n'.length];
      const out: Buffer[] = [];
      let at = 0;
      // Drop the optional PK\x07\x08 from the two outer entries' descriptors (matched by size)
      for (let i = 0; i < archive.length - 4; i++) {
        const isDescriptor = archive[i] === 0x50 && archive[i + 1] === 0x4b && archive[i + 2] === 0x07 && archive[i + 3] === 0x08;
        const next = i + 16;
        const followedByStructure = archive[next] === 0x50 && archive[next + 1] === 0x4b && (archive[next + 2] === 0x03 || archive[next + 2] === 0x01);
        if (isDescriptor && followedByStructure && outerSizes.indexOf(archive.readUInt32LE(i + 8)) >= 0) {
          out.push(archive.slice(at, i));
          at = i + 4;
        }
      }
      out.push(archive.slice(at));
      assert.ok(out.length > 1);
      const stripped = path.join(FORMATS_TMP, `nested-store-nosig-${Date.now()}.zip`);
      mkdirp(FORMATS_TMP, (mkErr) => {
        if (mkErr) return done(mkErr);
        fs.writeFileSync(stripped, Buffer.concat(out));
        extractNested(stripped, 'inner/nested.zip,after.txt', done);
      });
    });
  });

  describe('data descriptor (STORE)', () => {
    it('should extract STORE with data descriptor and correct content', (done) => {
      extractAndCollect(path.join(DATA_DIR, 'store-data-descriptor.zip'), (err, results) => {
        if (err) return done(err);
        assert.strictEqual(results?.length, 1);
        assert.strictEqual(results?.[0].path, 'test.txt');
        assert.strictEqual(results?.[0].type, 'file');
        assert.strictEqual(results?.[0].content, 'STORE with data descriptor test\n');
        done();
      });
    });
  });

  describe('multi-entry data descriptor', () => {
    it('should extract multiple entries with data descriptors and correct content', (done) => {
      extractAndCollect(path.join(DATA_DIR, 'multi-data-descriptor.zip'), (err, results) => {
        if (err) return done(err);
        assert.strictEqual(results?.length, 3);

        // Verify each entry by path and content
        const byPath: { [key: string]: { type: string; content?: string } } = {};
        if (results) {
          for (let i = 0; i < results.length; i++) {
            byPath[results[i].path] = { type: results[i].type, content: results[i].content };
          }
        }

        assert.strictEqual(byPath['file1.txt'].type, 'file');
        assert.strictEqual(byPath['file1.txt'].content, 'First file content\n');
        assert.strictEqual(byPath['file2.txt'].type, 'file');
        assert.strictEqual(byPath['file2.txt'].content, 'Second file content with more text\n');
        assert.strictEqual(byPath['file3.txt'].type, 'file');
        assert.strictEqual(byPath['file3.txt'].content, 'Third file\n');
        done();
      });
    });
  });

  describe('CP437 filename encoding', () => {
    it('should decode CP437 encoded filename to Unicode and extract correct content', (done) => {
      extractAndCollect(path.join(DATA_DIR, 'cp437-filename.zip'), (err, results) => {
        if (err) return done(err);
        assert.strictEqual(results?.length, 1);
        // CP437 byte 0x82 = é (Latin small letter e with acute)
        assert.strictEqual(results?.[0].path, 'café.txt');
        assert.strictEqual(results?.[0].type, 'file');
        assert.strictEqual(results?.[0].content, 'Test content for CP437 filename\n');
        done();
      });
    });
  });

  describe('UTF-8 filename encoding', () => {
    it('should decode UTF-8 encoded filenames (Chinese and Japanese) and extract correct content', (done) => {
      extractAndCollect(path.join(DATA_DIR, 'unicode.zip'), (err, results) => {
        if (err) return done(err);
        assert.strictEqual(results?.length, 5);

        // Verify all expected paths and types
        const byPath: { [key: string]: { type: string; content?: string } } = {};
        if (results) {
          for (let i = 0; i < results.length; i++) {
            byPath[results[i].path] = { type: results[i].type, content: results[i].content };
          }
        }

        // Directories
        assert.strictEqual(byPath.data_unicode.type, 'directory');
        assert.strictEqual(byPath['data_unicode/中文'].type, 'directory');
        assert.strictEqual(byPath['data_unicode/日本語'].type, 'directory');

        // Files - verify both presence and content
        assert.strictEqual(byPath['data_unicode/中文/测试.js'].type, 'file');
        assert.ok(byPath['data_unicode/中文/测试.js'].content, 'Chinese file should have content');

        assert.strictEqual(byPath['data_unicode/日本語/テスト.js'].type, 'file');
        assert.ok(byPath['data_unicode/日本語/テスト.js'].content, 'Japanese file should have content');

        done();
      });
    });
  });

  describe('CRC32 verification', () => {
    it('should detect CRC mismatch in corrupted STORE entry', (done) => {
      expectExtractionError(path.join(DATA_DIR, 'corrupted-crc.zip'), /CRC32 mismatch/, 'ZIP_CRC_MISMATCH', done);
    });

    it('should detect corruption in DEFLATE entry', (done) => {
      // Corrupted DEFLATE will either fail CRC or fail decompression
      expectExtractionError(path.join(DATA_DIR, 'corrupted-deflate.zip'), /CRC32 mismatch|incorrect|invalid/i, 'ZIP_CRC_MISMATCH', done);
    });

    it('should pass CRC verification for valid STORE entry', (done) => {
      extractAndCollect(path.join(DATA_DIR, 'store.zip'), (err, results) => {
        if (err) return done(err);
        assert.strictEqual(results?.length, 1);
        assert.strictEqual(results?.[0].content, 'STORE compression test content\n');
        done();
      });
    });

    it('should pass CRC verification for valid DEFLATE entry', (done) => {
      extractAndCollect(path.join(DATA_DIR, 'data-descriptor.zip'), (err, results) => {
        if (err) return done(err);
        assert.strictEqual(results?.length, 1);
        assert.strictEqual(results?.[0].content, 'Data descriptor DEFLATE test content\n');
        done();
      });
    });
  });

  describe('truncated archive', () => {
    it('should error on truncated header', (done) => {
      expectExtractionError(path.join(DATA_DIR, 'truncated-header.zip'), /Unexpected end of input|Truncated/, 'ZIP_TRUNCATED_ARCHIVE', done);
    });

    it('should error on truncated file data', (done) => {
      expectExtractionError(path.join(DATA_DIR, 'truncated-data.zip'), /Truncated/, 'ZIP_TRUNCATED_ARCHIVE', done);
    });
  });

  describe('long path (>256 chars)', () => {
    // Path is 258 characters (>256)
    const LONG_PATH = 'a/very/long/path/that/exceeds/the/traditional/256/character/limit/for/windows/and/other/systems/that/have/historically/had/issues/with/long/paths/so/we/need/to/test/this/properly/in/our/zip/iterator/implementation/to/ensure/proper/compatibility/here/test.txt';

    it('should extract file with path longer than 256 characters', (done) => {
      extractAndCollect(path.join(DATA_DIR, 'long-path.zip'), (err, results) => {
        if (err) return done(err);
        // 41 directories + 1 file = 42 entries
        assert.strictEqual(results?.length, 42);

        // Find the file entry
        let fileEntry: { path: string; type: string; content?: string } | undefined;
        if (results) {
          for (let i = 0; i < results.length; i++) {
            if (results[i].type === 'file') {
              fileEntry = results[i];
              break;
            }
          }
        }

        assert.ok(fileEntry, 'Should have a file entry');
        assert.strictEqual(fileEntry?.path, LONG_PATH);
        assert.strictEqual(fileEntry?.path.length, 258, 'Path should be exactly 258 characters');
        assert.strictEqual(fileEntry?.content, 'Long path test content\n');
        done();
      });
    });
  });

  describe('ZIP64', () => {
    // Local ZIP64 fixture (primary test - no network dependency)
    it('should extract local ZIP64 archive with correct content', (done) => {
      extractAndCollect(path.join(DATA_DIR, 'zip64.zip'), (err, results) => {
        if (err) return done(err);
        assert.strictEqual(results?.length, 1);
        assert.strictEqual(results?.[0].path, 'lorem.txt');
        assert.strictEqual(results?.[0].type, 'file');
        // Verify content starts with Lorem ipsum
        assert.ok(results?.[0].content?.indexOf('Lorem ipsum dolor sit amet') === 0, 'Content should start with Lorem ipsum');
        assert.ok((results?.[0].content?.length ?? 0) > 1000, 'Content should be > 1000 chars');
        done();
      });
    });

    // Remote ZIP64 test (kept for backwards compatibility and network test coverage)
    // Source: zip.js tests/data/lorem-zip64.zip, BSD-3-Clause license, pinned to commit 383ae25afc38697f1c11cf7b34951dc54f7a546e (https://github.com/gildas-lormeau/zip.js).
    const ZIP64_COMMIT = '383ae25afc38697f1c11cf7b34951dc54f7a546e';
    const ZIP64_FILENAME = `lorem-zip64-${ZIP64_COMMIT}.zip`;
    const ZIP64_PATH = getFixturePath(ZIP64_FILENAME);

    before((done) => {
      downloadFixture(
        {
          url: `https://raw.githubusercontent.com/gildas-lormeau/zip.js/${ZIP64_COMMIT}/tests/data/lorem-zip64.zip`,
          filename: ZIP64_FILENAME,
          sha256: 'e338a4bcfd5e2938bc81a7370da49d802fd975f1486c311242860216d65a1dd7',
        },
        (err) => done(err)
      );
    });

    it('should extract remote ZIP64 archive with correct content', (done) => {
      const extractDir = path.join(FORMATS_TMP, 'zip64-extract');
      const zip = new ZipIterator(ZIP64_PATH);
      let foundPath = '';
      let foundType = '';

      mkdirp(extractDir, (mkErr) => {
        if (mkErr) return done(mkErr);

        zip.forEach(
          (entry, next) => {
            foundPath = entry.path;
            foundType = entry.type;
            entry.create(extractDir, {}, (err?: Error | null) => {
              if (err) return next(err);
              next();
            });
          },
          { callbacks: true },
          (err): void => {
            if (err) return done(err);
            assert.strictEqual(foundPath, 'lorem.txt');
            assert.strictEqual(foundType, 'file');
            const content = fs.readFileSync(path.join(extractDir, 'lorem.txt')).toString();
            assert.ok(content.indexOf('Lorem ipsum dolor sit amet') === 0, 'Content should start with Lorem ipsum');
            assert.ok(content.length > 1000, 'Content should be > 1000 chars');
            done();
          }
        );
      });
    });
  });
});
