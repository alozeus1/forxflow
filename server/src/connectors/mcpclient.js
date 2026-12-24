// "MCP server" connector — ForxFlow as an MCP *client*. Connect any remote MCP server (Streamable HTTP):
// the AWS MCP Server (SigV4 with the instance role or keys), AWS-hosted AgentCore MCP servers, GitHub's MCP,
// your own agents, or another ForxFlow. Use its tools from workflows and give them to the AI Agent.
import { F } from './registry.js';
import { mcpClient } from '../lib/mcpClient.js';

export const mcp = {
  id: 'mcp', name: 'MCP server', category: 'AI', icon: 'plug-zap', color: '#0f766e',
  description: 'Call tools on any MCP server — AWS MCP Server, AgentCore, GitHub, internal agents — from workflows and AI agents.',
  docsUrl: 'https://docs.aws.amazon.com/aws-mcp/latest/userguide/getting-started-aws-mcp-server.html',
  auth: {
    type: 'custom',
    fields: [
      F.str('url', 'MCP endpoint URL', { required: true, placeholder: 'https://aws-mcp.us-east-1.api.aws/mcp', help: 'Streamable HTTP endpoint. AWS MCP Server regions: us-east-1, eu-central-1 (check AWS docs for more).' }),
      F.sel('authType', 'Authentication', [{ value: 'awsSigv4', label: 'AWS SigV4 (AWS MCP Server, AgentCore)' }, { value: 'bearer', label: 'Bearer token' }, { value: 'header', label: 'Custom header' }, { value: 'none', label: 'None' }], { default: 'bearer' }),
      F.pw('token', 'Bearer token', { showIf: { authType: 'bearer' } }),
      F.str('headerName', 'Header name', { showIf: { authType: 'header' } }), F.pw('headerValue', 'Header value', { showIf: { authType: 'header' } }),
      F.sel('awsAuthMethod', 'AWS credentials', [{ value: 'role', label: 'IAM role of this server (recommended)' }, { value: 'keys', label: 'Access keys' }], { default: 'role', showIf: { authType: 'awsSigv4' } }),
      F.str('accessKeyId', 'Access key ID', { showIf: { awsAuthMethod: 'keys' } }), F.pw('secretAccessKey', 'Secret access key', { showIf: { awsAuthMethod: 'keys' } }), F.pw('sessionToken', 'Session token (optional)', { showIf: { awsAuthMethod: 'keys' } }),
      F.str('region', 'Signing region (blank = from URL)', { showIf: { authType: 'awsSigv4' } }),
      F.str('service', 'SigV4 service name', { default: 'aws-mcp', showIf: { authType: 'awsSigv4' }, help: 'aws-mcp for the AWS MCP Server; bedrock-agentcore for AgentCore-hosted servers. Verify in the server\'s docs.' }),
      F.str('awsOperationRegion', 'Default AWS Region for operations', { placeholder: 'us-east-1', showIf: { authType: 'awsSigv4' }, help: 'Sent as AWS_REGION in MCP _meta (same as mcp-proxy-for-aws --metadata).' }),
      F.text('metadata', 'Extra _meta (KEY=value per line, optional)'),
    ],
    help: 'IAM: grant the role only the actions the tools need. For the AWS MCP Server, use a role scoped with IAM condition keys and prefer read-only permissions for agents.',
    test: async (c, { http }) => { const cl = mcpClient(c, http); const info = await cl.info(); const tools = await cl.listTools(); return { account: `${info.serverInfo?.name || 'MCP server'} · ${tools.length} tools` }; },
  },
  actions: [
    { id: 'listTools', name: 'List tools', mode: 'all', fields: [],
      run: async ({ credential, http }) => (await mcpClient(credential, http).listTools()).map((t) => ({ name: t.name, title: t.title, description: t.description, inputSchema: t.inputSchema, readOnly: t.annotations?.readOnlyHint ?? null })) },
    { id: 'callTool', name: 'Call tool', mode: 'perItem', description: 'Call one tool with JSON arguments. Output: text, structured content and isError.',
      fields: [F.str('tool', 'Tool name', { required: true, placeholder: 'aws___search_documentation' }), F.json('arguments', 'Arguments (JSON)', { default: {} }), F.bool('failOnToolError', 'Fail the step when the tool reports an error', { default: true }),
        F.bool('parseJson', 'Parse text output as JSON when possible', { default: true })],
      async run({ params: p, credential, http }) {
        const args = typeof p.arguments === 'string' ? (p.arguments.trim() ? JSON.parse(p.arguments) : {}) : (p.arguments || {});
        const r = await mcpClient(credential, http).callTool(p.tool, args);
        if (r.isError && p.failOnToolError !== false) throw Object.assign(new Error(`Tool ${p.tool} returned an error: ${r.text.slice(0, 500)}`), { noRetry: true });
        let data = r.structured;
        if (!data && p.parseJson !== false) { try { data = JSON.parse(r.text); } catch { /* plain text */ } }
        return { tool: p.tool, isError: r.isError, text: r.text, ...(data !== null && data !== undefined ? { data } : {}) };
      } },
  ],
};
