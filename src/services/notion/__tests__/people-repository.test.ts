import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { notionGet, notionPost } from '../notion-fetch.js';
import { findNamesByPageIds, findPageIdByName } from '../people-repository.js';

vi.mock('../notion-fetch.js');

const notionPostMock = vi.mocked(notionPost);
const notionGetMock = vi.mocked(notionGet);

function personPage(id: string, name: string) {
  return { id, properties: { Name: { type: 'title', title: [{ plain_text: name }] } } };
}

beforeEach(() => {
  vi.resetAllMocks();
});

describe('findPageIdByName', () => {
  it('queries the People DB by exact title and returns the page id', async () => {
    notionPostMock.mockResolvedValue({ results: [personPage('p1', 'Alice')] });

    expect(await findPageIdByName('Alice')).toBe('p1');
    expect(notionPostMock).toHaveBeenCalledWith(`/databases/${process.env['NOTION_DB_PEOPLE']}/query`, {
      filter: { property: 'Name', title: { equals: 'Alice' } },
    });
  });

  it('is null when there is no such page', async () => {
    notionPostMock.mockResolvedValue({ results: [] });

    expect(await findPageIdByName('Alice')).toBeNull();
  });

  it('does not take a page whose name differs only in case', async () => {
    notionPostMock.mockResolvedValue({ results: [personPage('p1', 'Alice')] });

    expect(await findPageIdByName('alice')).toBeNull();
  });
});

describe('findNamesByPageIds', () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  it('GETs one page at a time, 400ms apart, keeping the given order', async () => {
    vi.useFakeTimers();
    notionGetMock.mockImplementation(async (path: string) =>
      path === '/pages/p1' ? personPage('p1', 'Alice') : personPage('p2', 'Bob'),
    );

    const pending = findNamesByPageIds(['p2', 'p1']);
    await vi.advanceTimersByTimeAsync(399);
    expect(notionGetMock).toHaveBeenCalledTimes(1);

    await vi.advanceTimersByTimeAsync(1);

    expect(await pending).toEqual(['Bob', 'Alice']);
  });

  it('makes no Notion call for an empty list', async () => {
    expect(await findNamesByPageIds([])).toEqual([]);
    expect(notionGetMock).not.toHaveBeenCalled();
  });
});
