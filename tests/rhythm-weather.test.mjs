import test from 'node:test';
import assert from 'node:assert/strict';
import { readRhythmWeather, searchRhythmRegions, selectedRhythmRegion, validRhythmRegion } from '../server/rhythm-weather.mjs';

const sample = {regionKey:'shanghai',day:'2026-11-30',timezone:'Asia/Shanghai'};
const epoch = iso => Date.parse(iso) / 1000;
const forecast = {timezone:'Asia/Shanghai',daily:{
  time:[epoch('2026-11-29T16:00:00Z')],weather_code:[2],sunset:[epoch('2026-11-30T08:51:00Z')],
}};

test('搜索本地数据支持拼音、中文与国际名称；误填地址、同名城市和未知编号均不联网', t => {
  const fetch = t.mock.method(globalThis,'fetch',() => assert.fail('城市检索不能联网'));
  assert.equal(searchRhythmRegions('西安')[0].key,'geo-1790630');
  assert.equal(searchRhythmRegions("Xi'an")[0].key,'geo-1790630');
  assert.match(searchRhythmRegions('纽约')[0].label,/New York.*美国/);
  assert.equal(searchRhythmRegions('München')[0].key,'geo-2867714');
  assert.equal(searchRhythmRegions('拉各斯')[0].key,'lagos');
  const options = searchRhythmRegions('Springfield');
  assert(options.length > 2);
  assert.equal(new Set(options.map(row => row.label)).size,options.length);
  assert.deepEqual(selectedRhythmRegion(options[0].key),options[0]);
  assert.deepEqual(searchRhythmRegions('Baker Street'),[]);
  assert.deepEqual(searchRhythmRegions('北京长安街'),[]);
  assert.throws(() => searchRhythmRegions('123 某路 18 号'),{status:400});
  for (const key of ['geo-99999999','https://example.test','my street']) assert.equal(validRhythmRegion(key),false);
  assert.equal(validRhythmRegion('geo-1796236'),true);
  assert.equal(fetch.mock.callCount(),0);
});

test('只有选定城市才发天气请求，仅发送目录中约到十分之一度的坐标，日期与预报字段', async () => {
  const urls = [];
  const fetcher = async (url,opts) => { urls.push(url); assert.equal(opts.redirect,'error'); return Response.json(forecast); };
  assert.equal(await readRhythmWeather({...sample,regionKey:''},fetcher),null);
  assert.equal(await readRhythmWeather({...sample,regionKey:'geo-99999999'},fetcher),null);
  assert.equal(urls.length,0);
  assert.deepEqual(await readRhythmWeather(sample,fetcher),{summary:'多云或阴',regionLabel:'上海',day:sample.day,sunsetLocal:'16:51'});
  assert.equal(urls.length,1);
  assert.equal(urls[0].origin,'https://api.open-meteo.com');
  assert.deepEqual(Object.fromEntries(urls[0].searchParams),{latitude:'31.2',longitude:'121.5',start_date:sample.day,
    end_date:sample.day,timezone:'auto',timeformat:'unixtime',daily:'weather_code,sunset'});
  const elsewhere = await readRhythmWeather({...sample,timezone:'Pacific/Honolulu'},fetcher);
  assert.equal(elsewhere.sunsetDate,'2026-11-29');
  assert.equal(elsewhere.sunsetLocal,'22:51');
  assert.equal(urls[0].href,urls[1].href);
});

test('无日落、失联、供应商错日、未知天气码保留缺数状态',async () => {
  assert.equal(await readRhythmWeather(sample,async () => new Response('',{status:503})),null);
  assert.equal(await readRhythmWeather(sample,async () => {throw Error('offline');}),null);
  const data = daily => () => Response.json({...forecast,daily:{...forecast.daily,...daily}});
  assert.equal(await readRhythmWeather(sample,data({time:[0]})),null);
  const polar = await readRhythmWeather(sample,data({sunset:[null],weather_code:[null]}));
  assert.equal(polar.sunsetLocal,null);
  assert.equal(polar.summary,'天气概况暂缺');
});
