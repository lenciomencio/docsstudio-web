import { describe, it, expect, vi } from 'vitest';
import { Drive, GOOGLE_WORKSPACE_EXPORTS, importDriveFile, isGoogleWorkspaceMime, workspaceExportInfo } from '../src/sync/drive';

describe('Phase 1: Google Workspace Drive auto-detect & export', () => {
  it('maps Google Sheets, Docs, and Slides MIME types to Office formats', () => {
    expect(isGoogleWorkspaceMime('application/vnd.google-apps.spreadsheet')).toBe(true);
    expect(workspaceExportInfo('application/vnd.google-apps.spreadsheet')?.ext).toBe('xlsx');
    expect(workspaceExportInfo('application/vnd.google-apps.document')?.ext).toBe('docx');
    expect(workspaceExportInfo('application/vnd.google-apps.presentation')?.ext).toBe('pptx');
    expect(isGoogleWorkspaceMime('application/pdf')).toBe(false);
    expect(Object.keys(GOOGLE_WORKSPACE_EXPORTS)).toHaveLength(3);
  });

  it('calls /files/{id}/export?mimeType=... for Google Sheets and appends .xlsx', async () => {
    const fakeBytes = new Uint8Array([0x50, 0x4b, 0x03, 0x04]);
    const fetchMock = vi.fn().mockResolvedValue(new Response(fakeBytes, { status: 200 }));
    vi.stubGlobal('fetch', fetchMock);
    try {
      const drive = new Drive(async () => 'tok123');
      const res = await importDriveFile(drive, {
        id: 'sheet-1',
        name: 'Budzet 2026',
        mimeType: 'application/vnd.google-apps.spreadsheet',
        version: '1',
      });
      expect(res.ext).toBe('xlsx');
      expect(res.filename).toBe('Budzet 2026.xlsx');
      expect(Array.from(res.bytes)).toEqual([0x50, 0x4b, 0x03, 0x04]);
      const calledUrl = String(fetchMock.mock.calls[0][0]);
      expect(calledUrl).toContain('/files/sheet-1/export?');
      expect(calledUrl).toContain(encodeURIComponent('application/vnd.openxmlformats-officedocument.spreadsheetml.sheet'));
    } finally {
      vi.unstubAllGlobals();
    }
  });
});
