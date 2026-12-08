import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { filterPeople, PeoplePicker, type Person } from '../../components/PeoplePicker';
import assert from 'node:assert/strict';

// The one picker: kind + query filtering, hidden inputs for the form, the empty option and `required`.
const people: Person[] = [
  { id: 'a1', name: 'Builder', kind: 'claude' },
  { id: 'a2', name: 'Reviewer', kind: 'codex', hint: 'fable' },
  { id: 'h1', name: 'Malachi', kind: 'human' },
];
const ids = (ps: Person[]) => ps.map((p) => p.id);
assert.deepEqual(ids(filterPeople(people, 'agents', '')), ['a1', 'a2']);
assert.deepEqual(ids(filterPeople(people, 'humans', '')), ['h1']);
assert.deepEqual(ids(filterPeople(people, 'both', 'FAB')), ['a2'], 'query matches the hint, case-insensitive');
assert.deepEqual(ids(filterPeople(people, 'both', ' mal ')), ['h1']);

const render = (props: Record<string, unknown>) => renderToStaticMarkup(createElement(PeoplePicker, { label: 'Who', name: 'who', options: people, ...props }));
const multi = render({ multiple: true, defaultValue: ['a1', 'h1'], required: true });
assert.match(multi, /type="hidden" name="who" value="a1"/);
assert.match(multi, /type="hidden" name="who" value="h1"/);
assert.doesNotMatch(multi, /required/, 'something picked: the search box no longer blocks submit');
assert.match(render({ required: true }), /required/, 'nothing picked: required blocks submit');
assert.match(render({ emptyOption: 'A new agent' }), /type="hidden" name="who" value=""/, 'the empty option is the default');
