const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const root = path.resolve(__dirname, '..');

test('el assetlinks publicado por PocketBase coincide con el recurso de build y Android', () => {
  const source = fs.readFileSync(path.join(root, 'assetlinks.json'), 'utf8');
  const publicCopy = fs.readFileSync(path.join(root, 'pb_public/.well-known/assetlinks.json'), 'utf8');
  assert.deepEqual(JSON.parse(publicCopy), JSON.parse(source));

  const manifest = fs.readFileSync(path.join(root, 'android/app/src/main/AndroidManifest.xml'), 'utf8');
  assert.match(manifest, /android:autoVerify="true"[\s\S]*?android:host="mtbpro\.ddns\.net"/);
  assert.equal(JSON.parse(source)[0].target.package_name, 'com.emiliopousada.sendamtb');
});
