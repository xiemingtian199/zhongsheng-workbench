import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  normalizeLocalFilePath,
  resolveAllowedLocalImage,
} from './localImage.mjs';

test('normalizeLocalFilePath handles file:/// URLs, encoded CJK, and Windows paths', () => {
  const p1 = normalizeLocalFilePath('file:///C:/Users/HK/.gemini/test%20dir/a.png');
  assert.equal(p1, path.resolve('C:/Users/HK/.gemini/test dir/a.png'));

  const p2 = normalizeLocalFilePath('E:\\多agent\\workbench\\public\\avatars\\xuhuai.jpg?v=2');
  assert.equal(p2, path.resolve('E:/多agent/workbench/public/avatars/xuhuai.jpg'));

  assert.equal(normalizeLocalFilePath(''), '');
});

test('resolveAllowedLocalImage allows valid images inside allowed roots and blocks everything else', () => {
  const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'local-image-test-'));
  const outsideRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'local-image-outside-'));
  try {
    const imgPath = path.join(tmpRoot, 'shot.png');
    const txtPath = path.join(tmpRoot, 'secret.env');
    const outsideImgPath = path.join(outsideRoot, 'outside.png');
    fs.writeFileSync(imgPath, Buffer.from([0x89, 0x50, 0x4e, 0x47]));
    fs.writeFileSync(txtPath, 'SECRET=1');
    fs.writeFileSync(outsideImgPath, Buffer.from([0x89, 0x50, 0x4e, 0x47]));

    const okRes = resolveAllowedLocalImage(`file:///${imgPath.replace(/\\/g, '/')}`, {
      allowedRoots: [tmpRoot],
    });
    assert.equal(okRes.ok, true);
    assert.equal(okRes.contentType, 'image/png');
    assert.equal(okRes.filePath, fs.realpathSync(imgPath));

    // Non-image extension rejected
    const badExt = resolveAllowedLocalImage(txtPath, { allowedRoots: [tmpRoot] });
    assert.equal(badExt.ok, false);
    assert.equal(badExt.status, 403);

    // Outside allowed root rejected
    const outside = resolveAllowedLocalImage(outsideImgPath, { allowedRoots: [tmpRoot] });
    assert.equal(outside.ok, false);
    assert.equal(outside.status, 403);

    // Path traversal rejected
    const traversal = resolveAllowedLocalImage(
      path.join(tmpRoot, '..', path.basename(outsideRoot), 'outside.png'),
      { allowedRoots: [tmpRoot] }
    );
    assert.equal(traversal.ok, false);
    assert.equal(traversal.status, 403);

    // Missing file inside allowed root -> 404
    const missing = resolveAllowedLocalImage(path.join(tmpRoot, 'missing.png'), {
      allowedRoots: [tmpRoot],
    });
    assert.equal(missing.ok, false);
    assert.equal(missing.status, 404);
  } finally {
    fs.rmSync(tmpRoot, { recursive: true, force: true });
    fs.rmSync(outsideRoot, { recursive: true, force: true });
  }
});
