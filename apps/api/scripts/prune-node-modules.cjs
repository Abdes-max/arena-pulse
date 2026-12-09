// Trims a production node_modules for the Docker images (infra/docker/
// api.Dockerfile). Run from apps/api after `npm ci --omit=dev`.
//
// 1. Packages the lockfile flags `devOptional` -- needed only as dev
//    dependencies or as *optional* peers. In a production install they are
//    only there because npm auto-installs optional peers: mainly the Prisma
//    CLI (`prisma`, an optional peer of @prisma/client) and everything it
//    pulls in (Prisma Studio, PGlite, effect, typescript...), ~250 MB the
//    API never loads. Skipped with --keep-dev-optional (the migrate image
//    needs the Prisma CLI).
// 2. Native binaries built for musl (Alpine): the images run on Debian
//    (glibc), npm installs both variants because the lockfile does not
//    record the `libc` field. Read from each package's own package.json.
'use strict';

const fs = require('node:fs');
const path = require('node:path');

const root = process.cwd();
const keepDevOptional = process.argv.includes('--keep-dev-optional');
const lock = JSON.parse(
  fs.readFileSync(path.join(root, 'package-lock.json'), 'utf8'),
);

const removed = [];
for (const [location, meta] of Object.entries(lock.packages)) {
  if (!location.startsWith('node_modules/')) continue;
  const dir = path.join(root, location);
  if (!fs.existsSync(dir)) continue;
  let reason = null;
  if (meta.devOptional && !keepDevOptional) {
    reason = 'devOptional';
  } else {
    try {
      const pkg = JSON.parse(
        fs.readFileSync(path.join(dir, 'package.json'), 'utf8'),
      );
      if (Array.isArray(pkg.libc) && !pkg.libc.includes('glibc')) {
        reason = `libc ${pkg.libc.join(',')}`;
      }
    } catch {
      // No readable package.json: leave it alone.
    }
  }
  if (reason) {
    fs.rmSync(dir, { recursive: true, force: true });
    removed.push(`${location} (${reason})`);
  }
}

// Dangling .bin links left behind by the removals.
const binDir = path.join(root, 'node_modules', '.bin');
if (fs.existsSync(binDir)) {
  for (const name of fs.readdirSync(binDir)) {
    const link = path.join(binDir, name);
    if (!fs.existsSync(link)) fs.rmSync(link, { force: true });
  }
}

console.log(`prune-node-modules: removed ${removed.length} packages`);
for (const entry of removed) console.log(`  - ${entry}`);
