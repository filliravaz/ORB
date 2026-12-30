// Writes the license texts of every crate linked into the client, for this machine's platform.
//   node tools/client-notices.mjs <output file>
// Fails when a crate has no license text, so a new dependency can't ship without one.
import { execFileSync } from 'node:child_process';
import { readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

// Crates published without a license file -> [crate, file] holding the same license text.
const APACHE = ['serde', 'LICENSE-APACHE']; // for "MIT OR Apache-2.0" crates, used under Apache-2.0
const FALLBACK = {
  'clipboard-win': ['error-code', 'LICENSE'], // BSL-1.0, same author
  'tonic-prost': ['tonic', 'LICENSE'], // MIT, same repository
  ecolor: APACHE, eframe: APACHE, egui: APACHE, 'egui-winit': APACHE, egui_glow: APACHE,
  emath: APACHE, epaint: APACHE, epaint_default_fonts: APACHE, profiling: APACHE,
};

const out = process.argv[2];
if (!out) throw new Error('usage: node tools/client-notices.mjs <output file>');

const cwd = join(dirname(fileURLToPath(import.meta.url)), '../client');
const cargo = (...args) => execFileSync('cargo', args, { cwd, encoding: 'utf8', maxBuffer: 1 << 28 });
const read = (path) => readFileSync(path, 'utf8').replace(/\r\n/g, '\n').trim();

const linked = new Set(
  cargo('tree', '--locked', '-e', 'normal', '--prefix', 'none', '-f', '{p}')
    .split(/\r?\n/).filter(Boolean).map((line) => line.split(' ').slice(0, 2).join(' ')),
);
const packages = JSON.parse(cargo('metadata', '--locked', '--format-version', '1')).packages
  .filter((p) => linked.has(`${p.name} v${p.version}`))
  // ORB's own license and the Star Citizen SDK's ship as separate files.
  .filter((p) => p.name !== 'orb-client' && !p.source?.includes('cig-oss/starcitizen-sdk'))
  .sort((a, b) => (a.name + a.version < b.name + b.version ? -1 : 1));

function licenseTexts(pkg) {
  const files = readdirSync(dirname(pkg.manifest_path), { recursive: true, withFileTypes: true })
    .filter((f) => f.isFile() && !f.name.endsWith('.rs'))
    .filter((f) => /^(licen[sc]e|copying|copyright|notice|unlicense)([-_.]|$)/i.test(f.name)
      // The fonts' licenses are named after the fonts.
      || (pkg.name === 'epaint_default_fonts' && f.name.endsWith('.txt')))
    .map((f) => join(f.parentPath, f.name));
  if (FALLBACK[pkg.name]) {
    const [name, file] = FALLBACK[pkg.name];
    const donor = packages.find((p) => p.name === name);
    if (!donor) throw new Error(`${pkg.name}: fallback crate ${name} is no longer a dependency`);
    files.push(join(dirname(donor.manifest_path), file));
  }
  return files.map(read).filter(Boolean);
}

const byText = new Map();
const missing = [];
for (const pkg of packages) {
  const texts = new Set(licenseTexts(pkg));
  if (texts.size === 0) missing.push(`${pkg.name} ${pkg.version} (${pkg.license})`);
  for (const text of texts) byText.set(text, [...(byText.get(text) ?? []), `${pkg.name} ${pkg.version}`]);
}
if (missing.length) throw new Error(`No license text found, add a fallback for:\n  ${missing.join('\n  ')}`);

const rule = '='.repeat(80);
writeFileSync(out, [
  'THIRD-PARTY NOTICES - ORB client',
  `The ORB client contains the software listed here. ORB's own license is in LICENSE and
LICENSE-EXCEPTION.md. The Star Citizen SDK (Copyright Cloud Imperium Games) is covered by
the files in LICENSES/. The Rust standard library (Copyright The Rust Project Contributors,
https://www.rust-lang.org) is used under Apache-2.0, and SQLite is in the public domain.`,
  packages.map((p) => `${p.name} ${p.version} | ${p.license ?? 'see text'} | ${p.repository ?? ''}`
    + (p.authors.length ? `\n    ${p.authors.join(', ')}` : '')).join('\n'),
  ...[...byText].map(([text, users]) => `${rule}\nUsed by: ${users.join(', ')}\n${rule}\n\n${text}`),
].join('\n\n') + '\n');
console.log(`${packages.length} crates, ${byText.size} license texts -> ${out}`);
