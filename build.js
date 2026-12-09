/**
 * Inject scan data into the dashboard template to produce index.html.
 */
'use strict';

const fs = require('fs');
const path = require('path');
const { resolveConfig } = require('./lib/config');

function build(overrides = {}, cwd = process.cwd()) {
  const cfg = resolveConfig(overrides);
  const data = fs.readFileSync(path.resolve(cwd, cfg.outputFile), 'utf8');
  const template = fs.readFileSync(path.resolve(cwd, cfg.templateFile), 'utf8');
  if (!template.includes('__DATA_JSON__')) {
    throw new Error('template.html is missing the __DATA_JSON__ placeholder');
  }
  // Prevent an embedded </script> from terminating the inline script early.
  const safe = data.replace(/<\/script/gi, '<\\/script');
  const html = template.replace('__DATA_JSON__', safe);
  const target = path.resolve(cwd, 'index.html');
  fs.writeFileSync(target, html);
  console.log('Wrote index.html (' + (Buffer.byteLength(html) / 1024).toFixed(0) + ' KB)');
  return target;
}

if (require.main === module) {
  build({}, process.cwd());
}

module.exports = { build };
