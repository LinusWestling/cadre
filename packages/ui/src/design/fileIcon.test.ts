import { expect, it } from 'vitest';
import { fileIconType } from './fileIcon.ts';

it('distinguishes Office formats and groups spreadsheets with CSV', () => {
  expect(fileIconType('office', 'report.DOCX')).toBe('word');
  expect(fileIconType('office', 'slides.pptx')).toBe('slides');
  expect(fileIconType('office', 'sheet.xlsx')).toBe('sheet');
  expect(fileIconType('csv', 'prices.csv')).toBe('sheet');
  expect(fileIconType('office', 'unknown')).toBe('file');
  expect(fileIconType('unknown', 'unknown')).toBe('file');
  expect(fileIconType('svg', 'drawing.svg')).toBe('svg');
});
