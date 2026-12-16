import { describe, it, expect } from 'vitest';
import { Engine, displayValue, colToIndex, indexToCol, parseLiteral } from '../src/core/formula';
import { shiftSheet, SheetModel } from '../src/core/xlsxio';

const eng = (cells: Record<string, string>, extra: { name: string; cells: Record<string, string> }[] = []) => new Engine([{ name: 'List1', cells }, ...extra]);

describe('formula engine', () => {
  it('column helpers', () => {
    expect(colToIndex('A')).toBe(0); expect(colToIndex('Z')).toBe(25); expect(colToIndex('AA')).toBe(26);
    expect(indexToCol(0)).toBe('A'); expect(indexToCol(27)).toBe('AB'); expect(indexToCol(701)).toBe('ZZ');
  });
  it('literals incl. decimal comma and percent', () => {
    expect(parseLiteral('3,5')).toBe(3.5); expect(parseLiteral('10%')).toBe(0.1); expect(parseLiteral('abc')).toBe('abc'); expect(parseLiteral('')).toBe(null);
  });
  it('arithmetic and precedence', () => {
    const e = eng({ A1: '=1+2*3', A2: '=(1+2)*3', A3: '=2^3^2', A4: '=-2^2', A5: '=10/4', A6: '=50%*8', A7: '=1/0' });
    expect(e.get('List1', 'A1')).toBe(7); expect(e.get('List1', 'A2')).toBe(9);
    expect(e.get('List1', 'A3')).toBe(64); expect(e.get('List1', 'A4')).toBe(4);
    expect(e.get('List1', 'A5')).toBe(2.5); expect(e.get('List1', 'A6')).toBe(4);
    expect(displayValue(e.get('List1', 'A7'))).toBe('#DIV/0!');
  });
  it('cell refs, ranges, SUM/AVERAGE/MIN/MAX/COUNT', () => {
    const e = eng({ A1: '10', A2: '20', A3: '30,5', A4: 'tekst', B1: '=A1+A2', B2: '=SUM(A1:A3)', B3: '=AVERAGE(A1:A2)', B4: '=MIN(A1:A3)', B5: '=MAX(A1:A3)', B6: '=COUNT(A1:A4)', B7: '=COUNTA(A1:A4)', B8: '=SUM(A1;A2;5)', B9: '=$A$1*2' });
    expect(e.get('List1', 'B1')).toBe(30); expect(e.get('List1', 'B2')).toBe(60.5); expect(e.get('List1', 'B3')).toBe(15);
    expect(e.get('List1', 'B4')).toBe(10); expect(e.get('List1', 'B5')).toBe(30.5); expect(e.get('List1', 'B6')).toBe(3);
    expect(e.get('List1', 'B7')).toBe(4); expect(e.get('List1', 'B8')).toBe(35); expect(e.get('List1', 'B9')).toBe(20);
  });
  it('chained dependencies and live update', () => {
    const cells: Record<string, string> = { A1: '2', A2: '=A1*10', A3: '=A2+1' };
    const e = eng(cells);
    expect(e.get('List1', 'A3')).toBe(21);
    cells.A1 = '5'; e.invalidate();
    expect(e.get('List1', 'A3')).toBe(51);
  });
  it('cycles produce #CIRC!', () => {
    const e = eng({ A1: '=B1', B1: '=A1' });
    expect(displayValue(e.get('List1', 'A1'))).toBe('#CIRC!');
  });
  it('IF, comparisons, text, ROUND, cross-sheet', () => {
    const e = eng({ A1: '7', B1: '=IF(A1>5,"veliko","malo")', B2: '=ROUND(2/3,2)', B3: '="Zbir: "&SUM(A1,3)', B4: '=List2!A1*2', B5: "='Moj list'!B2+1", B6: '=A1<>7', B7: '=NEPOZNATO(1)', B8: '=SUM(A1' },
      [{ name: 'List2', cells: { A1: '21' } }, { name: 'Moj list', cells: { B2: '1' } }]);
    expect(e.get('List1', 'B1')).toBe('veliko'); expect(e.get('List1', 'B2')).toBe(0.67);
    expect(e.get('List1', 'B3')).toBe('Zbir: 10'); expect(e.get('List1', 'B4')).toBe(42); expect(e.get('List1', 'B5')).toBe(2);
    expect(e.get('List1', 'B6')).toBe(false);
    expect(displayValue(e.get('List1', 'B7'))).toBe('#NAME?'); expect(displayValue(e.get('List1', 'B8'))).toBe('#ERROR!');
  });
  it('empty cells count as 0, text in arithmetic is #VALUE!', () => {
    const e = eng({ A1: '=Z99+1', A2: 'x', A3: '=A2*2' });
    expect(e.get('List1', 'A1')).toBe(1); expect(displayValue(e.get('List1', 'A3'))).toBe('#VALUE!');
  });
  it('insert/delete rows shift references', () => {
    const sheets: SheetModel[] = [{ name: 'List1', cells: { A1: '1', A2: '2', A3: '=SUM(A1:A2)', B1: '=A2*2' } }];
    shiftSheet(sheets, 'List1', 'row', 1, 1); // insert row before row 2
    expect(sheets[0].cells).toMatchObject({ A1: '1', A3: '2', A4: '=SUM(A1:A3)', B1: '=A3*2' });
    expect(new Engine(sheets).get('List1', 'A4')).toBe(3);
    shiftSheet(sheets, 'List1', 'col', 0, -1); // delete column A
    expect(sheets[0].cells.A1).toBe('=#REF!*2');
  });
});
