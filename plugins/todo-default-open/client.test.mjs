import { readFileSync } from 'node:fs';
import vm from 'node:vm';
import assert from 'node:assert/strict';
import test from 'node:test';

test('TodoDock assigns unique keys for duplicate content items and prefers item.id', () => {
  let loader, Component;
  const React = {
    createElement: (type, props, ...children) => ({ type, props: props || {}, children }),
    useState: initial => [initial, () => {}],
    useEffect() {},
  };
  vm.runInNewContext(readFileSync(new URL('./client.js', import.meta.url), 'utf8'), {
    window: { __ModuleLoader__: { load(value) { loader = value; } } },
  });
  const plugin = loader.factory(name => { assert.equal(name, 'react'); return React; });
  plugin.apply({
    effect: fn => fn(),
    locale: { register: () => () => {} },
    slots: { inject: (_key, fn) => fn(), register: (_options, component) => { Component = component; } },
  });
  const tree = Component({
    sessionId: 's1',
    t: key => key,
    useProjection: () => [
      { content: '复核差异', status: 'pending' },
      { content: '复核差异', status: 'completed' },
      { id: '0:复核差异', content: '复核差异', status: 'in_progress' },
      { id: 'fallback:0:复核差异', content: '复核差异', status: 'pending' },
      { id: '', content: '空ID回退', status: 'pending' },
    ],
  });
  const list = tree.children.find(child => child && child.type === 'ul');
  assert.ok(list);
  const keys = list.children.flat().map(li => li.props.key);
  assert.deepEqual(keys, ['fallback:0:复核差异', 'fallback:1:复核差异', 'id:0:复核差异', 'id:fallback:0:复核差异', 'fallback:4:空ID回退']);
  assert.equal(new Set(keys).size, 5);
});
