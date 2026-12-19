import test from 'node:test';
import assert from 'node:assert/strict';

globalThis.window ??= {};
globalThis.location ??= { protocol: 'http:', origin: 'http://localhost', href: 'http://localhost/', hash: '', search: '' };

import { loadStoredPlan, saveStoredPlan } from '../src/ha.js';

test('loadStoredPlan prefers house3d/plan/get when the integration is present', async () => {
  const calls = [];
  const plan = { name: 'From Store', rooms: [] };
  globalThis.window.__HASS__ = {
    callWS: async (msg) => {
      calls.push(msg.type);
      if (msg.type === 'house3d/plan/get') return { plan, version: 'abc123' };
      throw new Error('should not fall back');
    },
  };
  try {
    assert.deepEqual(await loadStoredPlan(), plan);
    assert.deepEqual(calls, ['house3d/plan/get']);
  } finally {
    delete globalThis.window.__HASS__;
  }
});

test('loadStoredPlan falls back to legacy lovelace/config when integration is absent', async () => {
  const calls = [];
  const plan = { name: 'From Legacy', rooms: [] };
  globalThis.window.__HASS__ = {
    callWS: async (msg) => {
      calls.push(msg.type);
      if (msg.type === 'house3d/plan/get') throw { code: 'unknown_command' };
      if (msg.type === 'lovelace/config' && msg.url_path === 'house3d-data') return { house3d_plan: plan };
      return null;
    },
  };
  try {
    assert.deepEqual(await loadStoredPlan(), plan);
    assert.deepEqual(calls, ['house3d/plan/get', 'lovelace/config']);
  } finally {
    delete globalThis.window.__HASS__;
  }
});

test('saveStoredPlan prefers house3d/plan/save and falls back only on unknown_command', async () => {
  const calls = [];
  const plan = { name: 'Saved', rooms: [] };
  globalThis.window.__HASS__ = {
    user: { is_admin: true, name: 'Admin' },
    callWS: async (msg) => {
      calls.push(msg.type);
      if (msg.type === 'house3d/plan/save') return { version: 'v1' };
      throw new Error('unexpected call');
    },
  };
  try {
    await saveStoredPlan(plan);
    assert.deepEqual(calls, ['house3d/plan/save']);
  } finally {
    delete globalThis.window.__HASS__;
  }

  // Fallback when integration command is not registered
  const fallbackCalls = [];
  globalThis.window.__HASS__ = {
    user: { is_admin: true, name: 'Admin' },
    callWS: async (msg) => {
      fallbackCalls.push(msg.type);
      if (msg.type === 'house3d/plan/save') throw { code: 'unknown_command' };
      if (msg.type === 'lovelace/config') return { house3d_plan: { name: 'Prev' } };
      if (msg.type === 'lovelace/config/save') return {};
    },
  };
  try {
    await saveStoredPlan(plan);
    assert.deepEqual(fallbackCalls, ['house3d/plan/save', 'lovelace/config', 'lovelace/config/save']);
  } finally {
    delete globalThis.window.__HASS__;
  }

  // Non-unknown_command errors must surface instead of silently falling back
  globalThis.window.__HASS__ = {
    user: { is_admin: true, name: 'Admin' },
    callWS: async (msg) => {
      if (msg.type === 'house3d/plan/save') throw { code: 'unauthorized', message: 'denied' };
      throw new Error('should not fall back');
    },
  };
  try {
    await assert.rejects(() => saveStoredPlan(plan), { code: 'unauthorized' });
  } finally {
    delete globalThis.window.__HASS__;
  }
});

test('multi-plan ?plan=<id> passes plan_id and does not bleed legacy house3d-data', async () => {
  const seen = [];
  const studio = { name: 'Studio', rooms: [] };
  globalThis.location.search = '?plan=studio';
  globalThis.window.__HASS__ = {
    user: { is_admin: true, name: 'Admin' },
    callWS: async (msg) => {
      seen.push(msg);
      if (msg.type === 'house3d/plan/get' && msg.plan_id === 'studio') return { plan: null };
      if (msg.type === 'house3d/plan/save' && msg.plan_id === 'studio') return { version: 'v2' };
      throw new Error(`unexpected call: ${JSON.stringify(msg)}`);
    },
  };
  try {
    // Unsaved secondary plan must return null instead of falling back to legacy default plan
    assert.equal(await loadStoredPlan(), null);
    await saveStoredPlan(studio);
    assert.deepEqual(seen.map((m) => [m.type, m.plan_id]), [
      ['house3d/plan/get', 'studio'],
      ['house3d/plan/save', 'studio'],
    ]);
  } finally {
    globalThis.location.search = '';
    delete globalThis.window.__HASS__;
  }
});
