import { describe, expect, it } from 'vitest';
import { toLobbyDto } from './tables';

type TableRow = Parameters<typeof toLobbyDto>[0];
const table = (status: TableRow['status']) => ({ id: 't', name: 'T', roomType: 'official', status, liveSeated: 0 }) as TableRow;

describe('toLobbyDto', () => {
  it('says a table is over once its room has finished, not while its last hand may still be played', () => {
    expect(toLobbyDto(table('open'))).toMatchObject({ status: 'open', over: false });
    expect(toLobbyDto(table('closing'))).toMatchObject({ status: 'closed', over: false });
    expect(toLobbyDto(table('closed'))).toMatchObject({ status: 'closed', over: true });
  });
});
