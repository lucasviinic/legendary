import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const ESC = String.fromCharCode(27);
const strip = (s) =>
  s
    .split(`${ESC}[`)
    .map((seg, i) => (i === 0 ? seg : seg.replace(/^[0-9;]*m/, '')))
    .join('');

const here = dirname(fileURLToPath(import.meta.url));

const lines = readFileSync(join(here, 'dev-banner.txt'), 'utf8').split('\n');
while (lines.length && strip(lines[lines.length - 1]).trim() === '') lines.pop();
const art = lines.join('\n');

let version = '0.0.0';
try {
  version = JSON.parse(readFileSync(join(here, '..', 'package.json'), 'utf8')).version ?? version;
} catch {
  version = '0.0.0';
}

const dim = (s) => `${ESC}[2m${s}${ESC}[0m`;
const orange = (s) => `${ESC}[38;2;246;140;16m${s}${ESC}[0m`;
const footer = `  ${orange('▸')} ${dim(`melro v${version}  ·  dev  ·  hot reload`)}`;

process.stdout.write(`\n${art}\n\n${footer}\n\n`);
