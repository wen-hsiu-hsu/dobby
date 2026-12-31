import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { seedActivity, seedMembers, seedSeason, useTestDatabase } from '../../../test-utils/database.js';
import * as activityRepo from '../activity-repository.js';
import { query } from '../pool.js';
import * as seasonRepo from '../season-repository.js';
import * as transactionRepo from '../transaction-repository.js';

useTestDatabase();

const seedPeople = () =>
  seedMembers(
    { name: 'Amy', lineUserId: 'u-amy', lineDisplayName: '艾米' },
    { name: 'Ben' },
    { lineUserId: 'u-cat', lineDisplayName: '小貓' },
  );

describe('season repository', () => {
  it('returns the season with its members in join order, or null when there is no such season', async () => {
    await seedPeople();
    await seedSeason({
      name: '2027-Q1', courts: 3, guestFee: 190, location: '球館', weekCounts: 12.5, courtPricePerHour: 400,
      actualFeePerPerson: 2600, members: ['Ben', '小貓', 'Amy'],
    });

    expect(await seasonRepo.findByName('2027-Q1')).toEqual({
      id: 1,
      name: '2027-Q1',
      courts: 3,
      guestFee: 190,
      location: '球館',
      weekCounts: 12.5,
      courtPricePerHour: 400,
      actualFeePerPerson: 2600,
      refundPerPerson: null,
      balance: null,
      totalPrice: 30000,
      members: [
        { memberId: 2, name: 'Ben', lineName: null },
        { memberId: 3, name: '小貓', lineName: '小貓' },
        { memberId: 1, name: 'Amy', lineName: '艾米' },
      ],
    });
    expect(await seasonRepo.findByName('2027-Q2')).toBeNull();
  });

  it('computes the court fee exactly when the rental count has a fraction', async () => {
    await seedSeason({ name: '2027-Q1', courts: 2, weekCounts: 12.6, courtPricePerHour: 450 });

    expect((await seasonRepo.findByName('2027-Q1'))?.totalPrice).toBe(22680);
  });
});

describe('activity repository', () => {
  it('names guests after their host and lists both rosters in the order they were added', async () => {
    await seedPeople();
    await seedSeason({ name: '2027-Q1', members: ['Amy', 'Ben'] });
    await seedActivity({
      date: '2027-01-02',
      courts: 3,
      guests: [['Amy'], ['小貓'], ['Amy', 2], ['小貓', 2]],
      absentees: ['Ben', 'Amy'],
    });

    expect(await activityRepo.findByDate('2027-01-02')).toEqual({
      date: '2027-01-02',
      isPaused: false,
      courts: 3,
      guests: ['Amy的朋友', '小貓', 'Amy的朋友 (2)', '小貓 (2)'],
      absentees: ['Ben', 'Amy'],
    });
    expect(await activityRepo.findByDate('2027-01-09')).toBeNull();
  });

  it('decides「的朋友」by the season of the activity date, not by any other season', async () => {
    await seedPeople();
    await seedSeason({ name: '2026-Q4', members: ['Amy'] });
    await seedSeason({ name: '2027-Q1', members: ['Ben'] });
    await seedActivity({ date: '2027-01-02', guests: [['Amy'], ['Ben']] });

    expect((await activityRepo.findByDate('2027-01-02'))?.guests).toEqual(['Amy', 'Ben的朋友']);
  });

  it("lists a season's play dates in date order, leaving out paused weeks and other seasons", async () => {
    const q1 = await seedSeason({ name: '2027-Q1' });
    const q2 = await seedSeason({ name: '2027-Q2' });
    await seedActivity({ date: '2027-02-06', seasonId: q1 });
    await seedActivity({ date: '2027-01-02', seasonId: q1 });
    await seedActivity({ date: '2027-01-09', seasonId: q1, paused: true });
    await seedActivity({ date: '2027-04-03', seasonId: q2 });
    await seedActivity({ date: '2027-01-16' });

    expect(await activityRepo.findPlayDates(q1)).toEqual(['2027-01-02', '2027-02-06']);
  });
});

describe('unpaid members', () => {
  const fixture = (name: string) => readFileSync(new URL(`../../../../db/fixtures/${name}`, import.meta.url), 'utf8');

  it('lists exactly the names the admin unpaid page lists, from the shared fixture', async () => {
    await query(fixture('owe-cases.sql'));

    const names = await transactionRepo.findUnpaidNames();

    expect([...names].sort()).toEqual([...JSON.parse(fixture('owe-cases.expected.json')).unpaid].sort());
  });

  it('lists each person once, in the order their member rows were created', async () => {
    await seedPeople();
    await seedSeason({ name: '2026-Q4', members: ['小貓', 'Amy'] });
    await seedSeason({ name: '2027-Q1', members: ['Ben', 'Amy'] });

    expect(await transactionRepo.findUnpaidNames()).toEqual(['Amy', 'Ben', '小貓']);
  });
});
