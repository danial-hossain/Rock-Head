import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';

const { fakeSocket } = vi.hoisted(() => {
  const handlers = new Map();
  const callbacks = {};
  const socket = {
    connected: false,
    callbacks,
    on: vi.fn((event, fn) => {
      const current = handlers.get(event) ?? [];
      handlers.set(event, [...current, fn]);
    }),
    off: vi.fn((event, fn) => {
      if (!fn) handlers.delete(event);
      else handlers.set(event, (handlers.get(event) ?? []).filter((handler) => handler !== fn));
    }),
    emit: vi.fn((event, ...args) => {
      const callback = args.at(-1);
      if (typeof callback === 'function') callbacks[event] = callback;
    }),
    serverEmit: (event, payload) => (handlers.get(event) ?? []).forEach((handler) => handler(payload)),
  };
  return { fakeSocket: socket };
});

vi.mock('./net.js', () => ({ socket: fakeSocket }));

import Leaderboard from './Leaderboard.jsx';
import ClanView from './ClanView.jsx';
import ProfileModal from './ProfileModal.jsx';

const response = (data, ok = true) => ({ ok, json: async () => data });
const user = {
  id: 8,
  username: 'tester',
  trophies_cricket: 0,
  trophies_rps: 0,
  clan: null,
};
const emptySocial = { friends: [], incoming: [], outgoing: [] };
const profileData = {
  id: 8,
  username: 'tester',
  created_at: '2026-01-01T00:00:00.000Z',
  trophies_cricket: 0,
  trophies_rps: 0,
  peak_trophies_cricket: 0,
  peak_trophies_rps: 0,
  wins_cricket: 0,
  wins_rps: 0,
  losses_cricket: 0,
  losses_rps: 0,
  ties_cricket: 0,
  ties_rps: 0,
  games: 0,
  cur_streak: 0,
  best_streak: 0,
  rankCricket: null,
  rankRps: null,
  tierCricket: null,
  tierRps: null,
  clan: null,
};

beforeEach(() => {
  Object.keys(fakeSocket.callbacks).forEach((key) => delete fakeSocket.callbacks[key]);
  fakeSocket.on.mockClear();
  fakeSocket.off.mockClear();
  fakeSocket.emit.mockClear();
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe('leaderboard page', () => {
  it('shows loading, then trophy-only rows and empty state', async () => {
    let resolveFetch;
    vi.stubGlobal('fetch', vi.fn(() => new Promise((resolve) => { resolveFetch = resolve; })));
    render(<Leaderboard me={user} />);
    expect(screen.getByText('র‍্যাংকিং লোড হচ্ছে…')).toBeTruthy();

    resolveFetch(response({
      players: [{ id: 8, username: 'tester', trophies: 135, rank: 1, tier: { id: 'silver', division: 2, label: 'Silver' }, clan: { tag: 'RH' } }],
      hasMore: false,
      myRank: { rank: 1 },
    }));
    expect(await screen.findByText('tester')).toBeTruthy();
    expect(screen.getByText('১৩৫ 🏆')).toBeTruthy();
    expect(screen.getByText('RH')).toBeTruthy();
    expect(screen.queryByText(/undefined|NaN|ম্যাচ/)).toBeNull();

    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(response({ players: [], hasMore: false, myRank: null })));
    fireEvent.click(screen.getByRole('button', { name: 'রক পেপার সিজার' }));
    await waitFor(() => expect(screen.getByText(/এই মোডে এখনো কেউ র‍্যাংকে নেই/)).toBeTruthy());
  });

  it('shows an explicit loading error', async () => {
    vi.stubGlobal('fetch', vi.fn().mockRejectedValue(new Error('offline')));
    render(<Leaderboard me={null} />);
    expect(await screen.findByText(/লিডারবোর্ড লোড করা যায়নি/)).toBeTruthy();
  });

  it('loads the next 50 players with the authenticated player rank', async () => {
    const fetchMock = vi.fn()
      .mockResolvedValueOnce(response({ players: [{ id: 1, username: 'first', trophies: 300, tier: null }], hasMore: true, myRank: { rank: 75 } }))
      .mockResolvedValueOnce(response({ players: [{ id: 2, username: 'next', trophies: 200, tier: null }], hasMore: false, myRank: { rank: 75 } }));
    vi.stubGlobal('fetch', fetchMock);
    render(<Leaderboard me={user} />);
    expect(await screen.findByText('first')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'আরও দেখো' }));
    expect(await screen.findByText('next')).toBeTruthy();
    expect(fetchMock.mock.calls[1][0]).toContain('offset=50');
    expect(fetchMock.mock.calls[1][0]).toContain('userId=8');
  });
});

describe('profile and match history page', () => {
  it('shows loading and empty match-history states', async () => {
    const pending = [];
    vi.stubGlobal('fetch', vi.fn((url) => new Promise((resolve) => pending.push({ url, resolve }))));
    render(<ProfileModal fullPage username="tester" me={user} social={emptySocial} />);
    expect(screen.getByText(/প্রোফাইল ও ম্যাচের ইতিহাস লোড হচ্ছে/)).toBeTruthy();
    await waitFor(() => expect(pending).toHaveLength(2));
    pending.forEach(({ url, resolve }) => resolve(url.includes('/api/profile/')
      ? response({ profile: profileData })
      : response({ history: [] })));
    expect(await screen.findByText('সাম্প্রতিক ২০ ম্যাচ')).toBeTruthy();
    expect(screen.getByText('এখনো কোনো ম্যাচ খেলা হয়নি।')).toBeTruthy();
  });

  it('shows an explicit profile/history request error', async () => {
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(response({}, false)));
    render(<ProfileModal fullPage username="missing" me={user} social={emptySocial} />);
    expect(await screen.findByText(/প্রোফাইল বা ম্যাচের ইতিহাস লোড করা যায়নি/)).toBeTruthy();
  });

  it('expands a dummy match row to show trophy breakdown', async () => {
    const match = {
      id: 18, result: 'win', mode: 'cricket', opponent_name: 'opponent', vs_bot: false,
      trophy_delta: 23, my_score: '24', opp_score: '18', created_at: '2026-12-01T10:00:00.000Z',
      breakdown_json: [{ label: 'বেস ট্রফি', value: '+20' }, { label: 'প্রতিপক্ষ বোনাস', value: '+3' }],
    };
    vi.stubGlobal('fetch', vi.fn((url) => Promise.resolve(url.includes('/api/profile/')
      ? response({ profile: profileData })
      : response({ history: [match] }))));
    render(<ProfileModal fullPage username="tester" me={user} social={emptySocial} />);
    await screen.findAllByText('জয়');
    const historyRow = screen.getAllByText('জয়').map((element) => element.closest('.hist-row')).find(Boolean);
    fireEvent.click(historyRow);
    expect(await screen.findByText('প্রতিপক্ষ বোনাস')).toBeTruthy();
    expect(screen.getByText('+২৩ 🏆')).toBeTruthy();
  });
});

describe('clan page', () => {
  it('shows loading, then an empty search state', async () => {
    render(<ClanView fullPage user={user} social={emptySocial} />);
    expect(screen.getByText('ক্ল্যান খোঁজা হচ্ছে…')).toBeTruthy();
    fakeSocket.serverEmit('clan:list', { clans: [] });
    expect(await screen.findByText('কোনো ক্ল্যান পাওয়া যায়নি।')).toBeTruthy();
  });

  it('shows an explicit clan request error', async () => {
    render(<ClanView fullPage user={user} social={emptySocial} />);
    fakeSocket.callbacks['clan:list']({ ok: false });
    expect(await screen.findByText(/ক্ল্যান লোড করা যায়নি/)).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'আবার চেষ্টা' }));
    expect(fakeSocket.emit).toHaveBeenCalledWith('clan:list', {}, expect.any(Function));
  });
});
