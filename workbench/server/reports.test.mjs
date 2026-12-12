import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { extractReportTitle, listReportFiles } from './reports.mjs';

function makeTempDir() {
  return fs.mkdtempSync(path.join(os.tmpdir(), 'workbench-reports-test-'));
}

test('listReportFiles scans multiple roots, extracts HTML/MD titles, deduplicates by priority, and sorts by mtime desc', () => {
  const tmp = makeTempDir();
  const dataReports = path.join(tmp, 'data-reports');
  const docsReports = path.join(tmp, 'docs-reports');
  fs.mkdirSync(dataReports, { recursive: true });
  fs.mkdirSync(docsReports, { recursive: true });

  const latestHtml = path.join(dataReports, '588-architecture-checkup-20261211.html');
  fs.writeFileSync(
    latestHtml,
    '<!doctype html><html><head><title>线上环境 架构巡检 &amp; 诊断报告</title></head><body><h1>正文</h1></body></html>',
    'utf8'
  );
  const t3 = new Date('2026-12-11T18:45:00.000Z');
  fs.utimesSync(latestHtml, t3, t3);

  const dupInData = path.join(dataReports, 'dup-report.html');
  fs.writeFileSync(dupInData, '<html><head><title>新版数据目录报告</title></head></html>', 'utf8');
  const t2 = new Date('2026-12-11T10:00:00.000Z');
  fs.utimesSync(dupInData, t2, t2);

  const dupInDocs = path.join(docsReports, 'dup-report.html');
  fs.writeFileSync(dupInDocs, '<html><head><title>旧版文档目录报告</title></head></html>', 'utf8');
  const tOld = new Date('2026-12-10T10:00:00.000Z');
  fs.utimesSync(dupInDocs, tOld, tOld);

  const mdReport = path.join(docsReports, 'plan-summary.md');
  fs.writeFileSync(mdReport, '# 方案 B 架构评审纪要\n\n正文内容', 'utf8');
  const t1 = new Date('2026-12-10T08:00:00.000Z');
  fs.utimesSync(mdReport, t1, t1);

  const ignoredFile = path.join(docsReports, 'screenshot.png');
  fs.writeFileSync(ignoredFile, Buffer.from([137, 80, 78, 71]));

  const items = listReportFiles([
    { dir: dataReports, source: 'data' },
    { dir: docsReports, source: 'docs' },
  ]);

  assert.equal(items.length, 3);
  assert.equal(items[0].filename, '588-architecture-checkup-20261211.html');
  assert.equal(items[0].title, '线上环境 架构巡检 & 诊断报告');
  assert.equal(items[0].format, 'HTML');
  assert.equal(items[0].url, '/reports/588-architecture-checkup-20261211.html');
  assert.equal(items[0].source, 'data');

  assert.equal(items[1].filename, 'dup-report.html');
  assert.equal(items[1].title, '新版数据目录报告');
  assert.equal(items[1].source, 'data');

  assert.equal(items[2].filename, 'plan-summary.md');
  assert.equal(items[2].title, '方案 B 架构评审纪要');
  assert.equal(items[2].format, 'MD');
  assert.equal(items[2].inlineUrl, '/reports/plan-summary.md?inline=1');
  assert.equal(items[2].downloadUrl, '/reports/plan-summary.md?download=1');

  fs.rmSync(tmp, { recursive: true, force: true });
});

test('extractReportTitle falls back cleanly when HTML has no title tag', () => {
  const tmp = makeTempDir();
  const h1Html = path.join(tmp, 'fallback-h1.html');
  fs.writeFileSync(h1Html, '<html><body><h1>巡检结论 <span>V2</span></h1></body></html>', 'utf8');
  assert.equal(extractReportTitle(h1Html, '.html', 'fallback-h1.html'), '巡检结论 V2');

  const barePdf = path.join(tmp, 'quarterly-audit.pdf');
  fs.writeFileSync(barePdf, '%PDF-1.4');
  assert.equal(extractReportTitle(barePdf, '.pdf', 'quarterly-audit.pdf'), 'quarterly-audit');

  fs.rmSync(tmp, { recursive: true, force: true });
});
