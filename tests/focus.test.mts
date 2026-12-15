import { test } from 'node:test';
import assert from 'node:assert/strict';

import { readFocusResponses, planFocus } from '../src/services/detector/focus.ts';
import { chooseFocusTiles, supportsFocus } from '../src/services/detector/focusRefine.ts';

const frame = { left: 0, top: 160, side: 640 };
const seed = { x: 85, y: 200, width: 41, height: 38, four: .17, three: .01 };
const zoom = { ...seed, four: .45 };

test('read six channels with the actual crop offset and keep a nearby three', () => {
  const raw = new Float32Array([.25,.5, .75,.5, .0625,.0625, .0625,.0625, .125,0, 0,.5]);
  const data = readFocusResponses(raw, frame);
  assert.deepEqual(data[0], { x: 160, y: 640, width: 40, height: 40, four: .125, three: 0 });
  assert.equal(data[1].three, .5);
  assert.throws(() => readFocusResponses(new Float32Array(5), frame));
});

test('no added crop for empty, malformed, large or three-dominant signals', () => {
  assert.deepEqual(chooseFocusTiles([], frame), []);
  for (const change of [{four: NaN}, {x: -1}, {y: 900}, {three: .8}, {width: 132}, {four: .0001}]) {
    assert.deepEqual(chooseFocusTiles([{...seed, ...change}], frame), []);
  }
});

test('each clover casts one vote, with a second crop available for distant peaks', () => {
  const second = {...seed, x: 590, y: 749, four: .28};
  const hints = [...Array(100).fill(seed), second];
  const before = structuredClone(hints);
  const plan = chooseFocusTiles(hints,frame);
  assert.deepEqual(plan,[{left:213, top:373,side:427},{left:0,top:160,side:427}]);
  assert.deepEqual(hints,before);
  assert.deepEqual(chooseFocusTiles([seed],frame),plan.slice(1));
  assert.ok(planFocus(hints,640,960).length <= 2);
});

test('odd and landscape windows stay within the original crop', () => {
  const landscape = {left: 233, top: 0, side: 641};
  const hints = Array.from({length: 60}, (_,i) => ({...seed,x: 255+i*10, y: (i*145)%640}));
  const plan = chooseFocusTiles(hints,landscape);
  assert.equal(plan.length,2);
  for (const {left,top,side} of plan) {
    assert.ok(left>=233 && top>=0 && left+side<=874 && top+side<=641);
  }
});

test('a new detection needs strong local four-leaf support and the same scale', () => {
  assert.equal(supportsFocus(zoom,[seed],640),true);
  assert.equal(supportsFocus(zoom,[{...seed,three:.08}],640),false);
  assert.equal(supportsFocus(zoom,[{...seed,four:.09}],640),false);
  assert.equal(supportsFocus(zoom,[{...seed,x:145}],640),false);
  assert.equal(supportsFocus(zoom,[{...seed,width:120}],640),false);
  assert.equal(supportsFocus(zoom,[seed,{...seed,four:0,three:.2}],640),false);
  assert.equal(supportsFocus(zoom,[seed,{...seed,x:240,four:0,three:.2}],640),true);
});

test('an anchor or a large zoom hit alone can never promote a box', () => {
  assert.equal(supportsFocus(seed,[seed],640),false);
  assert.equal(supportsFocus(zoom,[],640),false);
  assert.equal(supportsFocus({...zoom,width:52},[seed],640),false);
  assert.equal(supportsFocus({...zoom,four:NaN},[seed],640),false);
});

test('a weak background three is still allowed to veto a ten-to-one decision', () => {
  const raw = new Float32Array([.25,.25, .75,.75, .0625,.0625, .0625,.0625, .12,.0005, .005,.08]);
  const hints = readFocusResponses(raw, frame);
  assert.equal(hints.length, 2);
  assert.equal(supportsFocus({...hints[0], four: .45},hints,640), false);
});
