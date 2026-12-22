// 工具调用解析契约测试（独立实现，不含第三方源码）
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { parseToolCalls, stripMarkers, repairJson, repairInvalidBackslashes, repairUnquotedKeys, normTag } from '../server/tool-call-parser.mjs';

test('标记内 JSON 数组：保留剩余文本', () => {
  const out = parseToolCalls('前文<|tool▁calls▁begin|>[{"name":"get_weather","arguments":{"city":"北京"}}]<|tool▁calls▁end|>后文');
  assert.deepEqual(out.calls, [{ name: 'get_weather', arguments: '{"city":"北京"}' }]);
  assert.equal(out.remaining, '前文后文');
});

test('标记内单对象与 function/rest 参数形态', () => {
  const solo = parseToolCalls('<|tool_call_begin|>{"name":"solo","arguments":{"q":"天气"}}<|tool_call_end|>');
  assert.equal(solo.calls[0].name, 'solo');
  const fn = parseToolCalls('<tool_call>{"function":{"name":"f","arguments":"{\\"a\\":1}"}}</tool_call>');
  assert.equal(fn.calls[0].arguments, '{"a":1}');
  const rest = parseToolCalls('<|tool▁calls▁begin|>[{"name":"rest_only","a":1,"b":2}]<|tool▁calls▁end|>');
  assert.equal(rest.calls[0].arguments, '{"a":1,"b":2}');
});

test('空数组与无有效调用返回 null', () => {
  assert.equal(parseToolCalls('<|tool▁calls▁begin|>[]<|tool▁calls▁end|>'), null);
  assert.equal(parseToolCalls('<|tool▁calls▁begin|>[{"name":"","arguments":{}}]<|tool▁calls▁end|>'), null);
  assert.equal(parseToolCalls(''), null);
  assert.equal(parseToolCalls(null), null);
});

test('XML invoke 与参数 JSON 归一', () => {
  const out = parseToolCalls('<invoke name="get_weather"><parameter name="city">北京</parameter><parameter name="n">3</parameter><parameter name="ok">true</parameter></invoke>');
  assert.equal(out.calls[0].name, 'get_weather');
  assert.deepEqual(JSON.parse(out.calls[0].arguments), { city: '北京', n: 3, ok: true });
});

test('XML invoke 截断容错（缺少闭合标签）', () => {
  const out = parseToolCalls('<invoke name="trunc"><parameter name="a">1');
  assert.equal(out.calls[0].name, 'trunc');
  assert.deepEqual(JSON.parse(out.calls[0].arguments), { a: 1 });
});

test('DSML 装饰标签归一', () => {
  const out = parseToolCalls('<|DSML|><invoke name="dsml_tool"><parameter name="x">1</parameter></invoke>');
  assert.equal(out.calls[0].name, 'dsml_tool');
  const out2 = parseToolCalls('<||DSML|| invoke name="dsml2"><||DSML|| parameter name="x">2</||DSML|| parameter></||DSML|| invoke>');
  assert.equal(out2.calls[0].name, 'dsml2');
  assert.deepEqual(JSON.parse(out2.calls[0].arguments), { x: 2 });
});

test('代码块内的标记不算调用', () => {
  assert.equal(parseToolCalls('```\n<|tool▁calls▁begin|>[{"name":"x","arguments":{}}]<|tool▁calls▁end|>\n```'), null);
});

test('JSON 修复：非法反斜杠与未加引号 key', () => {
  assert.equal(repairJson('{"p":"a\\qb"}'), '{"p":"a\\\\qb"}');
  assert.equal(repairJson('{ name:"x" }'), '{ "name":"x" }');
  assert.equal(repairJson('{"nested":{inner:1}}'), '{"nested":{"inner":1}}');
  assert.equal(repairJson('not json'), null);
  assert.equal(repairJson(''), null);
});

test('JSON 修复：字符串内的逗号/冒号不被误改', () => {
  const fixed = repairJson('{a:"x,y:z"}');
  assert.ok(fixed);
  assert.deepEqual(JSON.parse(fixed), { a: 'x,y:z' });
});

test('repairInvalidBackslashes / repairUnquotedKeys 单独可用', () => {
  assert.equal(repairInvalidBackslashes('a\\q'), 'a\\\\q');
  assert.equal(repairInvalidBackslashes('a\\n'), 'a\\n');
  assert.equal(repairUnquotedKeys('{a:1,b:2}'), '{"a":1,"b":2}');
  assert.equal(repairUnquotedKeys('{a:1, b :2}'), '{"a":1, b :2}');
});

test('stripMarkers 清理残留标记', () => {
  assert.equal(stripMarkers('正文<|tool▁calls▁begin|>xxx<|tool▁calls▁end|>'), '正文xxx');
  assert.equal(stripMarkers('<tool_calls>x</tool_calls>'), 'x');
  assert.equal(stripMarkers(null), null);
});

test('normTag 归一全角/下划线标记', () => {
  assert.equal(normTag('<|tool▁calls▁begin|>'), '<|tool_calls_begin|>');
  assert.equal(normTag('a｜b'), 'a|b');
});

test('自定义 starts / ends 生效', () => {
  const out = parseToolCalls('@@[{"name":"custom","arguments":{}}]##', { starts: ['@@'], ends: ['##'] });
  assert.equal(out.calls[0].name, 'custom');
  assert.equal(parseToolCalls('@@[{"name":"custom","arguments":{}}]##'), null);
});
