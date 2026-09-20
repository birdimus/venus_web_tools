// The host layer: everything the CLI needs from the engine it happens to run
// under. jsc is the tested path (it is the only JS runtime on the dev machine
// and the one the golden tests use); Node works too.
//
// Everything else in cli/ takes an `io` object, so the tools are as DOM-free
// and host-free as */lib/ is: tests/scenarios/cli.js runs them against an
// in-memory io and never touches the disk.
//
// nyx.sh passes two internal arguments, which are stripped here:
//   --nyx-root=<dir>    the repo root, so the wasm files are found from any cwd
//   --nyx-status=<file> where to leave the exit code, because jsc's quit()
//                       cannot set one (it always exits 0; an uncaught throw
//                       exits 3).

export const EXIT_OK = 0, EXIT_USAGE = 1, EXIT_FAIL = 2;

const isNode = typeof process !== 'undefined' && !!(process.versions && process.versions.node);

// Strips the internal arguments off the front and returns them with the rest.
function splitInternal(argv) {
  const rest = [];
  let root = '.', status = null;
  for (const a of argv) {
    if (a.startsWith('--nyx-root=')) root = a.slice(11);
    else if (a.startsWith('--nyx-status=')) status = a.slice(13);
    else rest.push(a);
  }
  return { argv: rest, root, status };
}

export async function hostIO() {
  if (isNode) {
    const fs = await import('node:fs');
    const { argv, root, status } = splitInternal(process.argv.slice(2));
    return {
      argv, root, name: 'node',
      readBinary(path) {
        try { return new Uint8Array(fs.readFileSync(path)); }  // copy: a Buffer view is a slice of a shared pool
        catch (e) { throw new Error(`cannot read ${path}: ${e.code === 'ENOENT' ? 'no such file' : e.message}`); }
      },
      writeBinary(path, bytes) {
        try { fs.writeFileSync(path, bytes); }
        catch (e) { throw new Error(`cannot write ${path}: ${e.message}`); }
      },
      out(text) { process.stdout.write(text + '\n'); },
      err(text) { process.stderr.write(text + '\n'); },
      exit(code) { if (status) { try { fs.writeFileSync(status, String(code)); } catch (_) {} } process.exit(code); },
    };
  }
  // globalThis.arguments, not `arguments`: inside a function that is the
  // function's own arguments object.
  const { argv, root, status } = splitInternal(Array.from(globalThis.arguments || []));
  return {
    argv, root, name: 'jsc',
    readBinary(path) {
      try {
        const bytes = readFile(path, 'binary');
        if (!bytes) throw new Error('empty');
        return bytes;
      } catch (e) { throw new Error(`cannot read ${path}: no such file or unreadable`); }
    },
    writeBinary(path, bytes) {
      // jsc's writeFile() writes a typed array as raw bytes.
      try { writeFile(path, bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes)); }
      catch (e) { throw new Error(`cannot write ${path}: no such directory, or not writable (jsc cannot create one)`); }
    },
    out(text) { print(text); },
    err(text) { printErr(text); },
    exit(code) {
      if (status) { try { writeFile(status, String(code)); } catch (_) {} }
      quit();
    },
  };
}

// An io that keeps every write in a Map. The tests run the tools on this.
export function memoryIO({ argv = [], root = '.', files = new Map() } = {}) {
  const written = new Map(), stdout = [], stderr = [];
  return {
    argv, root, name: 'memory', files, written, stdout, stderr, exitCode: null,
    readBinary(path) {
      const f = files.get(path);
      if (!f) throw new Error(`cannot read ${path}: no such file`);
      return f;
    },
    writeBinary(path, bytes) { written.set(path, bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes)); },
    out(text) { stdout.push(text); },
    err(text) { stderr.push(text); },
    exit(code) { if (this.exitCode === null) this.exitCode = code; },
  };
}

// path.join, for the handful of paths the CLI builds itself.
export function joinPath(dir, name) {
  if (!dir || dir === '.') return name;
  return dir.endsWith('/') ? dir + name : `${dir}/${name}`;
}

// The file name without its directory or extension: "art/Rock_01.png" -> "Rock_01".
export function baseName(path) {
  const slash = String(path).lastIndexOf('/');
  const file = slash < 0 ? String(path) : String(path).slice(slash + 1);
  return file.replace(/\.[^.]+$/, '') || file;
}

// UTF-8 bytes of a string: jsc has no TextEncoder, and a font's family name
// (so the layout JSON) is not necessarily ASCII.
export function utf8Bytes(text) {
  const s = String(text), out = [];
  for (let i = 0; i < s.length; i++) {
    const c = s.codePointAt(i);
    if (c > 0xffff) i++;
    if (c < 0x80) out.push(c);
    else if (c < 0x800) out.push(0xc0 | (c >> 6), 0x80 | (c & 63));
    else if (c < 0x10000) out.push(0xe0 | (c >> 12), 0x80 | ((c >> 6) & 63), 0x80 | (c & 63));
    else out.push(0xf0 | (c >> 18), 0x80 | ((c >> 12) & 63), 0x80 | ((c >> 6) & 63), 0x80 | (c & 63));
  }
  return new Uint8Array(out);
}

// A text file through the same writeBinary path as everything else.
export function writeText(io, path, text) {
  const bytes = utf8Bytes(text);
  io.writeBinary(path, bytes);
  return bytes.length;
}
