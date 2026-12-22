import { test } from 'node:test';
import assert from 'node:assert/strict';
import { SIDEBAR, clampWidth, storedWidth, keyWidth } from '../src/renderer/sidebar.js';

test('側欄寬度限制在範圍內', () => {
  assert.equal(clampWidth(50), SIDEBAR.min);
  assert.equal(clampWidth(9999), SIDEBAR.max);
  assert.equal(clampWidth(300.6), 301);
});

test('沒存過或存了壞值時用預設寬度', () => {
  for (const raw of [null, '', 'abc', 'NaN']) assert.equal(storedWidth(raw), SIDEBAR.initial);
  assert.equal(storedWidth('360'), 360);
  assert.equal(storedWidth('2000'), SIDEBAR.max);
});

test('側欄上限隨視窗寬度收窄，主區至少保留 MAIN_MIN', () => {
  assert.equal(clampWidth(9999, 900), 900 - SIDEBAR.mainMin);
  assert.equal(clampWidth(300, 900), 300);
  assert.equal(clampWidth(9999, 2000), SIDEBAR.max);
  assert.equal(clampWidth(300, 400), SIDEBAR.min);
  assert.equal(keyWidth(300, 'End', false, 900), 900 - SIDEBAR.mainMin);
  assert.equal(keyWidth(900 - SIDEBAR.mainMin, 'ArrowRight', false, 900), 900 - SIDEBAR.mainMin);
});

test('鍵盤調整：方向鍵、Shift 加大步距、Home／End 到兩端，其他鍵不處理', () => {
  assert.equal(keyWidth(300, 'ArrowRight'), 300 + SIDEBAR.step);
  assert.equal(keyWidth(300, 'ArrowLeft', true), 300 - SIDEBAR.step * 4);
  assert.equal(keyWidth(SIDEBAR.min, 'ArrowLeft'), SIDEBAR.min);
  assert.equal(keyWidth(300, 'Home'), SIDEBAR.min);
  assert.equal(keyWidth(300, 'End'), SIDEBAR.max);
  assert.equal(keyWidth(300, 'Enter'), null);
});
