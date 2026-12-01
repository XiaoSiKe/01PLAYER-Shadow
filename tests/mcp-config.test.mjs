import assert from 'node:assert/strict';
import test from 'node:test';
import { parseMcpConfig, addMcpEndpoints } from '../shared/mcp-config.js';

test('MCP URL and JSON produce the same remote endpoint without evaluating command configurations', () => {
  const endpoint={name:'知识库',url:'https://example.com/mcp'};
  assert.deepEqual(parseMcpConfig(JSON.stringify(endpoint)),[endpoint]);
  const data=JSON.stringify({mcpServers:{知识库:{type:'http',url:endpoint.url}}});
  assert.deepEqual(parseMcpConfig(data),[endpoint]);
  assert.throws(()=>addMcpEndpoints([endpoint],parseMcpConfig(data)));
  for (const row of [{command:'npx',args:['package']},{url:endpoint.url,headers:{Authorization:'secret'}},{url:'http://example.com'},{url:'https://a:b@example.org'},{url:'https://example.com?key=x'}])
    assert.throws(()=>parseMcpConfig(JSON.stringify({mcpServers:{a:row}})));
  assert.throws(()=>parseMcpConfig('{"mcpServers":{}}'));
});
